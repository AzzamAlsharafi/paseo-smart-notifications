import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const SOUND_OPTIONS = [
  { value: "alert", label: "Gentle Alert" },
  { value: "custom", label: "Custom Audio File" },
] as const;

export const SoundIdSchema = z.enum(["alert", "custom"]);
export type SoundId = z.infer<typeof SoundIdSchema>;

export const DeviceKindSchema = z.enum(["desktop", "mobile"]);
export type DeviceKind = z.infer<typeof DeviceKindSchema>;

function migrateSoundId(value: unknown): SoundId {
  return value === "custom" ? "custom" : "alert";
}

export const notifySettings = defineSettings({
  id: "notifications",
  scope: "host",
  version: 7,
  schema: z.object({
    notifyAgentFinished: z.boolean().default(true),
    notifyAgentError: z.boolean().default(true),
    notifyAgentPermission: z.boolean().default(false),
    showDesktopPopup: z.boolean().default(true),
    playSound: z.boolean().default(true),
    sound: SoundIdSchema.default("alert"),
    customSoundPath: z.string().default(""),
    suppressWhenFocusedInChat: z.boolean().default(true),
    waitForSubagents: z.boolean().default(true),
    routeByTurnOrigin: z.boolean().default(true),
    directMobilePush: z.boolean().default(true),
  }),
  migrate(values) {
    const record =
      values && typeof values === "object" ? (values as Record<string, unknown>) : {};
    const { localDesktopFallback: _removed, finishedSound, alertSound, ...rest } = record;
    return {
      ...rest,
      sound: migrateSoundId(record.sound ?? finishedSound ?? alertSound),
      waitForSubagents:
        typeof record.waitForSubagents === "boolean" ? record.waitForSubagents : true,
    };
  },
});

export type NotifySettingsValues = z.infer<typeof notifySettings.schema>;

export const notifyChannel = defineSubscription({
  name: "notify.channel",
  input: z.object({
    clientId: z.string().min(1),
    device: DeviceKindSchema,
  }),
  event: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("notify"),
      notificationId: z.string(),
      title: z.string(),
      body: z.string(),
      serverId: z.string().nullable(),
      agentId: z.string().nullable(),
      workspaceId: z.string().nullable(),
      showPopup: z.boolean(),
      playSound: z.boolean(),
      soundBase64: z.string().nullable(),
      soundMimeType: z.string().nullable(),
    }),
    z.object({
      type: z.literal("ping"),
    }),
  ]),
});

export const reportClientStateRpc = defineRpc({
  name: "notify.report_state",
  input: z.object({
    clientId: z.string().min(1),
    device: DeviceKindSchema,
    focused: z.boolean(),
    focusedAgentId: z.string().nullable(),
    visibleAgentIds: z.array(z.string()),
    interactedAt: z.number(),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const previewSoundRpc = defineRpc({
  name: "notify.preview_sound",
  input: z.object({
    soundId: SoundIdSchema,
    customSoundPath: z.string().optional(),
  }),
  output: z.object({
    base64: z.string(),
    mimeType: z.string(),
    label: z.string(),
  }),
});

export const sendTestNotificationRpc = defineRpc({
  name: "notify.send_test",
  input: z.object({
    clientId: z.string().optional(),
  }),
  output: z.object({
    delivered: z.boolean(),
    message: z.string(),
  }),
});

export const getStatusRpc = defineRpc({
  name: "notify.get_status",
  input: z.object({}),
  output: z.object({
    desktopClients: z.number(),
    mobileClients: z.number(),
    trackedTurns: z.number(),
    mobilePushTokens: z.number(),
  }),
});
