<div align="center">
  <img src="assets/logo-256.png" alt="naru logo" width="76" />

  <h1>naru</h1>

  <p><strong>Run Claude Code, OpenAI Codex, Gemini and OpenCode across all your computers — from one calm screen.</strong></p>

  <p>
    <a href="README.md"><strong>English</strong></a> ·
    <a href="README.ko.md">한국어</a> ·
    <a href="https://reahbi.github.io/naru-oss/">Website &amp; Demo Videos</a> ·
    <a href="INSTALL.md">Install Guide</a>
  </p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-23201b?style=flat-square" alt="AGPL-3.0-or-later" /></a>
    <img src="https://img.shields.io/badge/Node.js-22-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22" />
    <img src="https://img.shields.io/badge/OS-macOS%20%7C%20Windows-555555?style=flat-square" alt="macOS Windows" />
    <img src="https://img.shields.io/badge/AI-Claude%20%7C%20Codex%20%7C%20Gemini%20%7C%20OpenCode-c96442?style=flat-square" alt="Claude Codex Gemini OpenCode" />
  </p>

  <br />

  <a href="https://reahbi.github.io/naru-oss/">
    <img src="assets/readme-workspace-en.webp" alt="naru desktop workspace" width="92%" />
  </a>

  <p><sub>Self-hosted and local-first: nothing is exposed to your LAN or the internet. A modified fork of <a href="https://github.com/siteboon/claudecodeui">CloudCLI UI</a>.</sub></p>
</div>

---

## Why naru?

Every AI coding CLI is great on its own — until you have several of them, more than one account, a Mac at home, a Windows PC at work, and a phone in your pocket.

**naru** puts the AI CLIs installed on your computers into one desktop workspace. Each computer runs its own naru server; connect them over your private **Tailscale** network, and one always-on machine (the hub) lets you see and steer every project from any of them.

naru works with four AI CLIs: **Claude Code**, **OpenAI Codex**, **Gemini** (through the Antigravity CLI, `agy`) and **OpenCode**. Claude Code, Codex and Gemini get every feature below. OpenCode runs as a chat provider with its own models, MCP servers and skills, but without naru's built-in tools, approval cards or automatic resume after a usage limit.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Several AIs, one workspace</h3>
      Use <strong>Claude Code</strong>, <strong>Codex</strong> and <strong>Gemini</strong> side by side: one chat history, each AI's own <code>/</code> commands, approval cards, steering in the middle of a turn, and <strong>handing a conversation over</strong> to another AI.
    </td>
    <td width="50%" valign="top">
      <h3>Side browser and Android phone screen</h3>
      Preview a local web app right next to the chat. In the desktop app you can leave a <strong>Memo</strong> on an element, <strong>Grab</strong> it into the chat, or <strong>Draw</strong> on the page. The <strong>Phone</strong> tab shows and controls an Android phone (USB or Wi-Fi) or an emulator.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Worktrees, sub-agents and side questions</h3>
      Start a chat in its own Git worktree and merge the branch back from the UI. Hand a task to another AI in a worktree of its own, or ask a <strong>quick side question</strong> (<code>/side</code>) without interrupting the running turn.
    </td>
    <td width="50%" valign="top">
      <h3>Schedules and the Flow view</h3>
      <strong>Flow</strong> shows which turns are running, waiting for approval, or finished. Schedules repeat on the weekdays you pick or on a cron expression, can run in a worktree, can start a fresh chat each run, and survive a server restart.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Several accounts, automatic resume</h3>
      Keep more than one Claude or Gemini account on file (encrypted on disk with a key that stays on that computer), watch the 5-hour and weekly usage with their reset times, switch accounts when one hits its limit, and resume when the limit resets.
    </td>
    <td width="50%" valign="top">
      <h3>Voice, window capture and themes</h3>
      Dictate with a speech model that runs on your own computer, with filler-word and word-list cleanup that needs no AI call. Attach the front window with <code>Alt+Shift+V</code> (<code>⌥⇧V</code>), change the theme, or follow your sessions on a Stream Deck or Mirabox.
    </td>
  </tr>
</table>

---

## Quick start: one line to your AI

Already have **Claude Code**, **Codex** or **Gemini** on your computer? Paste this line into it. Your AI reads [INSTALL.md](INSTALL.md) and does the setup. Have none of them? Install naru with the script under "Without an AI", then add an AI from naru's first screen with its **Install** button: no commands to type for that part.

```text
Install naru on this computer following https://github.com/reahbi/naru-oss/blob/main/INSTALL.md
```

> **What happens next:**
> 1. Your AI downloads a naru release (built in advance, with its own Node: no git, Node or build tools needed) and starts it as a background service with the desktop app.
> 2. It stops only when your own click or sign-in is needed (an AI login, optionally Tailscale).
> 3. naru opens on **Check your AI**. For an AI that is not there yet, press **Install**: naru runs its official installer and signs you in right after. On your own computer there is no username or password by default; you can turn on a password lock in **Settings › Security**.
> 4. Once setup finishes, naru opens directly inside its own installed `naru` folder as your first project, so you can ask about it or try editing code right away.
>
> Later, **Settings › Update** swaps in each new version whole, and goes back to the previous one by itself if a new one does not start.

<details>
<summary><strong>Without an AI: the installer (Mac, Windows, Linux)</strong></summary>

<br />

**macOS / Linux**
```bash
curl -fsSL -o "${TMPDIR:-/tmp}/naru-install.sh" https://github.com/reahbi/naru-oss/releases/latest/download/install.sh && bash "${TMPDIR:-/tmp}/naru-install.sh"
```

**Windows (PowerShell)**
```powershell
Invoke-WebRequest -UseBasicParsing -OutFile "$env:TEMP\naru-install.ps1" https://github.com/reahbi/naru-oss/releases/latest/download/install.ps1
powershell -ExecutionPolicy Bypass -File "$env:TEMP\naru-install.ps1"
```

It downloads about 450 MB, checks it against the signed release list, registers the background service and installs the desktop app. The desktop app is not code-signed; if your antivirus asks, allow it.

</details>

<details>
<summary><strong>From source: the installer scripts (developers)</strong></summary>

<br />

Clone the repository, then run the installer for your OS (it needs git and Node 22 and builds naru on this computer):

**macOS**
```bash
git clone https://github.com/reahbi/naru-oss.git ~/naru
cd ~/naru
scripts/install-mac.sh --install-missing
```

**Windows (PowerShell)**
```powershell
git clone https://github.com/reahbi/naru-oss.git $HOME\naru
cd $HOME\naru
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -InstallMissing
```

Useful flags:
- `--check-only` / `-CheckOnly` — report what is installed and what is missing, change nothing
- `--language en|ko` / `-Language en|ko` — the language naru starts in
- `--skip-desktop` / `-SkipDesktop` and `--skip-aside` / `-SkipAside` — leave out the desktop app or the Aside step
- `-WithVoice` (Windows) — install dictation now (naru also offers it on first run)

Aside is a separate browser-agent app that lets an AI work in your own signed-in browser. naru does not need it: the installer only connects Aside when it is already installed.

</details>

<details>
<summary><strong>Manual install, step by step</strong></summary>

<br />

**1. Clone and build.** Use `git clone` rather than a ZIP download so that **Settings › Update** works. On a Mac, keep the clone in `~/naru` rather than under `~/Documents`, `~/Desktop` or `~/Downloads`, where macOS privacy prompts can stall a background server.

```bash
git clone https://github.com/reahbi/naru-oss.git ~/naru
cd ~/naru/apps/web
npm ci
npm run build:client
```

> Run `npm ci` without `--ignore-scripts`: the terminal and SQLite modules are native and need their install step.

**2. Register the background service.** The service scripts live in the repository root, so go back there first.

- **macOS:**
  ```bash
  cd ~/naru
  scripts/naru-server-launchd.sh print     # shows which Node 22 and claude it will use
  scripts/naru-server-launchd.sh install   # starts at login, restarts if it exits
  ```
- **Windows (PowerShell):**
  ```powershell
  cd $HOME\naru
  powershell -ExecutionPolicy Bypass -File scripts\naru-server-windows.ps1 install
  ```

No `.env` file is needed: naru listens on `127.0.0.1:3001` only. Copy `apps/web/.env.example` to `apps/web/.env` when you want to change an option (for example `NARU_DEFAULT_LANGUAGE=ko`).

**3. Open and check.**
- Open **http://localhost:3001** in your browser.
- Run the health check from the repository root at any time:
  ```bash
  node scripts/naru-doctor.mjs
  ```

</details>

<details>
<summary><strong>Linux: manual and experimental</strong></summary>

<br />

naru is developed and tested on macOS and Windows. On Linux (x64) the release installer works and registers a `systemd --user` service when one is available, but Linux is not a tested target, and the desktop app, the voice installers and computer screen sharing are not available.

What does exist: the server and the web UI are plain Node, so you can build them as in the manual install above and start the server yourself from `apps/web` with `npm run server:dev` (the same command the Mac service runs). If you run it as a systemd unit named `naru` (or name your unit in `NARU_SYSTEMD_UNIT`), **Settings › Update** and `scripts/naru-restart.mjs` restart it through `systemctl`. `scripts/naru-doctor.mjs` checks the listening address and the service on macOS and Windows only, so expect it to report those two lines as failed.

</details>

---

## Visual tour

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme-sideview-en.webp" alt="Side view with the browser, the Phone tab and a quick side question" width="100%" /><br />
      <strong>Side view (browser and phone) and a quick side question</strong>
    </td>
    <td width="50%" align="center">
      <img src="assets/readme-voice-en.webp" alt="Voice settings and dictation cleanup" width="100%" /><br />
      <strong>Voice settings and dictation cleanup</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme-schedules-en.webp" alt="A schedule with weekdays, a fresh chat each run and a worktree" width="100%" /><br />
      <strong>Schedules: weekdays, a fresh chat each run, a worktree</strong>
    </td>
    <td width="50%" align="center">
      <a href="https://reahbi.github.io/naru-oss/">
        <img src="https://reahbi.github.io/naru-oss/assets/videos/poster-tutorial-en.jpg" alt="Watch naru demo videos" width="100%" />
      </a><br />
      <strong><a href="https://reahbi.github.io/naru-oss/">Short demo videos and an interactive tour →</a></strong>
    </td>
  </tr>
</table>

---

## Connect your other computers and phone (optional)

By default naru can be reached only from the computer it is installed on. (The AI CLIs themselves still talk to their own services, as they do in a terminal.) To use naru from your other devices, connect them with **Tailscale**, a private network between your own devices that is free for personal use and needs no port forwarding.

Open **[Add a computer]** from the computer button at the top left, or go to **Settings › Computers**:

| | Ask naru (recommended) | Do it yourself |
|---|---|---|
| **Best when** | You already added a project folder | You prefer to press the buttons step by step |
| **How it works** | A new chat sends naru `"Connect my other computer"`. naru gets this computer ready, finds naru on your other devices through Tailscale and adds them | ① Open this computer to your devices ② On the other computer: install naru and sign in to the same Tailscale account ③ Find and add it |
| **Your part** | Sign in to Tailscale and approve HTTPS once | The same, plus the buttons |

On a phone, open naru's Tailscale address in the browser. The phone app and the voice secretary are not in this repository.

> **Never do this:** `HOST=0.0.0.0`, router port forwarding, or `tailscale funnel`. Each of them puts a server with shell access on a network you do not control.

<details>
<summary><strong>By hand: Tailscale and the hub from a terminal</strong></summary>

<br />

1. Turn on the password lock in **Settings › Security**. The hub command in step 4 signs in with that password.
2. Serve naru on your tailnet only (run from the repository root):
   - **Mac:** `scripts/serve-tailscale.sh`
   - **Windows:** `tailscale serve --bg 3001`
3. Add two lines to `apps/web/.env` and restart naru:
   ```env
   NARU_TS_HOST=<this-machine>.<tailnet>.ts.net
   NARU_OWNER_LOGINS=<your-tailscale-login>
   ```
4. On the hub, add the other computer in **Settings › Computers**, or from the repository root:
   ```bash
   printf '%s' "<password>" | NARU_USER=<login name> node scripts/naru-hub.mjs add <other-machine>.<tailnet>.ts.net
   ```
   `NARU_USER` is your naru login name; it is `local` on an install that started without a password.
   Once linked, **Settings › Update** on the hub updates every computer and its desktop app.

</details>

---

## Requirements

- **Nothing else for a release install** (it carries its own Node). From source: **git** and **Node 22** (`apps/web/.nvmrc`)
- **At least one AI, signed in:** Claude Code (`claude`), OpenAI Codex (`codex`), Gemini (`agy`) or OpenCode (`opencode`). naru uses the login or API key the CLI already has. Codex comes with naru; Claude Code and Gemini install from naru's first screen or from the AI tab in **Settings** with **Install**. The installer scripts bring an installed Claude Code and `agy` up to date.
- **Tailscale** *(optional — only to reach naru from other devices)*
- **Windows only:** Python and Visual Studio Build Tools, if a native module has to be compiled

---

## Optional add-ons

Each add-on stays off until you turn it on.

<details>
<summary><strong>Local dictation and read-aloud</strong></summary>

<br />

- **Mac (Apple Silicon, Homebrew):** offered on first run and in **Settings › Voice**. It installs Cohere Transcribe 2 (a 2.6 GB model, about 3.4 GB with its Python packages). By hand: `scripts/naru-voice-launchd.sh install-dictation`, or `install` for dictation plus read-aloud with Qwen3-TTS.
- **Windows (CPU only, no graphics card needed):** offered on first run and in **Settings › Voice**. It installs `whisper.cpp` with the Whisper Large v3 Turbo model (about 600 MB). By hand: `scripts\naru-voice-windows.ps1 install -Language en`. Dictation only.
- **Any OpenAI-compatible speech endpoint,** including a cloud one, works through `VOICE_API_BASE_URL` in `apps/web/.env`. What you say is then sent to that endpoint.

</details>

<details>
<summary><strong>Desktop app (Mac and Windows)</strong></summary>

<br />

The desktop app adds the real side browser (Memo, Grab, Draw), **Quick ask** from any app with `Alt+Space`, and window capture with `Alt+Shift+V`. The installers build it for you; to build it yourself:

```bash
cd apps/web
npm run desktop:naru:dist:mac    # or desktop:naru:dist:win
```

The result appears under `apps/web/release/naru-desktop/`. The build is not code-signed, so Windows shows an "unknown publisher" warning when you run its installer. After the first install, **Settings › Update** updates the app together with the server.

</details>

<details>
<summary><strong>Stream Deck and Mirabox</strong></summary>

<br />

A plugin for the Elgato Stream Deck app (and OpenDeck) puts your sessions on the keys. It is tested on a Mirabox N4 Pro; layouts for Stream Deck +, MK.2, Mini, Neo and XL follow the published key grids and are not yet tested on the hardware. Details: [apps/deck/README.md](apps/deck/README.md).

- Install it from **Settings › Computers › Deck**, by telling naru `"Set up my deck"`, or with `scripts/install-deck-mac.sh` / `scripts\install-deck-windows.ps1`.
- Your existing profiles are not changed. After the install, restart the Stream Deck app, find the **naru** category in its action list and drag the action also called **naru** onto one empty key. Pressing that key opens naru's own key layout.

</details>

<details>
<summary><strong>Mailbox for outside news</strong></summary>

<br />

`apps/post` is a small Cloudflare Worker (with a D1 database) that you deploy to your own Cloudflare account. Your sites and apps post reviews, purchases or inquiries to it, and naru collects them once a minute. How to deploy and connect it: [apps/post/README.md](apps/post/README.md).

</details>

---

## Project layout, data and updates

<details>
<summary><strong>Folders, data locations, backup, update and uninstall</strong></summary>

<br />

| Folder | Purpose |
|---|---|
| `apps/web` | The naru server (Express + WebSocket), the web UI (React + Vite) and the desktop app (`electron/naru`). Overview: [apps/web/docs/ARCHITECTURE.md](apps/web/docs/ARCHITECTURE.md) |
| `apps/deck` | Stream Deck / Mirabox plugin *(optional)* |
| `apps/post` | Cloudflare Worker mailbox *(optional)* |
| `scripts` | Installers, service setup, health check, backup, updater and the local voice server |

- **Data:** `~/.cloudcli` (the database `auth.db`, uploaded files, saved AI accounts) and `~/.naru` (themes, fonts, project memory, voice settings). Conversations are not copied: naru reads each AI CLI's own history. The names `~/.cloudcli`, `~/.claude-code-ui/plugins`, the `CLOUDCLI_*` environment variables and the macOS service label `com.claude.naru` are inherited from the upstream project and kept so that existing installs keep working.
- **Backup:** `node scripts/naru-backup.mjs install` backs the database up every day.
- **Update:** **naru update** in the sidebar or **Settings › Update**. A release install (in `~/Library/Application Support/naru/app`, `%LOCALAPPDATA%\naru\app` or `~/.local/share/naru/app`) keeps each version in its own folder, switches once no chat is running, and goes back by itself if the new one does not start; settings live in `naru.env` there. A clone of this repository moves to a release install on its next update; by hand, from source: `node scripts/naru-update.mjs --ref origin/main --fetch`.
- **Remove the service:** Mac `scripts/naru-server-launchd.sh uninstall` · Windows `scripts\naru-server-windows.ps1 uninstall`

</details>

<details>
<summary><strong>Development and tests</strong></summary>

<br />

```bash
cd apps/web
npm run dev             # Express server + Vite dev server
npm run test:client     # UI tests (vitest)
npm run test            # server tests (node:test)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to build, test and send changes.

</details>

---

## License

Licensed under [AGPL-3.0-or-later](LICENSE). `apps/web` is a modified fork of [CloudCLI UI](https://github.com/siteboon/claudecodeui) (`80fbeac`) and keeps its Section 7 additional terms and the notices in [`apps/web/NOTICE`](apps/web/NOTICE), which also lists the third-party work naru ships or adapts.

naru is an independent project and is not affiliated with Anthropic, OpenAI, Google, Siteboon AI B.V. / CloudCLI, Elgato / Corsair, Mirabox, or Ulanzi.
