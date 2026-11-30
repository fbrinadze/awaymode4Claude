# Away Mode

Away Mode relays Claude Code's questions, permission prompts, finished-task notes and errors to Microsoft Teams while you are away from your desk, and pushes your Teams replies back into the session. Turn it on with `/away-mode:away` and off with `/away-mode:back`.

## Install

```
/plugin marketplace add fbrinadze/awaymode4Claude
/plugin install away-mode@awaymode
/away-mode:setup
```

Away Mode runs on Bun, so Bun must be installed.

There are two routes to Teams: the bot route (needs a Teams admin) and the workflow route (no admin; a Power Automate flow you make sends the messages). See the setup guide linked below.

## What Away Mode runs, sends and fetches

Everything below starts on your computer. Away Mode opens no ports, needs no tunnel and runs no hosted server of its own.

- **Programs it runs.**
  - Bun runs `server/index.ts`, the channel server, and `hooks/hook.ts`, the hooks.
  - While vacation mode is on, it keeps the computer awake. On Windows that's the `SetThreadExecutionState` system call. On macOS it's `caffeinate`, plus `pmset -g batt` to check for a battery. On Linux it's `systemd-inhibit`, which stops by itself if the server stops.
  - Nothing else is started, and nothing is downloaded or installed at run time.
- **Microsoft sign-in** (`login.microsoftonline.com`): a device-code sign-in for your own account, to read your replies. Or, if your organisation blocks device codes, a browser sign-in: you sign in on Microsoft's page and paste the blank page's address back (a one-time code redeemed with a secret kept in the plugin's data folder for a few minutes, never stored after). Nothing listens on your computer.
  - Bot route scopes: `User.Read`, `Chat.Read`, `TeamsAppInstallation.ReadWriteSelfForUser`.
  - Workflow route scopes: `User.Read`, `Chat.Read`.
  - On the bot route, it also gets a bot token (`api.botframework.com`) with the bot secret you configure.
- **Sending to Teams.** Only while away mode is on. Away Mode sends the text of Claude's questions, permission requests (tool name, description and a short preview), finished-task notes, errors and vacation check-ins.
  - Bot route: messages go through the Bot Connector (`smba.trafficmanager.net`).
  - Workflow route: messages go to the Power Automate webhook URL you configure.
  - Text that looks like a credential request is replaced with a fixed "Sensitive request" message.
- **Reading Teams** (`graph.microsoft.com`): only while away mode is on, Away Mode polls the one chat with the Away Mode bot or the Workflows bot. Polling starts every 5 seconds and backs off to every 60. Only messages from your own Microsoft account are used; secret-looking replies are blocked and never reach Claude.
- **Idle time.** Only when you set `auto_away_minutes` above 0: Away Mode reads how long since your last keyboard or mouse input (Windows: the `GetLastInputInfo` call; macOS: it runs `ioreg -c IOHIDSystem`) every 30 seconds. It reads nothing else and sends nothing.
- **Stored on your computer.**
  - The bot secret, the workflow URL and the sign-in refresh token go in your OS keychain. Only if the keychain is unavailable, they go in a file in the plugin's data folder that only you can read.
  - Open questions, approvals and away times are kept in `state.json` in the same folder.
- **Not collected.** No analytics or telemetry, and nothing is sent to the author or to any other service.

## Organization admins

Channels must be enabled for the organization and Away Mode allowed. In managed settings:

```json
{"channelsEnabled": true, "allowedChannelPlugins": [{"marketplace": "awaymode", "plugin": "away-mode"}]}
```

Individual users still need to start Claude Code with `--dangerously-load-development-channels` while channels are a research preview. If people install Away Mode from a different marketplace, such as Anthropic's directory, use that marketplace's name in `allowedChannelPlugins`. `/plugin` shows the name.

## More

Full documentation, the Teams bot setup guide and the security model are in the [main README](https://github.com/fbrinadze/awaymode4Claude#readme). See also the [privacy policy](https://github.com/fbrinadze/awaymode4Claude/blob/main/PRIVACY.md).
