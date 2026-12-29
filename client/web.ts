import { Platform } from "react-native";

// Keep all DOM / browser globals strictly isolated in client/web.ts and gated on Platform.OS === "web".
interface WebNotificationInstance {
  onclick: (() => void) | null;
  close(): void;
}

interface WebNotificationConstructor {
  readonly permission: "granted" | "denied" | "default";
  requestPermission?: () => Promise<"granted" | "denied" | "default">;
  new (title: string, options?: { body?: string; silent?: boolean; tag?: string }): WebNotificationInstance;
}

interface PaseoDesktopBridge {
  notification?: {
    sendNotification?: (payload: {
      title: string;
      body?: string;
      data?: Record<string, unknown>;
    }) => Promise<boolean>;
  };
}

interface MinimalWindow {
  addEventListener(type: string, listener: () => void, options?: { passive?: boolean }): void;
  removeEventListener(type: string, listener: () => void): void;
  focus?: () => void;
  Notification?: WebNotificationConstructor;
  paseoDesktop?: PaseoDesktopBridge;
}

interface MinimalDocument {
  readonly visibilityState: string;
  hasFocus(): boolean;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

function getWindow(): MinimalWindow | null {
  if (Platform.OS !== "web") return null;
  const candidate = (globalThis as { window?: unknown }).window;
  return candidate && typeof candidate === "object" ? (candidate as MinimalWindow) : null;
}

function getDocument(): MinimalDocument | null {
  if (Platform.OS !== "web") return null;
  const candidate = (globalThis as { document?: unknown }).document;
  return candidate && typeof candidate === "object" ? (candidate as MinimalDocument) : null;
}

export function isWebDesktopFocused(): boolean {
  const doc = getDocument();
  if (!doc) return true;
  return doc.visibilityState === "visible" && doc.hasFocus();
}

export function observeDesktopWindowActivity(callbacks: {
  onFocusChange: (focused: boolean) => void;
  onUserInteraction: () => void;
}): () => void {
  const win = getWindow();
  const doc = getDocument();
  if (!win || !doc) {
    return () => {};
  }

  let lastFocused = isWebDesktopFocused();

  const emitFocus = () => {
    const next = isWebDesktopFocused();
    if (next !== lastFocused) {
      lastFocused = next;
      callbacks.onFocusChange(next);
    }
  };

  const onFocus = () => {
    emitFocus();
    callbacks.onUserInteraction();
  };

  const onBlur = () => {
    emitFocus();
  };

  const onVisibilityChange = () => {
    emitFocus();
  };

  const onInteraction = () => {
    // If the user clicked or typed inside the window, ensure focus state is up to date too.
    emitFocus();
    callbacks.onUserInteraction();
  };

  win.addEventListener("focus", onFocus);
  win.addEventListener("blur", onBlur);
  doc.addEventListener("visibilitychange", onVisibilityChange);
  win.addEventListener("pointerdown", onInteraction, { passive: true });
  win.addEventListener("keydown", onInteraction);
  win.addEventListener("wheel", onInteraction, { passive: true });

  return () => {
    win.removeEventListener("focus", onFocus);
    win.removeEventListener("blur", onBlur);
    doc.removeEventListener("visibilitychange", onVisibilityChange);
    win.removeEventListener("pointerdown", onInteraction);
    win.removeEventListener("keydown", onInteraction);
    win.removeEventListener("wheel", onInteraction);
  };
}

export function focusDesktopWindow(): void {
  const win = getWindow();
  try {
    win?.focus?.();
  } catch {
    // Ignore focus errors in browsers that restrict focus().
  }
}

export async function showDesktopPopup(params: {
  title: string;
  body: string;
  tag?: string;
  serverId?: string | null;
  agentId?: string | null;
  workspaceId?: string | null;
  onClick?: () => void;
}): Promise<boolean> {
  const win = getWindow();
  if (!win) return false;

  // Prefer Electron's native main-process notification bridge in Paseo Desktop.
  // Chromium's renderer Web Notification API can be silently dropped on Linux/Wayland custom schemes.
  const sendDesktop = win.paseoDesktop?.notification?.sendNotification;
  if (typeof sendDesktop === "function") {
    try {
      const data: Record<string, unknown> = {};
      if (params.serverId) data.serverId = params.serverId;
      if (params.workspaceId) data.workspaceId = params.workspaceId;
      if (params.agentId) data.agentId = params.agentId;
      const sent = await sendDesktop({
        title: params.title,
        body: params.body,
        ...(Object.keys(data).length > 0 ? { data } : {}),
      });
      if (sent) return true;
    } catch {
      // Fall through to Web Notification API fallback.
    }
  }

  const Notif = win.Notification;
  if (typeof Notif === "function") {
    let permission = Notif.permission;
    if (permission === "default" && typeof Notif.requestPermission === "function") {
      try {
        permission = await Notif.requestPermission();
      } catch {
        permission = "denied";
      }
    }

    if (permission === "granted") {
      try {
        const notif = new Notif(params.title, {
          body: params.body,
          silent: true,
          tag: params.tag,
        });
        notif.onclick = () => {
          focusDesktopWindow();
          params.onClick?.();
        };
        return true;
      } catch {
        return false;
      }
    }
  }

  return false;
}
