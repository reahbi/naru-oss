<div align="center">
  <img src="https://reahbi.github.io/naru-oss/logo-256.png" alt="naru logo" width="76" />

  <h1>naru</h1>

  <p><strong>Run Claude Code, OpenAI Codex, and Gemini across all your computers — from one calm screen.</strong></p>

  <p>
    <a href="README.md"><strong>English</strong></a> ·
    <a href="README.ko.md">한국어</a> ·
    <a href="https://reahbi.github.io/naru-oss/">Website &amp; Demo Videos</a> ·
    <a href="INSTALL.md">Install Guide</a>
  </p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-23201b?style=flat-square" alt="AGPL-3.0-or-later" /></a>
    <img src="https://img.shields.io/badge/Node.js-22-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22" />
    <img src="https://img.shields.io/badge/OS-macOS%20%7C%20Windows%20%7C%20Linux-555555?style=flat-square" alt="macOS Windows Linux" />
    <img src="https://img.shields.io/badge/AI-Claude%20%7C%20Codex%20%7C%20Gemini-c96442?style=flat-square" alt="Claude Codex Gemini" />
  </p>

  <br />

  <a href="https://reahbi.github.io/naru-oss/">
    <img src="assets/readme-workspace-en.webp" alt="naru desktop workspace" width="92%" />
  </a>

  <p><sub>Self-hosted, local-first, zero open ports. Modified fork of <a href="https://github.com/siteboon/claudecodeui">CloudCLI UI</a>.</sub></p>
</div>

---

## Why naru?

Every AI coding CLI is great on its own — until you have three AIs, multiple accounts, a Mac at home, a Windows PC at work, and a phone in your pocket.

**naru** puts your local **Claude Code**, **OpenAI Codex**, and **Gemini** into one clean desktop workspace. Each computer runs its own private naru server; connect them over your private **Tailscale** network, and one always-on machine (the hub) lets you see and control every project from anywhere.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🤖 Three AIs, One Experience</h3>
      Run <strong>Claude Code</strong>, <strong>OpenAI Codex</strong>, and <strong>Gemini</strong> side by side with unified chat history, native <code>/</code> commands, approval cards, mid-turn steering, and <strong>one-click model handoff</strong> to continue a session on another AI.
    </td>
    <td width="50%" valign="top">
      <h3>🌐 Side Browser &amp; Android Phone Screen</h3>
      Preview local web apps right next to the chat — <strong>annotate, grab DOM elements, or draw</strong> directly on the page. Switch to <strong>Phone</strong> to stream and control real Android phones (USB/Wi-Fi) or AVD emulators.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🌿 Worktrees, Sub-agents &amp; Side Ask</h3>
      Start isolated Git worktree chats and merge branches back from the UI. Delegate tasks to another AI in an auto-isolated worktree, or pop open <strong>Quick Side Question</strong> (<code>/side</code>) without interrupting a running turn.
    </td>
    <td width="50%" valign="top">
      <h3>⏰ Smart Schedules &amp; Flow View</h3>
      Track running turns, approvals, and completions in <strong>Flow</strong>. Schedule recurring jobs with multi-weekday pickers, cron, isolated worktrees, and fresh-chat auto-archiving — all surviving server restarts.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔄 Multi-Account Pool &amp; Auto-Resume</h3>
      Keep multiple Claude &amp; Gemini accounts in an encrypted local vault, monitor 5-hour and weekly usage with reset timers, auto-switch on limits, and resume automatically when quota resets.
    </td>
    <td width="50%" valign="top">
      <h3>🎙️ Voice, Window Capture &amp; Themes</h3>
      Pick from 3 curated voice models per OS with zero-token filler/dictionary cleanup, attach any active window with <code>Alt+Shift+V</code> (<code>⌥⇧V</code>), customize themes, or control naru from a Stream Deck / Mirabox.
    </td>
  </tr>
</table>

---

## ⚡ Quick Start (1 Line to Any AI)

Already have **Claude Code**, **Codex**, or **Gemini** on your computer? Copy and paste this single line — your AI will read [INSTALL.md](INSTALL.md) and set up everything for you:

```text
Clone https://github.com/reahbi/naru-oss into ~/naru and install naru on this computer following INSTALL.md inside it.
```

> **What happens next:**
> 1. Your AI installs any missing prerequisites (git, Node 22, Claude Code), builds naru, and registers it as a background service.
> 2. It only pauses when your own click or sign-in is needed (AI login, installer confirmation, optional Tailscale).
> 3. naru opens straight to **AI connection check** — **no username or password required** on your own computer by default (you can enable lock screen anytime in **Settings › Security**).
>
> Re-running the same line is completely safe — anything already installed is skipped.

<details>
<summary><strong>Without an AI: one-command installer (Mac &amp; Windows)</strong></summary>

<br />

Clone the repo, then run the installer for your OS:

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
- `--check-only` / `-CheckOnly` — inspect prerequisites without changing anything
- `--language en|ko` / `-Language en|ko` — set initial UI language
- `--skip-desktop` / `-SkipDesktop` or `--skip-aside` / `-SkipAside` — skip optional desktop app or Aside
- `-WithVoice` (Windows) — pre-install local CPU voice dictation (also offered on first launch)

</details>

<details>
<summary><strong>Manual install step by step</strong></summary>

<br />

**1. Clone and build** (use `git clone` so in-app **Settings › Update** works; on Mac, keep it in `~/naru` rather than `~/Documents` or `~/Desktop` to avoid macOS folder-access prompts):

```bash
git clone https://github.com/reahbi/naru-oss.git ~/naru
cd ~/naru/apps/web
npm ci
npm run build:client
```

> Run `npm ci` without `--ignore-scripts` so native terminal and SQLite modules build properly.

**2. Register as a background service**

- **macOS:**
  ```bash
  scripts/naru-server-launchd.sh print     # verify Node 22 & AI CLI paths
  scripts/naru-server-launchd.sh install   # starts on login, restarts on exit
  ```
- **Windows (PowerShell):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts\naru-server-windows.ps1 install
  ```

No `.env` file is required — naru listens on `127.0.0.1:3001` only. Copy `apps/web/.env.example` to `apps/web/.env` only when customizing options (e.g. `NARU_DEFAULT_LANGUAGE=en`).

**3. Open & verify**
- Open **http://localhost:3001** in your browser.
- Run a health check anytime:
  ```bash
  node scripts/naru-doctor.mjs
  ```

</details>

---

## 📸 Visual Tour

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme-sideview-en.webp" alt="Side view browser, Phone tab, and Quick Side Question" width="100%" /><br />
      <strong>Side View (Browser · Phone) &amp; Quick Side Question</strong>
    </td>
    <td width="50%" align="center">
      <img src="assets/readme-voice-en.webp" alt="Voice 3-model picker and instant dictation cleanup" width="100%" /><br />
      <strong>Voice 3-Model Picker &amp; Zero-Token Cleanup</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme-schedules-en.webp" alt="Smart schedules with multi-weekday, fresh chat, and worktree isolation" width="100%" /><br />
      <strong>Schedules: Multi-Weekday, Fresh Chat &amp; Worktree</strong>
    </td>
    <td width="50%" align="center">
      <a href="https://reahbi.github.io/naru-oss/">
        <img src="https://reahbi.github.io/naru-oss/assets/videos/poster-tutorial-en.jpg" alt="Watch naru demo videos" width="100%" />
      </a><br />
      <strong><a href="https://reahbi.github.io/naru-oss/">🎬 Watch Short Demo Videos &amp; Interactive Tour →</a></strong>
    </td>
  </tr>
</table>

---

## 🖥️ Connect Your Other Computers &amp; Phone (Optional)

By default, naru stays **100% local** to the computer you installed it on. To access it from your other computers or phone privately over **Tailscale** (free for personal devices, zero port forwarding):

Open **[Add a computer]** from the top-left computer button (or **Settings › Computer**):

| | Ask naru (Recommended) | Do it yourself |
|---|---|---|
| **Best for** | You already added a project folder | Prefer clicking buttons step by step |
| **How it works** | Tell naru `"Connect my other computer"` — it sets up Tailscale, opens this machine on your tailnet, discovers others, and adds them | ① Open this computer to your devices ② Install naru on the other PC &amp; sign into the same Tailscale account ③ Discover &amp; add |
| **Your part** | Sign into Tailscale &amp; approve HTTPS once | Same + button clicks |

> **Security rule — never do:** `HOST=0.0.0.0`, router port forwarding, `tailscale funnel`, or `VITE_IS_PLATFORM=true` (disables authentication).

<details>
<summary><strong>Manual Tailscale &amp; multi-machine hub CLI setup</strong></summary>

<br />

1. **Set a password first** in **Settings › Security** before exposing naru on your tailnet.
2. Serve naru on your private tailnet:
   - **Mac:** `scripts/serve-tailscale.sh`
   - **Windows:** `tailscale serve --bg 3001`
3. Add two lines to `apps/web/.env` and restart naru:
   ```env
   NARU_TS_HOST=<this-machine>.<tailnet>.ts.net
   NARU_OWNER_LOGINS=<your-tailscale-email>
   ```
4. Link another machine from your hub computer via **Settings › Computer › Add a computer**, or CLI:
   ```bash
   printf '%s' "<password>" | NARU_USER=<account> node scripts/naru-hub.mjs add <other-machine>.<tailnet>.ts.net
   ```
   Once linked, **Settings › Update** on the hub keeps every computer and desktop app in sync.

</details>

---

## 📋 Requirements

- **git** and **Node 22** (`apps/web/.nvmrc`)
- **At least one local AI CLI:** **Claude Code** (`claude`), **OpenAI Codex** (`codex`), or **Gemini** (`agy`) — naru reuses your existing local login or API key (`--install-missing` installs Claude Code if none is found)
- **Tailscale** *(optional — only needed for multi-device access)*
- **Windows only:** Python and Visual Studio Build Tools if a native module needs compiling

---

## 🧩 Optional Add-ons

Every add-on stays off until you turn it on.

<details>
<summary><strong>🎙️ Local Voice Dictation &amp; TTS</strong></summary>

<br />

- **Mac (Apple Silicon + Homebrew):** Offered on first launch and in **Settings › Voice** (one click). Installs Cohere Transcribe 2 (~3.4 GB) or lightweight SenseVoice ONNX (~253 MB). Manual: `scripts/naru-voice-launchd.sh install-dictation` (or `install` for dictation + Qwen3-TTS read-aloud).
- **Windows (CPU-only, no GPU needed):** Offered on first launch and in **Settings › Voice** (`whisper.cpp`, ~600 MB). Manual: `scripts\naru-voice-windows.ps1 install -Language en`.

</details>

<details>
<summary><strong>💻 Thin Desktop App (Mac &amp; Windows)</strong></summary>

<br />

Enables the embedded real side-view browser (with Annotate / Grab / Draw), `Alt+Space` Quick Ask, and `Alt+Shift+V` global window capture.

```bash
cd apps/web
npm run desktop:naru:dist:mac    # or desktop:naru:dist:win
```

Installers appear under `apps/web/release/naru-desktop/`. Once installed, naru's built-in updater keeps the desktop app updated automatically.

</details>

<details>
<summary><strong>🎛️ Physical Deck (Mirabox / Stream Deck)</strong></summary>

<br />

Works with Elgato Stream Deck software (and OpenDeck on Mirabox/Linux). Verified on Mirabox N4 Pro; experimental layouts for Stream Deck + / MK.2 / Mini / Neo / XL.

- Open **Settings › Computer › Deck**, ask naru `"Set up my deck"`, or run `scripts/install-deck-mac.sh` / `scripts\install-deck-windows.ps1`.
- Never overwrites existing profiles — drag `"naru → naru"` onto any empty key slot.

</details>

<details>
<summary><strong>📬 External Mailbox &amp; Extra AI Backends</strong></summary>

<br />

- **Mailbox (`apps/post`):** Receive reviews, purchases, or inquiries from your own sites via a Cloudflare Worker + D1 (`cd apps/post && npm ci && npx wrangler deploy`), then connect via `POST /api/mailbox/config`.
- **Gemini (`agy`):** Install &amp; sign in to Antigravity CLI, then pick Gemini in the provider selector.
- **Claude via Kiro:** Set `KIRO_CLAUDE_BASE_URL` and `KIRO_CLAUDE_AUTH_TOKEN` in `apps/web/.env`.

</details>

---

## 🛠️ Project Layout, Updates &amp; Development

<details>
<summary><strong>Folders, data locations, backup, updates &amp; uninstall</strong></summary>

<br />

| Folder | Purpose |
|---|---|
| `apps/web` | naru server (Express + WebSocket), React + Vite UI, and thin Electron shell (`electron/naru`) |
| `apps/deck` | Mirabox / Stream Deck plugin *(optional)* |
| `apps/post` | Cloudflare Worker mailbox *(optional)* |
| `scripts` | Service setup, health doctor, backup, updater, and local voice server |

- **Data:** `~/.cloudcli` (settings DB `auth.db`, uploads), `~/.naru` (themes &amp; fonts). Chat transcripts are read directly from each AI CLI's own local history.
- **Backup:** `node scripts/naru-backup.mjs install`
- **Update:** Click **naru update** in the sidebar or **Settings › Update**, or run `node scripts/naru-update.mjs --ref origin/main --fetch`.
- **Uninstall service:** Mac `scripts/naru-server-launchd.sh uninstall` · Windows `scripts\naru-server-windows.ps1 uninstall`

</details>

<details>
<summary><strong>Development &amp; tests</strong></summary>

<br />

```bash
cd apps/web
npm run dev             # Express server + Vite dev server
npm run test:client     # UI tests (vitest)
npm run test            # Server tests (node:test)
```

See [AGENTS.md](AGENTS.md) for contribution guidelines.

</details>

---

## License

Licensed under [AGPL-3.0-or-later](LICENSE). `apps/web` is a modified fork of [CloudCLI UI](https://github.com/siteboon/claudecodeui) (`80fbeac`) and preserves its Section 7 additional terms and [`apps/web/NOTICE`](apps/web/NOTICE) (including third-party MIT notices such as [Orca](https://github.com/stablyai/orca)).

naru is an independent project and is not affiliated with Anthropic, OpenAI, Google, Siteboon AI B.V. / CloudCLI, Elgato / Corsair, Mirabox, or Ulanzi.
