# Security Policy

## Threat Model

naru is a **personal, local-first** control plane for AI coding agents running with access to your local filesystem, shell, and CLI sessions. Treat any access to a naru server as equivalent to shell access on that machine.

### Safe Defaults
- **Loopback only by default:** The server binds to `127.0.0.1:3001` and does not accept connections from other hosts on your LAN.
- **Local-only passwordless start with optional lock:** On `localhost`, you can start immediately without a password and optionally enable a lock screen (**Settings › Security**) for shared machines.
- **Private remote access only:** Remote access from your other devices is designed exclusively for **Tailscale** (`tailscale serve`) with owner verification (`NARU_OWNER_LOGINS`) or password authentication.
- **Permission prompts by default:** Public installs default new Claude Code, Codex, and Gemini sessions to `default` (ask before risky tool calls).

### Never Do
- Do **not** bind the server or Vite dev server to `0.0.0.0` (`HOST=0.0.0.0`).
- Do **not** expose naru through router port forwarding or `tailscale funnel`.
- Do **not** set `VITE_IS_PLATFORM=true` (it disables authentication boundaries).
- Do **not** commit `.env`, API keys, auth databases (`~/.cloudcli/auth.db`), or encrypted credential vaults (`~/.cloudcli/provider-accounts/`).

## Reporting a Vulnerability

If you discover a security vulnerability in naru, please report it privately using **GitHub Private Vulnerability Reporting** (Security › Advisories › Report a vulnerability) on `https://github.com/reahbi/naru-oss` rather than opening a public issue.

Please include:
- A clear description of the issue and potential impact
- Steps to reproduce or a minimal proof of concept
- Affected OS, Node version, and commit SHA
