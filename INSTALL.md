# naru Installation Guide (for AI agents)

**English** · [한국어](INSTALL.ko.md)

Follow these steps when the user asks you to install naru according to `INSTALL.md` (usually by pasting the one-line prompt from `README.md`). Assume the user is a non-developer who delegated setup to you: complete every automated step without unnecessary questions, and pause only when human interaction is required — explaining in one plain sentence what to click.

## 0. Clone (if not already present)
- Target folder: `~/naru` on Mac, `%USERPROFILE%\naru` on Windows. On Mac, avoid `~/Documents`, `~/Desktop`, and `~/Downloads` (macOS privacy prompts can stall the background server). If already cloned, run `git pull --ff-only`.
- Install `git` first if missing: Windows `winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements`, Mac `xcode-select --install` (this opens a macOS dialog — ask the user to click **Install** and wait until it finishes before cloning).
- `git clone https://github.com/reahbi/naru-oss.git <target>`. If a GitHub sign-in prompt appears, ask the user to sign in.
- Run all following commands inside that folder.

**naru runs on your local AI CLI (Claude Code, Codex, or Gemini).** If none is signed in yet, install Claude Code (handled below) and ask the user to run `claude` in a new terminal to sign in via browser.

> Theme pictures: the theme board draws with Antigravity (`agy`) when it is installed and signed in, or Google Vertex via a `gcloud` login. With neither, the board AI draws simple pictures itself.

## Communication rules
- Announce each step in one short plain sentence ("Downloading and preparing naru — this takes a few minutes.").
- **Do not mention port numbers, folder paths, script/command names, or flags to the user.** Say "naru server", "installer", or "health check". Translate errors into plain cause + next step.
- Only ask where human input is needed; recommend the default first.
- Once naru opens, tell the user to review connected AIs and finish the short setup (local launch needs no password by default; optional password lock is in **Settings › Security**). Afterwards, ask once about connecting other devices via Tailscale.

## Human-only actions (never do these for the user)
- Clicking **Yes** on Windows UAC prompts
- Signing into Claude Code, Codex, Gemini, GitHub, or Tailscale in the browser
- Setting an optional lock **password** in Settings › Security (never ask for passwords in chat)
- Allowing antivirus prompts if shown

## Never do
- Exposing naru to the public network: `HOST=0.0.0.0`, router/firewall port forwarding, `tailscale funnel`, or `VITE_IS_PLATFORM=true`
- Piping remote scripts into a shell (`irm … | iex`, `curl … | sh`)
- Changing system-wide execution policies or disabling antivirus (use `-ExecutionPolicy Bypass` per command only)
- Printing tokens, passwords, or `.env` secrets

## Windows

1. **Check prerequisites:**
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File scripts/install-windows.ps1 -CheckOnly
   ```
2. **Install missing tools & naru:**
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File scripts/install-windows.ps1 -InstallMissing
   ```
   - Pass `-Language en` (or `-Language ko`) if the user wants a specific default language; otherwise the script auto-detects from Windows culture.
   - If another Node major version (not 22) is installed, ask before switching.
   - If `claude login: NO`, ask the user to sign in by running `claude` in a new PowerShell window (skip if you are Claude Code running locally on that machine).
3. **Run install** (if skipped step 2):
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File scripts/install-windows.ps1
   ```
   - Dictation is not installed here: naru's first-run screen offers it ("Speak instead of typing", or Settings › Voice later); pass `-WithVoice` to install it now. Also: optional Aside connection if already installed (`-SkipAside`), desktop app installer (`-SkipDesktop`), health check, and opening naru. Aside is never forced open — mention it only if the user asks for their own signed-in browser.
4. **First launch:** Naru opens at `http://localhost:3001` directly to **AI connection check** without needing a password (Git identity can be skipped). Password lock can be enabled later under **Settings › Security**.
5. **Verify:** `node scripts/naru-doctor.mjs` — done once there are no `✗` items.

### Common Windows snags
| Symptom | What to do |
|---|---|
| `npm ci` fails with `node-gyp` / MSBuild / Visual Studio error | Prebuilt native binaries were not available. Install C++ build tools: `winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"` (and `winget install --id Python.Python.3.12 -e` if requested), then re-run install |
| `winget` is missing | Ask the user to install "App Installer" from Microsoft Store, or install manually (Git: git-scm.com, Node 22 MSI: nodejs.org, Claude Code: code.claude.com) |
| Execution policy blocks the script | Keep `-ExecutionPolicy Bypass` on the single command — do not alter system-wide policy |
| Antivirus blocks `node`, PowerShell, or the scheduled task | Ask the user to allow it in antivirus alerts and exclude the naru clone folder |
| Port 3001 is already in use | Tell the user which program is using it and ask whether to stop it |
| Server does not come up | Read the last lines of `%LOCALAPPDATA%\naru\logs\server.log` |

## Mac

1. **Check prerequisites:** `scripts/install-mac.sh --check-only`
2. If cloned under `~/Documents`, `~/Desktop`, or `~/Downloads`, ask before moving to `~/naru`.
3. **Install missing tools & naru:** `scripts/install-mac.sh --install-missing` (pass `--language en` or `--language ko` to override OS auto-detection). If Homebrew is missing, ask the user to paste the official install command from https://brew.sh into their terminal.
4. **Run install** (if step 3 wasn't needed): `scripts/install-mac.sh`
5. Complete first-launch setup and verify with `node scripts/naru-doctor.mjs`.
6. If the server does not come up, check `~/Library/Logs/naru/err.log`. If it hangs without answering, check macOS **System Settings › Privacy & Security** for a pending prompt.

## Other devices (Tailscale) — ask once at the end
After first-launch setup finishes, ask: "Right now naru only runs on this computer. To use it from your phone or other computers, we can connect your own devices privately with Tailscale (free). Would you like to set that up now?"
- If **No**: let them know they can open **[Add a computer]** from the top-left computer button anytime.
- If **Yes**: install Tailscale (`winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements` on Windows, `brew install --cask tailscale-app` on Mac), ask the user to open Tailscale and sign in (same account on every device), then have them either tell naru "Open this computer for my other devices" or click **[Open this computer to my devices]** under **[Add a computer] › Do it yourself**. Never use `tailscale funnel`.

## Optional hardware (Stream Deck / Mirabox)
Do **not** ask about Stream Deck / Mirabox during first-time setup unless the user mentions having one. If they do, they can set it up anytime in **Settings › Computer › Deck**, by saying `"Set up my deck"` inside naru, or by running `scripts/install-deck-mac.sh` / `scripts/install-deck-windows.ps1`.
