# Security Policy

## Threat model

naru is a **personal, local-first** control panel for AI coding agents that work with your files, your shell and your CLI logins. Treat access to a naru server as shell access to that computer.

### Defaults
- **Loopback only.** The server binds to `127.0.0.1:3001` and accepts no connections from other hosts on your LAN. Requests whose `Host` header is neither loopback nor this computer's own Tailscale name are refused, and so are requests from another web page's origin.
- **No password on the computer itself, lock optional.** On `localhost` naru opens without a password. On a computer other people use, turn on the password lock in **Settings › Security**.
- **Remote access through Tailscale only.** Your other devices reach naru through `tailscale serve`. A remote sign-in needs either the password or a Tailscale login listed in `NARU_OWNER_LOGINS`.
- **Tool calls ask first.** New Claude Code, Codex and Gemini chats start in the `default` permission mode, which asks before a risky tool call. You can change the mode for a chat, or the starting mode with `NARU_DEFAULT_PERMISSION_MODE`.
- **Screen sharing is off.** Once you turn it on for a computer, any device on your Tailscale network can open that screen without a password.

### Never do
- Do **not** bind the server or the Vite dev server to `0.0.0.0` (`HOST=0.0.0.0`).
- Do **not** expose naru through router port forwarding or `tailscale funnel`.
- Do **not** commit `.env`, API keys, the database (`~/.cloudcli/auth.db`) or the saved AI accounts (`~/.cloudcli/provider-accounts/`).

## Supported versions

naru has no release branches. Security fixes go to the latest commit on the `main` branch of `https://github.com/reahbi/naru-oss`; update with **Settings › Update** or `node scripts/naru-update.mjs --ref origin/main --fetch`. Older commits are not patched.

## Reporting a vulnerability

Please report a vulnerability privately with **GitHub private vulnerability reporting** (Security › Advisories › Report a vulnerability) on `https://github.com/reahbi/naru-oss`, not in a public issue.

Please include:
- what the issue is and what it allows
- steps to reproduce it, or a minimal proof of concept
- the operating system, the Node version and the commit you tested

### What to expect

naru is maintained by one person. The aim is to acknowledge a report within a week and to say within two weeks whether it is accepted and what the plan is. A fix is published on `main` and credited in the advisory unless you ask otherwise. There is no bug bounty.
