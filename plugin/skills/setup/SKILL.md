---
name: setup
description: Connect Away Mode to Microsoft Teams - sign in, find the Away Mode bot chat, send a test message and pair. Use when the user runs /away-mode:setup, asks to set up or re-pair Away Mode, or an Away Mode tool says it isn't connected or the sign-in expired.
---

# Set up Away Mode

Walk the user through connecting this Claude Code session to Teams, using the Away Mode MCP server's `setup` tool. Keep each message to the user short and concrete.

## Before you start

- If no Away Mode `setup` tool is available, the plugin's channel isn't running. Tell the user to restart Claude Code with:
  `claude --channels plugin:away-mode@awaymode`
  or, if their organization hasn't approved the plugin yet:
  `claude --dangerously-load-development-channels plugin:away-mode@awaymode`
  Then stop.
- If `setup` says the Tenant ID, Bot app ID and Bot secret aren't set: those come from `setup/create-app.ps1` (Windows) or `setup/create-app.sh`, run by the user or their IT admin. Point them to the README's setup section, then stop.

## Steps

0. If the user says they already signed in (for example in a session that has since closed), call `setup` with `step: "finish"` first. Away Mode keeps the pending code for about 15 minutes. If `finish` says sign-in expired, continue with step 1.
1. Call `setup` with `step: "start"`. Show the user the sign-in instruction it returns, exactly as given (a microsoft.com link and a code). Ask them to tell you when they've signed in.
2. When they say they're done, call `setup` with `step: "finish"`.
   - If it says the app isn't added in Teams, relay those instructions (upload `away-mode-teams.zip` in Teams, or add it from their organization's apps), wait for them, then call `finish` again. They don't need to sign in again.
   - If sign-in failed because their organization blocks device-code sign-in (an `AADSTS` error naming the device code flow or Conditional Access), say so plainly and offer **browser sign-in**: call `setup` with `step: "start"` and `method: "browser"`, show them the link it returns, and ask them to sign in and paste back the whole address of the blank page they land on. Then call `setup` with `step: "finish"` and `redirect_url` set to that address. If it says browser sign-in needs their own sign-in app, relay that: they need to rerun the installer with the workflow route's own app (not `-SignInApp graph-tools`); the sign-in code stays available. A bad paste (wrong address, wrong state, an error page) uses up that sign-in: the user must start browser sign-in again for a new link. If `finish` says to paste the address, ask for it; do not call `finish` again without it.
   - **Workflow route** (no Teams admin): `finish` sends the pairing card through the user's Power Automate flow; it arrives from **Workflows** in their "Chat with Flow bot". If `finish` returns a sign-in warning (the sign-in can do more than read chats), show it exactly and ask whether to continue. Only if they say yes, call `finish` again with `accept_scopes: true`. If it says the pairing card didn't arrive, relay the flow checks it gives. If it says their organisation needs an admin to approve the sign-in, relay that and stop.
3. Ask them to reply **hi** to the Away Mode bot in Teams (on the workflow route: in the chat with Workflows), then call `setup` with `step: "verify"`. If there's no reply yet, wait for them to confirm and verify again.
4. When it says "Paired", tell them they're ready: when they step away, they can just say so (for example "going to lunch, back at 1:30").

## Rules

- Never ask the user to paste a password, token or secret into the chat. The sign-in code goes into Microsoft's page, not here.
- One exception, for browser sign-in only: the `nativeclient` address the browser lands on after sign-in. It only works with a secret held on this computer, expires in minutes and works once. Don't repeat it back or save it.
- Don't call `set_away` during setup.
