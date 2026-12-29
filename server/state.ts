import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceKind } from "../shared/contracts";

export interface NotifyPushPayload {
  type: "notify";
  notificationId: string;
  title: string;
  body: string;
  serverId: string | null;
  agentId: string | null;
  workspaceId: string | null;
  showPopup: boolean;
  playSound: boolean;
  soundBase64: string | null;
  soundMimeType: string | null;
}

export interface ConnectedClient {
  clientId: string;
  device: DeviceKind;
  focused: boolean;
  focusedAgentId: string | null;
  visibleAgentIds: string[];
  interactedAt: number;
  connectedAt: number;
  push: (event: NotifyPushPayload | { type: "ping" }) => Promise<void>;
}

export interface TurnOrigin {
  device: DeviceKind;
  clientId: string | null;
}

const RECENT_INTERACTION_MS = 15_000;
const PENDING_ORIGIN_TTL_MS = 30_000;
const MAX_TRACKED_TURNS = 200;
const ORIGIN_STATE_FILE = join(tmpdir(), "paseo-notify-plugin-origins.json");

interface PendingOrigin {
  origin: TurnOrigin;
  recordedAt: number;
}

function parsePersistedOrigin(raw: unknown): TurnOrigin | null {
  if (raw === "desktop" || raw === "mobile") {
    return { device: raw, clientId: null };
  }
  if (raw && typeof raw === "object") {
    const obj = raw as { device?: unknown; clientId?: unknown };
    if (obj.device === "desktop" || obj.device === "mobile") {
      return {
        device: obj.device,
        clientId: typeof obj.clientId === "string" && obj.clientId.length > 0 ? obj.clientId : null,
      };
    }
  }
  return null;
}

export class NotificationRouterState {
  private readonly clients = new Map<string, ConnectedClient>();
  private readonly pendingClientStates = new Map<
    string,
    {
      device: DeviceKind;
      focused: boolean;
      focusedAgentId: string | null;
      visibleAgentIds: string[];
      interactedAt: number;
    }
  >();
  private readonly pendingOriginByAgent = new Map<string, PendingOrigin>();
  private readonly deferredOriginByAgent = new Map<string, PendingOrigin>();
  private readonly originByTurnKey = new Map<string, TurnOrigin>();
  private readonly lastOriginByAgent = new Map<string, TurnOrigin>();

  constructor() {
    this.loadPersistedOrigins();
  }

  private loadPersistedOrigins(): void {
    try {
      if (!existsSync(ORIGIN_STATE_FILE)) return;
      const parsed = JSON.parse(readFileSync(ORIGIN_STATE_FILE, "utf8")) as {
        turns?: Record<string, unknown>;
        lastByAgent?: Record<string, unknown>;
      };
      if (parsed?.turns && typeof parsed.turns === "object") {
        for (const [k, v] of Object.entries(parsed.turns)) {
          const origin = parsePersistedOrigin(v);
          if (origin) this.originByTurnKey.set(k, origin);
        }
      }
      if (parsed?.lastByAgent && typeof parsed.lastByAgent === "object") {
        for (const [k, v] of Object.entries(parsed.lastByAgent)) {
          const origin = parsePersistedOrigin(v);
          if (origin) this.lastOriginByAgent.set(k, origin);
        }
      }
    } catch {
      // Ignore corrupt or inaccessible temp state file.
    }
  }

  private persistOrigins(): void {
    try {
      const payload = {
        turns: Object.fromEntries(this.originByTurnKey),
        lastByAgent: Object.fromEntries(this.lastOriginByAgent),
      };
      writeFileSync(ORIGIN_STATE_FILE, JSON.stringify(payload), "utf8");
    } catch {
      // Non-fatal.
    }
  }

  registerClient(client: ConnectedClient): () => void {
    const pending = this.pendingClientStates.get(client.clientId);
    if (pending) {
      this.pendingClientStates.delete(client.clientId);
      client.device = pending.device;
      client.focused = pending.focused;
      client.focusedAgentId = pending.focusedAgentId;
      client.visibleAgentIds = pending.visibleAgentIds;
      client.interactedAt = Math.max(client.interactedAt, pending.interactedAt);
    }
    this.clients.set(client.clientId, client);
    return () => {
      const current = this.clients.get(client.clientId);
      if (current === client) {
        this.clients.delete(client.clientId);
      }
      this.pendingClientStates.delete(client.clientId);
    };
  }

  updateClientState(input: {
    clientId: string;
    device: DeviceKind;
    focused: boolean;
    focusedAgentId: string | null;
    visibleAgentIds: string[];
    interactedAt: number;
  }): void {
    const existing = this.clients.get(input.clientId);
    if (!existing) {
      this.pendingClientStates.set(input.clientId, {
        device: input.device,
        focused: input.focused,
        focusedAgentId: input.focusedAgentId,
        visibleAgentIds: input.visibleAgentIds,
        interactedAt: input.interactedAt,
      });
      return;
    }
    existing.device = input.device;
    existing.focused = input.focused;
    existing.focusedAgentId = input.focusedAgentId;
    existing.visibleAgentIds = input.visibleAgentIds;
    existing.interactedAt = Math.max(existing.interactedAt, input.interactedAt);
  }

  getClientCounts(): { desktopClients: number; mobileClients: number; trackedTurns: number } {
    let desktopClients = 0;
    let mobileClients = 0;
    for (const client of this.clients.values()) {
      if (client.device === "desktop") desktopClients += 1;
      else mobileClients += 1;
    }
    return {
      desktopClients,
      mobileClients,
      trackedTurns: this.originByTurnKey.size,
    };
  }

  private turnKey(agentId: string, turnId: string | null): string {
    return `${agentId}:${turnId ?? "latest"}`;
  }

  /**
   * Infers the exact connected client (`{ device, clientId }`) that most likely initiated
   * a message/turn right now, based on live focus, active chat, and recent interaction.
   */
  inferOriginNow(agentId: string, nowMs = Date.now()): TurnOrigin {
    const all = Array.from(this.clients.values());
    if (all.length === 0) return { device: "desktop", clientId: null };

    const byNewestInteraction = (a: ConnectedClient, b: ConnectedClient) =>
      b.interactedAt - a.interactedAt || b.connectedAt - a.connectedAt;

    const toOrigin = (c: ConnectedClient): TurnOrigin => ({
      device: c.device,
      clientId: c.clientId,
    });

    // 1. Focused client actively viewing this exact chat
    const focusedOnAgent = all
      .filter((c) => c.focused && c.focusedAgentId === agentId)
      .sort(byNewestInteraction);
    if (focusedOnAgent.length > 0) {
      return toOrigin(focusedOnAgent[0]);
    }

    // 2. Focused client viewing this chat in a visible pane (e.g. split pane)
    const focusedWithVisible = all
      .filter((c) => c.focused && c.visibleAgentIds.includes(agentId))
      .sort(byNewestInteraction);
    if (focusedWithVisible.length > 0) {
      return toOrigin(focusedWithVisible[0]);
    }

    // 3. Any focused client (covers brand-new chat created from New Workspace / Draft)
    const anyFocused = all.filter((c) => c.focused).sort(byNewestInteraction);
    if (anyFocused.length > 0) {
      return toOrigin(anyFocused[0]);
    }

    // 4. Client recently interacted with on this chat (handles quick Alt-Tab or phone lock)
    const recentOnAgent = all
      .filter(
        (c) =>
          (c.focusedAgentId === agentId || c.visibleAgentIds.includes(agentId)) &&
          nowMs - c.interactedAt <= RECENT_INTERACTION_MS,
      )
      .sort(byNewestInteraction);
    if (recentOnAgent.length > 0) {
      return toOrigin(recentOnAgent[0]);
    }

    // 5. Any recently interacted client
    const anyRecent = all
      .filter((c) => nowMs - c.interactedAt <= RECENT_INTERACTION_MS)
      .sort(byNewestInteraction);
    if (anyRecent.length > 0) {
      return toOrigin(anyRecent[0]);
    }

    // 6. Fallback: most recently active connected client
    const sorted = all.sort(byNewestInteraction);
    return toOrigin(sorted[0]);
  }

  recordMessageOrigin(agentId: string, nowMs = Date.now()): TurnOrigin {
    const origin = this.inferOriginNow(agentId, nowMs);
    this.pendingOriginByAgent.set(agentId, { origin, recordedAt: nowMs });
    this.lastOriginByAgent.set(agentId, origin);
    this.persistOrigins();
    return origin;
  }

  deferOriginForSubagents(agentId: string, origin: TurnOrigin, nowMs = Date.now()): void {
    this.deferredOriginByAgent.set(agentId, { origin, recordedAt: nowMs });
    this.lastOriginByAgent.set(agentId, origin);
    this.persistOrigins();
  }

  recordTurnStart(agentId: string, turnId: string | null, nowMs = Date.now()): TurnOrigin {
    const pending = this.pendingOriginByAgent.get(agentId);
    const deferred = this.deferredOriginByAgent.get(agentId);
    let origin: TurnOrigin;

    if (pending && nowMs - pending.recordedAt <= PENDING_ORIGIN_TTL_MS) {
      origin = pending.origin;
      this.pendingOriginByAgent.delete(agentId);
      this.deferredOriginByAgent.delete(agentId);
    } else if (deferred) {
      this.deferredOriginByAgent.delete(agentId);
      // Preserve the original initiating client when a subagent wakes the main agent up,
      // unless a user actively interacted with this exact chat after the turn was deferred.
      const newerFocusedClient = Array.from(this.clients.values())
        .filter(
          (c) =>
            c.focused &&
            c.focusedAgentId === agentId &&
            c.interactedAt > deferred.recordedAt &&
            nowMs - c.interactedAt <= RECENT_INTERACTION_MS,
        )
        .sort((a, b) => b.interactedAt - a.interactedAt)[0];
      origin = newerFocusedClient
        ? { device: newerFocusedClient.device, clientId: newerFocusedClient.clientId }
        : deferred.origin;
    } else {
      origin = this.inferOriginNow(agentId, nowMs);
    }

    this.originByTurnKey.set(this.turnKey(agentId, turnId), origin);
    this.lastOriginByAgent.set(agentId, origin);
    this.pruneTrackedTurns();
    this.persistOrigins();
    return origin;
  }

  consumeTurnOrigin(agentId: string, turnId: string | null): TurnOrigin {
    const key = this.turnKey(agentId, turnId);
    const exact = this.originByTurnKey.get(key);
    if (exact) {
      this.originByTurnKey.delete(key);
      this.persistOrigins();
      return exact;
    }
    const latestKey = this.turnKey(agentId, null);
    const latest = this.originByTurnKey.get(latestKey);
    if (latest) {
      this.originByTurnKey.delete(latestKey);
      this.persistOrigins();
      return latest;
    }
    return this.lastOriginByAgent.get(agentId) ?? this.inferOriginNow(agentId);
  }

  getLastOrigin(agentId: string): TurnOrigin {
    return this.lastOriginByAgent.get(agentId) ?? this.inferOriginNow(agentId);
  }

  /**
   * True when the specific target client (if known) or any client of `device`
   * is currently focused AND viewing `agentId`.
   */
  isTargetFocusedOnAgent(target: TurnOrigin, agentId: string): boolean {
    if (target.clientId) {
      const exact = this.clients.get(target.clientId);
      if (exact) {
        return exact.focused && exact.focusedAgentId === agentId;
      }
      // For mobile, the phone may have reconnected with a new clientId while still in that chat.
      if (target.device === "desktop") {
        return false;
      }
    }
    for (const client of this.clients.values()) {
      if (client.device === target.device && client.focused && client.focusedAgentId === agentId) {
        return true;
      }
    }
    return false;
  }

  /**
   * Resolves the desktop client to receive a notification.
   * When `exactClientId` is provided, strictly targets that client (returns null if closed).
   * Otherwise picks the most recently active connected desktop client.
   */
  resolveDesktopRecipient(exactClientId?: string | null): ConnectedClient | null {
    if (exactClientId) {
      const exact = this.clients.get(exactClientId);
      return exact && exact.device === "desktop" ? exact : null;
    }
    const desktops = Array.from(this.clients.values())
      .filter((c) => c.device === "desktop")
      .sort((a, b) => b.interactedAt - a.interactedAt || b.connectedAt - a.connectedAt);
    return desktops[0] ?? null;
  }

  private pruneTrackedTurns(): void {
    while (this.originByTurnKey.size > MAX_TRACKED_TURNS) {
      const oldestKey = this.originByTurnKey.keys().next().value;
      if (oldestKey === undefined) break;
      this.originByTurnKey.delete(oldestKey);
    }
  }
}
