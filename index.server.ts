import { randomUUID } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  getStatusRpc,
  notifyChannel,
  notifySettings,
  previewSoundRpc,
  reportClientStateRpc,
  sendTestNotificationRpc,
  type NotifySettingsValues,
  type SoundId,
} from "./shared/contracts";
import { readActiveExpoPushTokens, readServerId, sendDirectMobilePush } from "./server/mobile-push";
import { resolveSoundAudio } from "./server/sounds";
import { NotificationRouterState, type NotifyPushPayload, type TurnOrigin } from "./server/state";

const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

function truncate(text: string, max = 140): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/**
 * Checks whether `parentAgentId` has any active descendant Paseo subagent currently
 * running or initializing. Only inspects Paseo agents (never terminals, workspace
 * scripts, or background shell commands).
 */
async function hasRunningSubagent(
  paseo: Parameters<Parameters<PluginServerContext["addHook"]>[1]>[1]["paseo"],
  parentAgentId: string,
): Promise<boolean> {
  try {
    const result = await paseo.agents.list({ scope: "active" });
    const childrenByParent = new Map<string, Array<{ id: string; status: string }>>();

    for (const entry of result.entries) {
      const child = entry.agent;
      const parentId = child.labels?.[PARENT_AGENT_ID_LABEL]?.trim();
      if (!parentId) continue;
      let list = childrenByParent.get(parentId);
      if (!list) {
        list = [];
        childrenByParent.set(parentId, list);
      }
      list.push({ id: child.id, status: child.status });
    }

    const visited = new Set<string>([parentAgentId]);
    const queue: string[] = [parentAgentId];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const children = childrenByParent.get(current);
      if (!children) continue;
      for (const child of children) {
        if (child.status === "running" || child.status === "initializing") {
          return true;
        }
        if (!visited.has(child.id)) {
          visited.add(child.id);
          queue.push(child.id);
        }
      }
    }
  } catch (error) {
    console.warn("[paseo-notify] Failed to check running subagents:", error);
  }
  return false;
}

async function readLatestAssistantSnippet(
  paseo: Parameters<Parameters<PluginServerContext["addHook"]>[1]>[1]["paseo"],
  agentId: string,
  turnId: string | null,
): Promise<string | null> {
  try {
    const page = await paseo.agents
      .ref(agentId)
      .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
    const entries = turnId
      ? page.entries.filter((entry) => entry.turnId === turnId)
      : page.entries;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const item = entries[i]?.item;
      if (item && item.type === "assistant_message" && typeof item.text === "string") {
        const snippet = truncate(item.text, 140);
        if (snippet.length > 0) return snippet;
      }
    }
  } catch {
    // Non-fatal: fall back to generic body text.
  }
  return null;
}

export default function contribute(server: PluginServerContext) {
  const settingsHandle = server.registerSettings(notifySettings);
  const router = new NotificationRouterState();

  const defaultSettings: NotifySettingsValues = notifySettings.schema.parse({});
  let currentSettings: NotifySettingsValues = defaultSettings;

  async function refreshSettings(): Promise<NotifySettingsValues> {
    try {
      const state = await settingsHandle.read();
      if (state.status === "ready") {
        currentSettings = state.values;
      }
    } catch (error) {
      console.warn("[paseo-notify] Failed to read settings:", error);
    }
    return currentSettings;
  }

  void refreshSettings();
  const stopSettingsSub = settingsHandle.subscribe((state) => {
    if (state.status === "ready") {
      currentSettings = state.values;
    }
  });

  async function deliverDesktopNotification(params: {
    title: string;
    body: string;
    agentId: string | null;
    workspaceId: string | null;
    soundId: SoundId;
    settings: NotifySettingsValues;
    targetClientId?: string | null;
  }): Promise<boolean> {
    const { title, body, agentId, workspaceId, soundId, settings, targetClientId } = params;
    const recipient = router.resolveDesktopRecipient(targetClientId);
    if (!recipient) {
      return false;
    }

    const resolvedSound = settings.playSound
      ? resolveSoundAudio(soundId, settings.customSoundPath)
      : null;

    const event: NotifyPushPayload = {
      type: "notify",
      notificationId: randomUUID(),
      title,
      body,
      serverId: readServerId(),
      agentId,
      workspaceId,
      showPopup: settings.showDesktopPopup,
      playSound: settings.playSound,
      soundBase64: resolvedSound?.base64 ?? null,
      soundMimeType: resolvedSound?.mimeType ?? null,
    };

    try {
      await recipient.push(event);
      return true;
    } catch (error) {
      console.warn("[paseo-notify] Failed to push notification to desktop client:", error);
      return false;
    }
  }

  async function deliverMobileNotification(params: {
    title: string;
    body: string;
    agentId: string;
    workspaceId: string | null;
    key: string;
    settings: NotifySettingsValues;
  }): Promise<void> {
    const { title, body, agentId, workspaceId, key, settings } = params;
    if (settings.directMobilePush) {
      const result = await sendDirectMobilePush({ title, body, agentId, workspaceId });
      if (result.sent > 0) {
        return;
      }
    }

    try {
      await server.notifications.send({
        title,
        body,
        key,
        open: { type: "agent", agentId },
        data: { agentId },
      });
    } catch (error) {
      console.warn("[paseo-notify] Fallback mobile notification failed:", error);
    }
  }

  async function dispatchAgentAlert(params: {
    target: TurnOrigin;
    title: string;
    body: string;
    agentId: string;
    workspaceId: string | null;
    key: string;
    settings: NotifySettingsValues;
  }): Promise<void> {
    const { target, title, body, agentId, workspaceId, key, settings } = params;

    if (settings.suppressWhenFocusedInChat && router.isTargetFocusedOnAgent(target, agentId)) {
      return;
    }

    if (target.device === "mobile") {
      await deliverMobileNotification({ title, body, agentId, workspaceId, key, settings });
      return;
    }

    await deliverDesktopNotification({
      title,
      body,
      agentId,
      workspaceId,
      soundId: settings.sound,
      settings,
      targetClientId: settings.routeByTurnOrigin ? target.clientId : null,
    });
  }

  // Subscription channel: tracks live desktop/mobile clients and pushes desktop alerts.
  server.handle(notifyChannel, ({ clientId, device }, { push, signal }) => {
    const unregister = router.registerClient({
      clientId,
      device,
      focused: false,
      focusedAgentId: null,
      visibleAgentIds: [],
      interactedAt: Date.now(),
      connectedAt: Date.now(),
      push,
    });

    const keepalive = setInterval(() => {
      if (signal.aborted) return;
      void push({ type: "ping" }).catch(() => {});
    }, 30_000);

    return () => {
      clearInterval(keepalive);
      unregister();
    };
  });

  server.handle(reportClientStateRpc, (input) => {
    router.updateClientState(input);
    return { ok: true };
  });

  server.handle(previewSoundRpc, async ({ soundId, customSoundPath }) => {
    const settings = await refreshSettings();
    return resolveSoundAudio(soundId, customSoundPath ?? settings.customSoundPath);
  });

  server.handle(sendTestNotificationRpc, async ({ clientId }) => {
    const settings = await refreshSettings();
    const delivered = await deliverDesktopNotification({
      title: "Smart Notifications",
      body: "Test notification with sound from Paseo.",
      agentId: null,
      workspaceId: null,
      soundId: settings.sound,
      settings,
      targetClientId: clientId ?? null,
    });

    return delivered
      ? { delivered: true, message: "Sent test notification and chime to this desktop window." }
      : { delivered: false, message: "No connected desktop window was available to receive the test." };
  });

  server.handle(getStatusRpc, () => {
    const counts = router.getClientCounts();
    return {
      ...counts,
      mobilePushTokens: readActiveExpoPushTokens().length,
    };
  });

  const stopAgentCreateAfter = server.addHook("agent.create.after", async ({ agent }) => {
    if (agent.background) return;
    const settings = await refreshSettings();
    if (settings.waitForSubagents && agent.parentAgentId !== null) return;
    router.recordMessageOrigin(agent.id);
  });

  const stopTurnBefore = server.addHook("agent.turn.before", async ({ agent, turnId }) => {
    if (agent.background) return;
    const settings = await refreshSettings();
    if (settings.waitForSubagents && agent.parentAgentId !== null) return;
    router.recordTurnStart(agent.id, turnId);
  });

  const stopTurnAfter = server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    if (agent.background || outcome.kind === "canceled") return;

    const settings = await refreshSettings();
    if (settings.waitForSubagents && agent.parentAgentId !== null) return;

    const isCompleted = outcome.kind === "completed";
    const isFailed = outcome.kind === "failed";

    if (isCompleted && !settings.notifyAgentFinished) return;
    if (isFailed && !settings.notifyAgentError) return;

    const origin = router.consumeTurnOrigin(agent.id, turnId);

    // If this main agent still has a running subagent, wait until the subagent finishes
    // and the main agent completes its follow-up turn; preserve the initiating client.
    if (settings.waitForSubagents && isCompleted && (await hasRunningSubagent(paseo, agent.id))) {
      router.deferOriginForSubagents(agent.id, origin);
      return;
    }

    const target: TurnOrigin = settings.routeByTurnOrigin
      ? origin
      : { device: "desktop", clientId: null };

    const agentLabel = agent.title?.trim() || "Agent";
    const title = isFailed ? `${agentLabel} errored` : `${agentLabel} finished`;

    let body: string;
    if (isFailed) {
      body = truncate(outcome.error.message || "The agent stopped with an error.", 160);
    } else {
      const snippet = await readLatestAssistantSnippet(paseo, agent.id, turnId);
      body = snippet ?? "Finished replying.";
    }

    await dispatchAgentAlert({
      target,
      title,
      body,
      agentId: agent.id,
      workspaceId: agent.workspaceId,
      key: `turn:${agent.id}:${turnId ?? Date.now()}`,
      settings,
    });
  });

  const stopPermissionBefore = server.addHook("agent.permission.before", async ({ agent, request }) => {
    if (agent.background) return;

    const settings = await refreshSettings();
    if (!settings.notifyAgentPermission) return;
    if (settings.waitForSubagents && agent.parentAgentId !== null) return;

    const origin = router.getLastOrigin(agent.id);
    const target: TurnOrigin = settings.routeByTurnOrigin
      ? origin
      : { device: "desktop", clientId: null };

    const agentLabel = agent.title?.trim() || "Agent";
    const title = `${agentLabel} needs permission`;
    const body = truncate(request.title || request.description || "Waiting for your approval.", 160);

    await dispatchAgentAlert({
      target,
      title,
      body,
      agentId: agent.id,
      workspaceId: agent.workspaceId,
      key: `perm:${agent.id}:${request.id}`,
      settings,
    });
  });

  return () => {
    stopSettingsSub();
    stopAgentCreateAfter();
    stopTurnBefore();
    stopTurnAfter();
    stopPermissionBefore();
  };
}
