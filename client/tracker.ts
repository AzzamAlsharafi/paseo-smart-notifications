import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AppState, Platform } from "react-native";
import { reportClientStateRpc, type DeviceKind } from "../shared/contracts";
import { isWebDesktopFocused, observeDesktopWindowActivity } from "./web";

interface MountedAgentEntry {
  agentId: string;
  workspaceId: string;
  count: number;
}

const INTERACTION_THROTTLE_MS = 1_500;

function createClientId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${Platform.OS}-${Date.now().toString(36)}-${rand}`;
}

export class ClientPresenceTracker {
  readonly clientId = createClientId();
  readonly device: DeviceKind = Platform.OS === "web" ? "desktop" : "mobile";

  private readonly client: PluginClientContext;
  private focused: boolean;
  private interactedAt = Date.now();
  private lastSentAt = 0;
  private lastReportedKey = "";
  private disposed = false;

  private readonly mountedAgents = new Map<string, MountedAgentEntry>();
  private readonly workspaceSubs = new Map<string, { refCount: number; unsub: () => void }>();
  private readonly cleanups: Array<() => void> = [];

  constructor(client: PluginClientContext) {
    this.client = client;
    this.focused =
      Platform.OS === "web"
        ? isWebDesktopFocused()
        : AppState.currentState === "active";
  }

  start(): () => void {
    if (Platform.OS === "web") {
      this.cleanups.push(
        observeDesktopWindowActivity({
          onFocusChange: (focused) => {
            this.focused = focused;
            if (focused) {
              this.interactedAt = Date.now();
            }
            this.pushState(true);
          },
          onUserInteraction: () => {
            this.interactedAt = Date.now();
            this.pushState(false);
          },
        }),
      );
    } else {
      const sub = AppState.addEventListener("change", (nextState) => {
        const active = nextState === "active";
        this.focused = active;
        this.interactedAt = Date.now();
        this.pushState(true);
      });
      this.cleanups.push(() => sub.remove());
    }

    this.pushState(true);

    return () => {
      this.disposed = true;
      for (const cleanup of this.cleanups) {
        try {
          cleanup();
        } catch {
          // Ignore cleanup errors on unload.
        }
      }
      this.cleanups.length = 0;
      for (const entry of this.workspaceSubs.values()) {
        try {
          entry.unsub();
        } catch {
          // Ignore cleanup errors on unload.
        }
      }
      this.workspaceSubs.clear();
      this.mountedAgents.clear();
    };
  }

  mountAgent(agentId: string, workspaceId: string): () => void {
    const existing = this.mountedAgents.get(agentId);
    if (existing) {
      existing.count += 1;
      existing.workspaceId = workspaceId;
    } else {
      this.mountedAgents.set(agentId, { agentId, workspaceId, count: 1 });
    }

    this.retainWorkspaceLayout(workspaceId);
    this.interactedAt = Date.now();
    this.pushState(true);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const cur = this.mountedAgents.get(agentId);
      if (cur) {
        cur.count -= 1;
        if (cur.count <= 0) {
          this.mountedAgents.delete(agentId);
        }
      }
      this.releaseWorkspaceLayout(workspaceId);
      this.pushState(true);
    };
  }

  forceSync(): void {
    this.pushState(true);
  }

  onFocusedComposerChange(): void {
    this.interactedAt = Date.now();
    this.pushState(true);
  }

  onComposerPromptChange(prompt: string | undefined, prevPrompt: string | undefined): void {
    if (prompt === prevPrompt) return;
    this.interactedAt = Date.now();
    // Prompt clearing from non-empty to empty usually means the user just pressed Send:
    // push immediately so the server has the exact timestamp before agent.turn.before fires.
    const likelySubmitted = Boolean(prevPrompt && prevPrompt.length > 0 && (!prompt || prompt.length === 0));
    this.pushState(likelySubmitted);
  }

  private retainWorkspaceLayout(workspaceId: string): void {
    const existing = this.workspaceSubs.get(workspaceId);
    if (existing) {
      existing.refCount += 1;
      return;
    }

    try {
      const layout = this.client.workspaceLayout(workspaceId);
      const unsub = layout.subscribe(() => {
        this.interactedAt = Date.now();
        this.pushState(true);
      });
      this.workspaceSubs.set(workspaceId, { refCount: 1, unsub });
    } catch {
      // Workspace layout may not be available on older or transitional states.
    }
  }

  private releaseWorkspaceLayout(workspaceId: string): void {
    const existing = this.workspaceSubs.get(workspaceId);
    if (!existing) return;
    existing.refCount -= 1;
    if (existing.refCount <= 0) {
      this.workspaceSubs.delete(workspaceId);
      try {
        existing.unsub();
      } catch {
        // Ignore unsubscribe errors.
      }
    }
  }

  private computeVisibleAndFocused(): { focusedAgentId: string | null; visibleAgentIds: string[] } {
    const visibleAgentIds = Array.from(this.mountedAgents.keys());
    if (visibleAgentIds.length === 0) {
      return { focusedAgentId: null, visibleAgentIds: [] };
    }

    // Primary check: Paseo's `composers({ focused: true })` tracks the exact active agent tab
    // on screen across workspaces, cached tabs, split panes, terminals, Settings, and mobile.
    try {
      const [focusedComposer] = this.client.composers({ focused: true });
      if (!focusedComposer) {
        // User is on a non-agent screen/tab (Settings, New Workspace, terminal, file, etc.).
        return { focusedAgentId: null, visibleAgentIds };
      }

      for (const agentId of visibleAgentIds) {
        const [candidate] = this.client.composers({ agentId });
        if (candidate && candidate === focusedComposer) {
          return { focusedAgentId: agentId, visibleAgentIds };
        }
      }
    } catch {
      // Fall back to workspace layout inspection if composers() is unavailable.
    }

    // Fallback: check mounted workspaces' layouts (useful only if composers() threw).
    const seenWorkspaces = new Set<string>();
    for (const entry of this.mountedAgents.values()) {
      if (seenWorkspaces.has(entry.workspaceId)) continue;
      seenWorkspaces.add(entry.workspaceId);
      try {
        const state = this.client.workspaceLayout(entry.workspaceId).get();
        if (state.focusedTabId) {
          const focusedTab = state.tabs.find((tab) => tab.id === state.focusedTabId);
          const tabAgentId =
            focusedTab && typeof focusedTab.params.agentId === "string"
              ? focusedTab.params.agentId
              : null;
          if (tabAgentId && this.mountedAgents.has(tabAgentId)) {
            return { focusedAgentId: tabAgentId, visibleAgentIds };
          }
        }
      } catch {
        // Ignore unavailable layout.
      }
    }

    if (visibleAgentIds.length === 1) {
      return { focusedAgentId: visibleAgentIds[0], visibleAgentIds };
    }

    return { focusedAgentId: null, visibleAgentIds };
  }

  private pushState(immediate: boolean): void {
    if (this.disposed) return;

    const { focusedAgentId, visibleAgentIds } = this.computeVisibleAndFocused();
    const stateKey = `${this.focused}|${focusedAgentId ?? ""}|${visibleAgentIds.join(",")}`;
    const now = Date.now();

    if (!immediate && stateKey === this.lastReportedKey && now - this.lastSentAt < INTERACTION_THROTTLE_MS) {
      return;
    }

    this.lastReportedKey = stateKey;
    this.lastSentAt = now;

    void this.client
      .rpc(reportClientStateRpc, {
        clientId: this.clientId,
        device: this.device,
        focused: this.focused,
        focusedAgentId,
        visibleAgentIds,
        interactedAt: this.interactedAt,
      })
      .catch(() => {
        // Will re-sync on next event or reconnect.
      });
  }
}
