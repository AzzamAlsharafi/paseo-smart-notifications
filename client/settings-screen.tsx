import {
  useRpc,
  useSettings,
  type PluginClientContext,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  SOUND_OPTIONS,
  getStatusRpc,
  notifySettings,
  previewSoundRpc,
  sendTestNotificationRpc,
  type NotifySettingsValues,
  type SoundId,
} from "../shared/contracts";

export function createSettingsScreen(client: PluginClientContext, getClientId: () => string) {
  return function SmartNotificationsSettings({ theme }: PluginSurfaceProps) {
    const settings = useSettings(notifySettings);
    const fetchStatus = useRpc(getStatusRpc);
    const fetchPreviewSound = useRpc(previewSoundRpc);
    const runTestNotification = useRpc(sendTestNotificationRpc);

    const [customPathDraft, setCustomPathDraft] = useState<string | null>(null);
    const [feedback, setFeedback] = useState<string | null>(null);

    const statusQuery = useQuery({
      queryKey: ["paseo-notify-plugin", "status"],
      queryFn: () => fetchStatus({}),
      refetchInterval: 5_000,
    });

    const previewMutation = useMutation({
      mutationFn: async (params: { soundId: SoundId; customSoundPath?: string }) => {
        const audio = await fetchPreviewSound(params);
        await client.playAudio({ base64: audio.base64, mimeType: audio.mimeType });
        return audio.label;
      },
      onSuccess: (label) => {
        setFeedback(`Played preview: ${label}`);
      },
      onError: (err) => {
        setFeedback(`Could not play sound: ${err instanceof Error ? err.message : String(err)}`);
      },
    });

    const testMutation = useMutation({
      mutationFn: () => runTestNotification({ clientId: getClientId() }),
      onSuccess: (res) => {
        setFeedback(res.message);
      },
      onError: (err) => {
        setFeedback(`Test failed: ${err instanceof Error ? err.message : String(err)}`);
      },
    });

    const mutedTextStyle = {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize?.sm ?? 13,
    };

    const bodyTextStyle = {
      color: theme.colors.foreground,
      fontSize: theme.fontSize?.base ?? 14,
    };

    if (settings.status === "loading") {
      return (
        <View style={{ padding: 16 }}>
          <Text style={mutedTextStyle}>Loading notification settings…</Text>
        </View>
      );
    }

    if (settings.status === "error") {
      return (
        <SettingsSection title="Smart Notifications">
          <SettingsCard>
            <SettingsRow label="Could not load settings" hint={settings.error}>
              <SettingsAction actionLabel="Retry" label="" onPress={() => void settings.reload()} />
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      );
    }

    if (settings.status === "invalid") {
      return (
        <SettingsSection title="Smart Notifications">
          <SettingsCard>
            <SettingsAction
              label="Stored settings are invalid"
              hint={settings.error}
              actionLabel="Reset defaults"
              onPress={() => void settings.reset()}
            />
          </SettingsCard>
        </SettingsSection>
      );
    }

    const values = settings.values;
    const revision = settings.revision;
    const busy = settings.saving;

    const patch = (next: Partial<NotifySettingsValues>) => {
      void settings.save({ ...values, ...next }, revision);
    };

    const effectiveCustomPath = customPathDraft ?? values.customSoundPath;
    const statusText = statusQuery.data
      ? `Desktop windows: ${statusQuery.data.desktopClients} · Mobile apps: ${statusQuery.data.mobileClients} · Push tokens: ${statusQuery.data.mobilePushTokens}`
      : "Checking connected devices…";

    return (
      <View style={{ gap: 16 }}>
        <SettingsSection title="Events">
          <SettingsCard>
            <SettingsSwitch
              label="Agent finished"
              hint="Notify when an agent finishes replying."
              value={values.notifyAgentFinished}
              disabled={busy}
              onValueChange={(notifyAgentFinished) => patch({ notifyAgentFinished })}
            />
            <SettingsSwitch
              label="Agent errored"
              hint="Notify when an agent stops with an error."
              value={values.notifyAgentError}
              disabled={busy}
              onValueChange={(notifyAgentError) => patch({ notifyAgentError })}
            />
            <SettingsSwitch
              label="Agent needs permission"
              hint="Also alert via this plugin when an agent asks for approval."
              value={values.notifyAgentPermission}
              disabled={busy}
              onValueChange={(notifyAgentPermission) => patch({ notifyAgentPermission })}
            />
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title="Desktop & Sound">
          <SettingsCard>
            <SettingsSwitch
              label="Show desktop notification popup"
              hint="Displays a silent OS notification so this plugin controls the chime without double sound."
              value={values.showDesktopPopup}
              disabled={busy}
              onValueChange={(showDesktopPopup) => patch({ showDesktopPopup })}
            />
            <SettingsSwitch
              label="Play notification sound"
              hint="Plays the selected chime directly inside Paseo (OS- and desktop-environment agnostic)."
              value={values.playSound}
              disabled={busy}
              onValueChange={(playSound) => patch({ playSound })}
            />
            <SettingsSelect
              label="Notification sound"
              hint="Played for desktop notifications."
              value={values.sound}
              options={SOUND_OPTIONS}
              disabled={busy || !values.playSound}
              onValueChange={(sound) => patch({ sound: sound as SoundId })}
            />
            <SettingsAction
              label="Preview sound"
              actionLabel={previewMutation.isPending ? "Playing…" : "Play"}
              disabled={!values.playSound || previewMutation.isPending}
              onPress={() =>
                previewMutation.mutate({
                  soundId: values.sound,
                  customSoundPath: effectiveCustomPath,
                })
              }
            />
            {values.sound === "custom" && (
              <>
                <SettingsInput
                  label="Custom sound file path"
                  hint="Absolute path on the daemon host (.wav, .mp3, .ogg, .oga)."
                  initialValue={values.customSoundPath}
                  placeholder="/path/to/chime.wav"
                  disabled={busy}
                  onChangeText={(text) => setCustomPathDraft(text)}
                />
                <SettingsAction
                  label="Save custom sound path"
                  actionLabel="Save"
                  disabled={busy || customPathDraft === null || customPathDraft === values.customSoundPath}
                  onPress={() => {
                    if (customPathDraft !== null) {
                      patch({ customSoundPath: customPathDraft.trim() });
                      setCustomPathDraft(null);
                    }
                  }}
                />
              </>
            )}
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title="Focus & Routing">
          <SettingsCard>
            <SettingsSwitch
              label="Suppress when focused in that chat"
              hint="Skip the notification only when Paseo is focused AND showing the exact chat that finished."
              value={values.suppressWhenFocusedInChat}
              disabled={busy}
              onValueChange={(suppressWhenFocusedInChat) => patch({ suppressWhenFocusedInChat })}
            />
            <SettingsSwitch
              label="Wait for running subagents (main agents only)"
              hint="Mute subagents and hold the main agent's finished notification until all child Paseo subagents finish (background shell commands are ignored)."
              value={values.waitForSubagents}
              disabled={busy}
              onValueChange={(waitForSubagents) => patch({ waitForSubagents })}
            />
            <SettingsSwitch
              label="Route per turn to initiating client"
              hint="Each turn notifies only the client that started it (specific desktop window/device or mobile)."
              value={values.routeByTurnOrigin}
              disabled={busy}
              onValueChange={(routeByTurnOrigin) => patch({ routeByTurnOrigin })}
            />
            <SettingsSwitch
              label="Direct mobile push"
              hint="Send mobile-initiated turn alerts directly to your phone's registered Expo push token, bypassing the 3-minute desktop presence delay."
              value={values.directMobilePush}
              disabled={busy || !values.routeByTurnOrigin}
              onValueChange={(directMobilePush) => patch({ directMobilePush })}
            />
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title="Test & Status">
          <SettingsCard>
            <SettingsRow label="Connected clients" hint={statusText}>
              <Text style={bodyTextStyle}>
                {statusQuery.data ? `${statusQuery.data.desktopClients + statusQuery.data.mobileClients} live` : "…"}
              </Text>
            </SettingsRow>
            <SettingsAction
              label="Test notification & sound"
              hint={feedback ?? "Sends a desktop popup and plays the selected finished sound."}
              actionLabel={testMutation.isPending ? "Sending…" : "Send test"}
              disabled={testMutation.isPending}
              onPress={() => testMutation.mutate()}
            />
          </SettingsCard>
        </SettingsSection>
      </View>
    );
  };
}
