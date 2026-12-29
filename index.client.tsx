import {
  useComposers,
  type PluginClientContext,
  type PluginComposerPillItemProps,
} from "@getpaseo/plugin/client";
import { useEffect, useRef } from "react";
import { notifyChannel } from "./shared/contracts";
import { createSettingsScreen } from "./client/settings-screen";
import { ClientPresenceTracker } from "./client/tracker";
import { showDesktopPopup } from "./client/web";

export default function contribute(client: PluginClientContext) {
  const tracker = new ClientPresenceTracker(client);
  const stopTracker = tracker.start();

  const stopChannel = client.subscribe(
    notifyChannel,
    {
      clientId: tracker.clientId,
      device: tracker.device,
    },
    (event) => {
      if (event.type !== "notify") return;

      if (event.showPopup) {
        void showDesktopPopup({
          title: event.title,
          body: event.body,
          tag: event.agentId ? `paseo-notify:${event.agentId}` : event.notificationId,
          serverId: event.serverId,
          agentId: event.agentId,
          workspaceId: event.workspaceId,
          onClick: () => {
            if (!event.agentId) return;
            const [composer] = client.composers({ agentId: event.agentId });
            if (composer) {
              void composer.focus().catch(() => {});
            }
          },
        });
      }

      if (event.playSound && event.soundBase64 && event.soundMimeType) {
        void client
          .playAudio({
            base64: event.soundBase64,
            mimeType: event.soundMimeType,
          })
          .catch((error) => {
            console.warn("[paseo-notify] Audio playback failed:", error);
          });
      }
    },
  );

  // Sync current state as soon as the subscription channel is accepted by the daemon.
  void stopChannel.ready
    .then(() => {
      tracker.forceSync();
    })
    .catch(() => {});

  // Invisible tracker mounted on visible agent tabs to report exact active chat IDs
  // across both desktop (including cached workspaces / split panes / multiple windows) and mobile.
  function ActiveChatTracker({ agentId, workspaceId }: PluginComposerPillItemProps) {
    const [focusedComposer] = useComposers({ focused: true });
    const prevPromptRef = useRef<string | undefined>(undefined);
    const prompt = focusedComposer?.prompt;

    useEffect(() => {
      return tracker.mountAgent(agentId, workspaceId);
    }, [agentId, workspaceId]);

    useEffect(() => {
      tracker.onFocusedComposerChange();
    }, [focusedComposer]);

    useEffect(() => {
      tracker.onComposerPromptChange(prompt, prevPromptRef.current);
      prevPromptRef.current = prompt;
    }, [prompt]);

    return null;
  }

  const stopPillTracker = client.addComposerPillItem({
    id: "active-chat-tracker",
    title: "Smart Notifications Tracker",
    Component: ActiveChatTracker,
  });

  const SettingsScreen = createSettingsScreen(client, () => tracker.clientId);
  const stopSettings = client.addSettingsScreen({
    id: "settings",
    title: "Smart Notifications",
    icon: "Bell",
    Component: SettingsScreen,
  });

  return () => {
    stopSettings();
    stopPillTracker();
    stopChannel();
    stopTracker();
  };
}
