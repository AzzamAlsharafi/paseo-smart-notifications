# Smart Notifications

Cross-platform notifications for [Paseo](https://paseo.sh) with a built-in chime, true window-focus suppression, per-turn client routing, and subagent gating — without changing your OS or desktop environment's global notification settings.

![Smart Notifications settings](assets/screenshot-settings.png)

## Features

- **Cross-platform chime without OS tweaks:** Plays a bundled, original **Gentle Alert** WAV chime through Paseo's built-in audio API so notifications are audible even on Linux desktops (KDE Plasma, GNOME, Wayland, etc.) where generic Electron/libnotify notifications are silent by default. Optionally point to any custom `.wav`, `.mp3`, `.ogg`, or `.oga` file on the daemon host.
- **True window-focus & active-chat suppression:** Tracks `document.hasFocus()` + `visibilityState` and the exact active chat tab across cached workspaces, split panes, terminals, and multiple windows. Suppresses notifications only when Paseo is focused **and** viewing the exact chat that finished — still notifying when you switch chats, minimize, Alt-Tab away, or stay idle for more than 3 minutes.
- **Per-turn client routing (desktop & mobile):** Records which exact client started each turn (Desktop A vs Desktop B vs Mobile), even across turns in the same chat:
  - Desktop-initiated turns notify only the desktop client that started the turn (and do nothing if that window was closed).
  - Mobile-initiated turns notify only mobile via direct Expo push (bypassing Paseo's 3-minute desktop presence delay) unless the phone is already in the foreground on that chat.
- **Subagent-aware filtering:** Subagents never send notifications, and a main agent waits until all of its active child Paseo subagents finish before sending one final notification to the original initiating client (background shell commands, terminals, and workspace scripts are ignored).

## Installation

Install from the Paseo plugin registry (once listed) or directly from GitHub:

```bash
paseo plugin add git:<your-github-username>/paseo-notify-plugin
```

Or install from a local checkout:

```bash
paseo plugin install /absolute/path/to/paseo-notify-plugin
```

> **Tip:** To avoid duplicate alerts, turn off the matching built-in events in Paseo's **Settings → Notifications** (**Agent finished**, **Agent errored**, and **Agent needs permission** if you enable it in this plugin).

## Settings

Open **Settings → Plugins → Smart Notifications** to configure:

- **Events:** Agent finished, Agent errored, Agent needs permission
- **Desktop & Sound:** Desktop popup toggle, sound playback toggle, Gentle Alert or custom sound file path, and **Play** preview
- **Focus & Routing:** Suppress when focused in that chat, Wait for running subagents (main agents only), Route per turn to initiating client, Direct mobile push
- **Test & Status:** Live connected desktop/mobile client count and **Send test** button

## Development

```bash
npm install
npm run typecheck
npm run generate:sounds   # Regenerate assets/sounds/alert.wav
paseo plugin reload paseo-notify-plugin
```

## License

- Source code: [MIT](LICENSE)
- Bundled sound asset (`assets/sounds/alert.wav`): original work under MIT / CC0-1.0
