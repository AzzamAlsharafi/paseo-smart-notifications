import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

interface StoredPushSubscription {
  token?: unknown;
  expiresAt?: unknown;
}

function getPaseoHome(): string {
  return process.env.PASEO_HOME?.trim() || join(homedir(), ".paseo");
}

export function readServerId(): string | null {
  try {
    const filePath = join(getPaseoHome(), "server-id");
    if (!existsSync(filePath)) return null;
    const raw = readFileSync(filePath, "utf8").trim();
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export function readActiveExpoPushTokens(nowMs = Date.now()): string[] {
  try {
    const filePath = join(getPaseoHome(), "push-tokens.json");
    if (!existsSync(filePath)) return [];
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
      subscriptions?: StoredPushSubscription[];
    };
    const entries = Array.isArray(parsed?.subscriptions) ? parsed.subscriptions : [];
    const tokens: string[] = [];
    for (const entry of entries) {
      if (typeof entry?.token !== "string" || entry.token.trim().length === 0) continue;
      if (typeof entry.expiresAt === "string") {
        const expMs = Date.parse(entry.expiresAt);
        if (Number.isFinite(expMs) && expMs <= nowMs) continue;
      }
      tokens.push(entry.token.trim());
    }
    return Array.from(new Set(tokens));
  } catch (error) {
    console.warn("[paseo-notify] Could not read push-tokens.json:", error);
    return [];
  }
}

export async function sendDirectMobilePush(params: {
  title: string;
  body: string;
  agentId?: string | null;
  workspaceId?: string | null;
}): Promise<{ sent: number; activeTokens: number }> {
  const tokens = readActiveExpoPushTokens();
  if (tokens.length === 0) {
    return { sent: 0, activeTokens: 0 };
  }

  const serverId = readServerId();
  const data: Record<string, string> = {};
  if (serverId) data.serverId = serverId;
  if (params.workspaceId) data.workspaceId = params.workspaceId;
  if (params.agentId) data.agentId = params.agentId;

  const messages = tokens.map((to) => ({
    to,
    title: params.title,
    body: params.body,
    data,
    sound: "default",
    priority: "high",
  }));

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(EXPO_PUSH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(messages),
      signal: controller.signal,
    });
    if (!response.ok) {
      console.warn(`[paseo-notify] Expo push HTTP ${response.status} ${response.statusText}`);
      return { sent: 0, activeTokens: tokens.length };
    }
    return { sent: tokens.length, activeTokens: tokens.length };
  } catch (error) {
    console.warn("[paseo-notify] Expo push request failed:", error);
    return { sent: 0, activeTokens: tokens.length };
  } finally {
    clearTimeout(timeout);
  }
}
