# naru

**English** · [한국어](README.ko.md)

A personal multi-AI workspace to run and control **Claude Code**, **OpenAI Codex**, and **Gemini** across all of your computers (Mac, Windows, and Linux) from one screen. Each computer runs its own naru server; tie them together privately over Tailscale and one always-on computer (the hub) brings every machine's projects, chats, terminals, and files into a single view.

`apps/web` is a modified fork of CloudCLI UI (https://github.com/siteboon/claudecodeui).

## Key features

- **Multi-AI native runtimes in one workspace:** Run **Claude Code** (Agent SDK), **OpenAI Codex** (`app-server`), and **Gemini** (`agy acp`) side by side with unified transcripts, native `/` commands, interactive approval cards, question cards, and mid-turn steering.
- **Multi-account pool & automatic rotation:** Manage multiple Claude/Gemini accounts with encrypted local credential storage, real-time 5-hour/weekly usage and reset-time tracking, automatic account switching on rate limits, and automatic resume at the earliest reset window.
- **Multi-machine hub over Tailscale:** Connect Mac, Windows, and Linux machines privately over your tailnet with zero port forwarding, browse all projects in one sidebar, and update every computer (including the thin Electron desktop app) from **Settings › Update**.
- **Flow view & inline approvals:** Track active turns, waiting approvals, and recent completions across machines, reply or approve inline without switching chats, and review a daily **Yesterday summary**.
- **Git worktree sessions & one-click merge:** Spin up isolated Git worktree chats for any provider and merge completed branches back into the base repository directly from the UI.
- **Side browser view & element annotations:** Preview local dev servers next to the chat in naru's managed Chrome session, inspect DOM elements, and send annotated notes straight into the conversation.
- **Cross-chat handoffs & persistent schedules:** Delegate tasks between conversations or spawn new project chats, and schedule one-shot or recurring runs that survive restarts.
- **Extensible local ecosystem:** Custom themes & English/Korean i18n, optional local voice dictation/TTS (`whisper.cpp`), Mirabox / Stream Deck plugin (`apps/deck`), and an optional Cloudflare Workers mailbox (`apps/post`).

## Folders

| Folder | What it holds |
|---|---|
| `apps/web` | naru server (Express + WebSocket), UI (React + Vite), and thin desktop app (`electron/naru`) |
| `apps/deck` | Mirabox / Stream Deck plugin (optional) |
| `apps/post` | Cloudflare Worker mailbox for external reviews/inquiries (optional) |
| `scripts` | Background service setup, health doctor, backup, updater, and local voice server |

## Install: one line to an AI

Send this single line to any coding AI running on your computer (Claude Code in the desktop app or terminal, Codex, etc.):

> Clone https://github.com/reahbi/naru-oss into ~/naru and install naru on this computer following INSTALL.md inside it.

The AI reads [INSTALL.md](INSTALL.md) and sets up prerequisites (git, Node 22, Claude Code), naru, the side browser, the desktop app, and optionally Aside. It only pauses where your own click or sign-in is required:

| Where you step in | What to do |
|---|---|
| Windows "Allow this app to make changes?" | Click **Yes** |
| AI asks to run commands | Approve |
| Claude Code sign-in (if not signed in yet) | Sign in via browser as guided |
| Desktop app installer / Windows SmartScreen | **Next → Install** (if warned: **More info → Run anyway**) |
| Aside (optional) | Choose whether to install and sign in inside the Aside app |
| Other devices (optional) | Answer if you want Tailscale, then sign in inside the Tailscale app — or use **[Add a computer]** from the top-left computer button later |

When finished, naru opens directly to **AI connection check** and a short walkthrough — no username or password is required on your own computer by default. If you want a lock screen later, enable a password under **Settings › Security**. Re-running the same line is safe — anything already installed is skipped.

> Without an AI: from the cloned folder, run `scripts/install-mac.sh --install-missing` on Mac or `powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -InstallMissing` on Windows. Use `--check-only` / `-CheckOnly` to inspect first, `--language en|ko` / `-Language en|ko` to set the default language, `--skip-aside` / `-SkipAside` and `--skip-desktop` / `-SkipDesktop` to skip optional parts, or `-WithVoice` on Windows to pre-install local dictation (otherwise offered on first run).

## Requirements

- **git**
- **Node 22** (`apps/web/.nvmrc`). Other Node major versions fail tests.
- **At least one local AI CLI:** **Claude Code** (`claude`, `claude auth login`), **OpenAI Codex** (`codex`), or **Gemini** (`agy`). naru reuses your existing local sign-in (or API key). If none is installed yet, `--install-missing` installs Claude Code.
- **Tailscale** (optional — only needed to access naru from your other devices).
- Windows: Python and Visual Studio Build Tools if a native module needs compiling.

## Manual install (single computer)

### 1. Clone and build

```bash
git clone https://github.com/reahbi/naru-oss.git ~/naru
cd ~/naru/apps/web
npm ci
npm run build:client
```

- **Mac:** Avoid cloning under `~/Documents`, `~/Desktop`, or `~/Downloads`, where macOS privacy prompts can stall the background server. Use `~/naru`.
- **Use `git clone` instead of GitHub's Download ZIP:** in-app one-click updates (**Settings › Update**) require a git clone.
- Run `npm ci` without `--ignore-scripts` so native terminal/SQLite modules build properly.

### 2. Run as a background service

- **Mac**
  ```bash
  scripts/naru-server-launchd.sh print     # verify Node 22 and claude paths
  scripts/naru-server-launchd.sh install   # starts on login, restarts on exit
  ```
- **Windows** (PowerShell)
  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts\naru-server-windows.ps1 install
  ```

No `.env` file is required — naru listens on `127.0.0.1:3001` only. Copy `apps/web/.env.example` to `apps/web/.env` when you want to customize settings (such as `NARU_DEFAULT_LANGUAGE=en`).

### 3. First launch

Open **http://localhost:3001** in your browser. On your own computer, naru starts without requiring a username or password, guiding you through **AI connection check**, optional Git identity, and a short tour. If you share the machine or want a lock screen, enable password lock (on open, after reboot, on idle, or manual) under **Settings › Security**.

### 4. Health check

```bash
node scripts/naru-doctor.mjs
```

`✗` marks items to fix; `⚠` marks optional enhancements (backups, sleep prevention, Tailscale).

## Connect other devices (Tailscale, optional)

Without Tailscale, naru stays strictly on the computer where you installed it. To reach it from another computer or phone, open **[Add a computer]** from the top-left computer button (or **Settings › Computer** in the browser):

| | Ask naru (Recommended) | Do it yourself |
|---|---|---|
| Best for | This computer already has at least one project folder | Prefer clicking step-by-step buttons |
| How it works | Starts a chat ("Connect my other computer") that sets up Tailscale, opens this computer on your tailnet, discovers others, and adds them | ① Open this computer to your devices ② Install on the other computer (copy one line) & sign into the same Tailscale account ③ Discover & add |
| Your part | Sign in to Tailscale (same account on each device) and approve HTTPS once | Same + button clicks |

**Never do:** `HOST=0.0.0.0`, router port forwarding, `tailscale funnel`, or `VITE_IS_PLATFORM=true` (disables authentication).

## Desktop app (optional)

```bash
cd apps/web
npm run desktop:naru:dist:mac    # or desktop:naru:dist:win
```

Installers appear under `apps/web/release/naru-desktop/`. The desktop app is a thin shell over your naru servers; once installed, naru's built-in updater keeps the desktop app in sync automatically.

## Optional features

Every optional feature stays off until configured:

| Feature | Requirements | How to enable |
|---|---|---|
| **Voice dictation** (Windows) | CPU-only `whisper.cpp` (~600 MB one-time download) | Offered on naru's first-run screen and in Settings › Voice (one button). By hand: `scripts\naru-voice-windows.ps1 install -Language en`, or `install-windows.ps1 -WithVoice` |
| **Voice dictation** (Mac) | Apple Silicon Mac + Homebrew (Python 3.11 is installed if missing); Cohere Transcribe 2 (~3.4 GB) | Offered on naru's first-run screen and in Settings › Voice. By hand: `scripts/naru-voice-launchd.sh install-dictation` (writes `.env` itself) |
| **Voice** (dictation & read-aloud on Mac) | Apple Silicon Mac + Homebrew (`whisper-cpp`, `ffmpeg`, `python@3.11`) | `scripts/naru-voice-launchd.sh install`, then set `VOICE_API_BASE_URL=http://127.0.0.1:3011/v1` in `.env` |
| **Gemini chats** | Antigravity CLI `agy` installed & signed in | Pick Gemini in the provider selector |
| **Claude via Kiro** | External Kiro gateway (e.g. `kiro-lb`) | Set `KIRO_CLAUDE_BASE_URL` and `KIRO_CLAUDE_AUTH_TOKEN` in `.env` |
| **Deck** (Mirabox / Stream Deck, optional) | Mac or Windows + Elgato Stream Deck app (or separate OpenDeck install for Mirabox/Linux). Verified on Mirabox N4 Pro; experimental layouts for Stream Deck + / MK.2 / Mini / Neo / XL | Open **Settings › Computer › Deck**, tell naru `"Set up my deck"`, or run `scripts/install-deck-mac.sh` / `scripts\install-deck-windows.ps1`. Never touches existing profiles — just drag `"naru -> naru"` onto one empty slot. |
| **Mailbox** (reviews/inquiries from your sites) | Cloudflare account (Workers + D1) | Deploy `apps/post` and connect via `POST /api/mailbox/config` |

## Data, updates, and uninstall

- **Data:** `~/.cloudcli` (account, preferences DB `auth.db`, uploads), `~/.naru` (downloaded fonts/themes). Chat transcripts are read directly from each AI CLI's local history (e.g. `~/.claude/projects`).
- **Backup:** `node scripts/naru-backup.mjs install`
- **Update:** Click **naru update** in the sidebar or **Settings › Update**, or run `node scripts/naru-update.mjs --ref origin/main --fetch`.
- **Stop / uninstall service:** Mac `scripts/naru-server-launchd.sh uninstall`, Windows `scripts\naru-server-windows.ps1 uninstall`.

## Development

```bash
cd apps/web
npm run test:client     # UI tests (vitest)
npm run test            # Server tests (node:test)
npm run dev             # Express server + Vite dev server
```

See [AGENTS.md](AGENTS.md) for contribution guidelines.

## License

Licensed under [AGPL-3.0-or-later](LICENSE). `apps/web` is a modified fork of [CloudCLI UI](https://github.com/siteboon/claudecodeui) (`80fbeac`) and preserves its Section 7 additional terms and `apps/web/NOTICE`. naru is an independent project and is not affiliated with Anthropic, OpenAI, Google, Siteboon AI B.V. / CloudCLI, Elgato / Corsair, Mirabox, or Ulanzi.
