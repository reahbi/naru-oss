# Changelog

Notable changes to naru are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

naru is installed and updated from git (**Settings › Update**), not from tagged
releases, so the version number moves rarely. Changes that are published but not
yet under a version number are listed under "Unreleased".

## [Unreleased]

## [0.2.4] - 2027-01-02

### Added
- **First-run `naru` project:** fresh open-source installs automatically register and open naru's own install folder as the first project, with starter prompts to explore or tweak naru right away.
- **Selective per-AI project & history import:** onboarding and the **Existing folder** project wizard let you filter by AI (Claude Code, Codex, Gemini, Cursor, OpenCode) and choose which existing project folders to add together with the selected AIs' conversations.
- **Codex parity & capabilities:** upgraded bundled Codex to `0.180.0`, added per-chat response speed selection, native Auto permission mode (with approval reason banner for Codex and Gemini), Codex file attachment card recovery, native image generation, ephemeral side-fork, Aside hold gate, and held background terminals.
- **Antigravity (`agy`) 1.6.x support:** native fork, eager MCP, and fallbacks.
- **Lazy file tree:** paginated directory loading, server-side search, and nested `.gitignore` support.
- **Remote screen improvements:** Windows TailRemote on-demand SYSTEM service, Win/Mac keyboard mode switch, and updated bundled **TailRemote 2.6.2** (TailVision quality engine, macOS Caps Lock IME switching, Windows NVIDIA/AMD fixes).

### Fixed
- Automatically refresh Codex models and close the CLI login modal right after sign-in.

### Changed
- The README and the install guides (English and Korean) were checked against the
  code: the manual install steps work as written, and the supported platforms
  and AI CLIs are stated as they are.
- `apps/web/.env.example` lists only settings the code reads.
- The architecture notes inherited from the upstream project are replaced by one
  overview of naru, `apps/web/docs/ARCHITECTURE.md`.

### Added
- `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, this changelog, and issue and pull
  request templates.
- `apps/deck/README.md` and `apps/post/README.md`.

### Removed
- The Cursor provider. The supported AI CLIs are Claude Code, OpenAI Codex,
  Gemini and OpenCode.
- A warning in the docs and the health check about a setting inherited from the
  upstream project that no code reads any more.

## [0.1.0]

The first public version: a modified fork of
[CloudCLI UI](https://github.com/siteboon/claudecodeui).

### Added
- One workspace for several AI CLIs on the same computer, with each AI's own
  `/` commands, approval cards, steering during a turn and handing a
  conversation to another AI.
- Several computers behind one hub over Tailscale: one project list, with chats,
  the shell, files and notifications relayed to the computer they belong to.
- Worktree chats with merge from the UI, sub-agents in their own worktrees, and
  quick side questions.
- The Flow view and schedules that survive a restart.
- Several Claude and Gemini accounts with usage display, switching at a limit
  and automatic resume.
- The side view: a browser next to the chat, an Android phone screen, and
  whole-computer screen sharing through the bundled TailRemote.
- Local dictation and read-aloud, themes, a Stream Deck / Mirabox plugin, and
  an optional Cloudflare Worker mailbox.
- A desktop app for macOS and Windows, installers for both, a health check, a
  backup script and an in-app updater.
