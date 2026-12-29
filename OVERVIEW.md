# Smart Notifications

Smart Notifications gives Paseo cross-platform desktop notification chimes, true window-focus suppression, per-turn client routing, and subagent gating without changing operating system notification defaults.

## How it works

The plugin runs a server entry on the Paseo daemon and a lightweight client entry in each connected desktop and mobile app.

Each connected client tracks whether it is focused and which agent tab is active. When a turn starts, the plugin records the specific client that initiated it. When the turn finishes or fails:

- Desktop-initiated turns notify only the desktop client that started the turn, unless that client is focused on that exact chat. Notifications still fire when you switch to another chat, minimize Paseo, Alt-Tab away, or stay idle for more than three minutes, and do not fire if that desktop client has been closed.
- Mobile-initiated turns notify on mobile unless the mobile app is already in the foreground on that chat.
- When subagent gating is enabled, subagents do not send notifications, and a main agent waits until none of its child Paseo subagents are still running or initializing before sending one final notification to the original initiating client (background shell commands, terminals, and workspace scripts are ignored).
- Chimes are played through Paseo's built-in cross-platform audio API using the bundled original Gentle Alert WAV sound (MIT / CC0-1.0) so audio works consistently across Linux desktop environments, macOS, and Windows.

## Setup

After enabling the plugin on a host, open Settings → Plugins → Smart Notifications to review your toggles, preview the sound, and send a test notification.

To avoid duplicate notifications, turn off the matching built-in events in Settings → Notifications (Agent finished, Agent errored, and Agent needs permission if enabled in this plugin).

## Capabilities and settings

- Events: toggle notifications for agent finished, agent errored, and agent needs permission.
- Desktop and sound: toggle popup notifications and sound playback independently, use the bundled Gentle Alert chime or a custom audio file path on the daemon host, and preview the sound from settings.
- Focus and routing: toggle in-chat focus suppression, wait for running subagents (main agents only), per-turn routing to the initiating client, and direct mobile push.
- Test and status: view connected desktop/mobile client counts and active push tokens, and send a test notification with sound.

## Data access, permissions, and limits

- When direct mobile push is enabled, the server reads active Expo push tokens from `PASEO_HOME/push-tokens.json` and the host ID from `PASEO_HOME/server-id`, and sends notification titles, snippets, and agent navigation IDs to Expo's push service (`https://exp.host/--/api/v2/push/send`). Turn off direct mobile push to use only Paseo's built-in notification API.
- The server stores temporary turn-origin mappings (`device` and ephemeral `clientId`) in the OS temporary directory (`paseo-notify-plugin-origins.json`) so active turn routing survives plugin reloads.
- If a custom sound file path is configured, the server reads that file from the daemon host (up to 5 MB).
- Turn-origin detection infers the initiating client from live focus, composer prompt activity, and interaction state; if the exact same chat is touched simultaneously on two clients within the same second, the most recently active client wins.
- Supported on Paseo 0.22.4 and newer across Linux, macOS, Windows, iOS, and Android.
