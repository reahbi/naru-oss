# naru installation guide (for AI agents)

**English** · [한국어](INSTALL.ko.md)

Follow these steps when the user asks you to install naru according to `INSTALL.md`. Usually they pasted the one-line prompt from `README.md` ("Install naru on this computer following https://github.com/reahbi/naru-oss/blob/main/INSTALL.md"), and you (Claude Code, Codex or another AI) run commands on their computer. Assume the user is not a developer and has handed the whole setup to you: do everything you can without asking, and stop only where a person has to act — then say **in one plain sentence what to click**.

## 1. Install naru (a release — the normal way)
A release is naru built in advance: it brings its own Node, so this computer needs no git, Node or npm, and **Settings › Update** later swaps in each new version (going back by itself if one does not start).
- **Mac or Linux:**
  ```bash
  curl -fsSL -o "${TMPDIR:-/tmp}/naru-install.sh" https://github.com/reahbi/naru-oss/releases/latest/download/install.sh && bash "${TMPDIR:-/tmp}/naru-install.sh"
  ```
- **Windows (PowerShell):**
  ```powershell
  Invoke-WebRequest -UseBasicParsing -OutFile "$env:TEMP\naru-install.ps1" https://github.com/reahbi/naru-oss/releases/latest/download/install.ps1
  powershell -ExecutionPolicy Bypass -File "$env:TEMP\naru-install.ps1"
  ```
- It downloads naru (about 450 MB), checks it against the signed release list, starts the naru server as a background service (starts at login, restarts if it stops), installs the desktop app and opens on http://localhost:3001. Running it again on a computer that has naru stops and says so: updates go through **Settings › Update**.
- If no AI CLI is installed it says so: install Claude Code (Windows `winget install --id Anthropic.ClaudeCode -e`, Mac `brew install --cask claude-code`, or the installer from https://code.claude.com) and ask the user to sign in.
- If the server does not come up, read the `logs` folder next to the install (Mac `~/Library/Application Support/naru/app/logs`, Windows `%LOCALAPPDATA%\naru\app\logs`).
- Then continue with **First run** below (the last steps of the Windows and Mac sections) and **Other devices**.

## From source (only when the user asks to build naru from source or to develop it)
Everything below up to "Other devices" is the older way: a git clone that builds on this computer. A clone of the public repository moves itself to a release install on its next **Settings › Update** once a release exists.

### 0. Clone (if it is not there yet)
- Target folder: `~/naru` on a Mac, `%USERPROFILE%\naru` on Windows. On a Mac, avoid `~/Documents`, `~/Desktop` and `~/Downloads` (macOS privacy prompts can stall the background server). If naru is already in that folder, do not clone again: run `git pull --ff-only`.
- If `git` is missing, install it first: Windows `winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements` (then reload PATH), Mac `xcode-select --install` (a macOS dialog opens — ask the user to click **Install** and wait until it finishes).
- `git clone https://github.com/reahbi/naru-oss.git <target>`. If a GitHub sign-in prompt appears, ask the user to sign in.
- Run every command below inside that folder.

**naru works through an AI CLI on this computer: Claude Code, OpenAI Codex, Gemini (`agy`) or OpenCode.** The installer looks for the first three and brings the Claude Code and `agy` it finds up to date (a failed update does not stop the install). Having none of them does not stop it either: naru carries its own Codex, and naru's first screen, **Check your AI**, installs Claude Code or Gemini with one **Install** button and signs in right after. The "install what is missing" step installs Claude Code ahead of time when no AI CLI is found. If Claude Code is installed but not signed in, ask the user to run `claude` in a new terminal and sign in through the browser. If you are Claude Code running on that computer, it is already signed in.

> Theme pictures: the theme board draws with Antigravity (`agy`) when it is installed and signed in, or with Google Vertex through a `gcloud` login. With neither, the board's AI draws simple pictures itself.

## How to talk to the user
- Say what each step does in one short plain sentence ("Downloading and preparing naru — this takes a few minutes.").
- **Do not mention port numbers, folder paths, command, script or task names, or flags.** Say "naru server", "installer", "health check". When something fails, give the cause and the next step in plain words instead of the raw error.
- When there is a choice, put the recommendation first and ask one thing at a time. Do not ask about anything the default handles.
- When naru opens, tell the user to check their connected AIs and start (by default it opens with no username or password; a password lock can be turned on later in **Settings › Security**). When the first-run steps are done, ask once about "Other devices (Tailscale)" below.

## What only the user can do (never do these for them)
- Clicking **Yes** on the Windows administrator prompt ("Do you want to allow this app to make changes to your device?")
- Signing in through the browser: Claude Code, Codex, Gemini, GitHub, Tailscale
- (Optional) setting a lock **password** in Settings › Security. Never ask for a password in chat and never choose one for them.
- Allowing a prompt from their antivirus program

## Never do
- Opening naru to a network: `HOST=0.0.0.0`, router or firewall port forwarding, `tailscale funnel`
- Running a downloaded script straight away (`irm … | iex`, `curl … | sh`). Windows antivirus blocks this pattern and can then block PowerShell altogether. Install with winget, Homebrew or an installer file.
- Changing system-wide settings (execution policy, turning antivirus off). Where needed, add `-ExecutionPolicy Bypass` to that one command only.
- Printing secrets (tokens, passwords, the contents of `.env`)

## From source: Windows

Claude Code on Windows sometimes runs commands in Git Bash, so the commands below write paths with `/` (PowerShell accepts both `/` and `\`).

1. **Check**
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File scripts/install-windows.ps1 -CheckOnly
   ```
   It reports git, Node 22, the AI CLIs, winget, Tailscale, the Claude login and whether port 3001 is in use.
2. **Install what is missing**
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File scripts/install-windows.ps1 -InstallMissing
   ```
   - It installs git, Node 22 and (when no AI CLI is found) Claude Code with winget, brings an installed Claude Code and `agy` up to date, then goes on to install naru. When the administrator prompt appears, ask the user to click **Yes**.
   - **If Node is installed in a version other than 22,** ask the user before switching (another program may need it). With nvm-windows: `nvm install 22`, then `nvm use 22`.
   - **If winget is missing,** ask the user to install "App Installer" from the Microsoft Store, or to download each installer (Git: git-scm.com, Node 22: the v22 MSI from nodejs.org, Claude Code: code.claude.com).
   - If a program installed a moment ago is not found, the script reloads PATH itself. If that is not enough, run it again in a new PowerShell window.
   - Pass `-Language en` or `-Language ko` when the user wants a specific language; otherwise the script follows the Windows language.
3. **Claude login:** if the check says `claude login: NO`, ask the user to run `claude` in a new PowerShell window and sign in. If you are Claude Code running on that computer, it is already signed in and the NO can be ignored (over SSH or another remote shell the login is not visible, so it reads NO).
4. **Install** (when nothing was missing; skip it if `-InstallMissing` already ran)
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File scripts/install-windows.ps1
   ```
   `npm ci` (a few minutes) → build the screen → the scheduled task `naru` (starts at logon, restarts if it stops) → language and the location of `claude` written to `.env` → **Aside** (below) → the **desktop app installer** → health check → naru opens.
   - **Dictation** is not installed by the script. On first run naru shows a "Speak instead of typing" step where the user can install it (Windows: whisper.cpp, about 600 MB; Apple Silicon Mac: Cohere Transcribe 2, about 3.4 GB). If they skip it, it can be installed any time in Settings › Voice. On Windows, `-WithVoice` installs it now.
   - **Aside** (optional) is a separate browser-agent app that lets an AI work in the user's own signed-in browser. If it is already installed, the script connects it; if not, it prints the download address and moves on, and never opens a browser window for it. Do not ask about it. Only when the user wants it: they install it and sign in, then run `aside login` and `aside skills install`. naru does web work with its built-in side browser without Aside.
   - **Desktop app:** when its installer opens, tell the user to click "Next, then Install", and if Windows warns about an unknown publisher, "More info, then Run anyway" (the app is built on this computer and is not code-signed). If the build fails, naru still works in the browser.
5. **First run:** the naru app (or http://localhost:3001 in the browser) opens on **Check your AI** with no username or password. Tell the user the next step, the name for the work history (git), can be skipped. A short tour follows, and naru's own install folder opens right away as the first project. A password lock can be turned on later in **Settings › Security**.
6. **Confirm:** `node scripts/naru-doctor.mjs` — done when there is no `✗`. A `⚠` marks something that is good to have (backup, sleep turned off, Tailscale).

### Common Windows snags
| Symptom | What to do |
|---|---|
| `npm ci` fails with a `node-gyp`, MSBuild or Visual Studio error | The prebuilt native modules could not be fetched. `winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"`, and `winget install --id Python.Python.3.12 -e` if it asks for Python, then run the install again |
| `winget` is missing | Ask the user to install "App Installer" from the Microsoft Store, or to download the installers (Git: git-scm.com, Node 22 MSI: nodejs.org, Claude Code: code.claude.com) |
| The script is blocked (execution policy) | Check that `-ExecutionPolicy Bypass` is on the command. Do not change the system policy |
| Antivirus blocks `node`, PowerShell or the scheduled task | Ask the user to allow it in the antivirus alert and to add the naru folder as an exception |
| Port 3001 is used by another program | Tell the user which program it is and ask whether to stop it |
| The server does not come up | Read the last lines of `%LOCALAPPDATA%\naru\logs\server.log` |
| The screen opens but Claude does not answer | Check that `CLAUDE_CLI_PATH` in `apps\web\.env` is the real `claude.exe` and that `claude auth status` says signed in |

## From source: Mac

1. **Check:** `scripts/install-mac.sh --check-only`
2. If the clone is under `~/Documents`, `~/Desktop` or `~/Downloads`, macOS privacy prompts can stall the server. Ask the user, then move it to `~/naru`.
3. **Install what is missing:** `scripts/install-mac.sh --install-missing` (Node 22 with Homebrew, and Claude Code with its official installer when no AI CLI is found, which needs neither Homebrew nor a password; then naru). If Node 22 and Homebrew are both missing, ask the user to paste the install command from https://brew.sh into their terminal **themselves** (it asks for the administrator password). If git is missing: `xcode-select --install`. Pass `--language en` or `--language ko` when the user wants a specific language; otherwise the script follows the macOS language.
4. **Install** (when nothing was missing): `scripts/install-mac.sh` → the LaunchAgent `com.claude.naru` (starts at login, restarts if it stops) → Aside (as on Windows) → the desktop app into `~/Applications` → naru opens. A desktop app that is already installed is not replaced.
5. First run and confirming are the same as on Windows.
6. If the server does not come up, read `~/Library/Logs/naru/err.log`. If it was up and then stops answering, a hidden permission prompt is waiting: ask the user to look in **System Settings › Privacy & Security**.

## Other devices (Tailscale) — ask once at the end
When the first-run steps are done, ask: "Right now naru only works on this computer. To use it from your phone or other computers, your own devices have to be linked with a free app called Tailscale. Shall we set that up now?" (Recommend it when they have other devices.)
- If **no**: tell them they can do it any time from **[Add a computer]** in the computer button at the top left (or **Settings › Computers**), by asking naru or by doing it themselves, and finish.
- If **yes**:
  1. Install Tailscale if it is missing: Windows `winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements`, Mac `brew install --cask tailscale-app` (without Homebrew: Tailscale from the Mac App Store).
  2. Ask the user to open the Tailscale app and sign in, with the same account on the phone and every other computer.
  3. Once signed in, open this computer to their devices. Either ask the user to say "Open this computer for my other devices" in a naru chat (naru's AI does it with its connection tool), or, if they prefer buttons, to press **[Open this computer to my devices]** under the computer button › **[Add a computer]** › **Do it yourself** (or in **Settings › Computers**). naru sets up Tailscale serving, writes its settings and restarts itself. The first time, Tailscale may open a page asking to allow HTTPS — ask the user to allow it. If something blocks it, naru says why in the user's language.
  4. When it is done, the screen shows this computer's address. Other devices open that address after signing in to Tailscale.
  5. To link another computer: install naru there with the same one-line prompt (it ends with the same question), then on the computer that stays on (the hub) open the computer button › **[Add a computer]**. **Ask naru** finds and adds it; with **Do it yourself**, press **[Find naru on my tailnet]**, then **[Add]**. It shows in the computer button and the project list right away.
  6. Screen sharing (optional, once per computer): to open a computer's **whole screen** from other devices, the user presses **[Turn on]** for that computer on the first-run "Screen" step or in **Settings › Computers › Computer screen sharing**. naru carries a small screen sharing program (TailRemote), checks that it is genuine and installs it — do not download or install it by hand. On a Mac a person flips two switches on the settings pages that **[Open the permission page]** opens on that Mac; on Windows a person presses **[Yes]** on the permission prompt. After that, the **[Remote]** button at the top of naru opens that computer's screen. Any device on the same Tailscale network opens that screen with no password, so do not turn it on for a computer whose screen others must not see. Mention it once and move on if the user is not interested.
- Do not run `tailscale serve` yourself; the button does it. Only if the button keeps failing, follow "By hand: Tailscale and the hub from a terminal" in the README. Never use `tailscale funnel`.

## Later (when the user asks)
- The desktop app and the optional add-ons (voice, deck, mailbox): see each section of the README. Do not ask about a Stream Deck or Mirabox during setup unless the user brings it up; someone who has one can connect it any time in **Settings › Computers › Deck**, by saying `"Set up my deck"` in naru, or with `scripts/install-deck-mac.sh` / `scripts/install-deck-windows.ps1`.
- Update: **Settings › Update** in naru (or the **naru update** banner in the sidebar). A release install downloads the new version, waits until no chat is running, switches and goes back by itself if the new version does not start. By hand: `node scripts/naru-release.mjs update` with the Node inside the install (from source: `node scripts/naru-update.mjs --ref origin/main --fetch`, which refuses to restart while naru runs unless `--now` is added).
- Turn the service off: a release install `node scripts/naru-release.mjs service uninstall` (with the Node inside the install); from source Windows `scripts\naru-server-windows.ps1 uninstall`, Mac `scripts/naru-server-launchd.sh uninstall`
