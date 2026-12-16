# AGENTS.md — naru

naru is an open-source workspace for running **Claude Code**, **OpenAI Codex**, **Gemini** and **OpenCode** across your computers (macOS and Windows) from one screen. See [README.md](README.md) for what it does, [CONTRIBUTING.md](CONTRIBUTING.md) for how to build and test, and [apps/web/docs/ARCHITECTURE.md](apps/web/docs/ARCHITECTURE.md) for how the code is laid out. (`CLAUDE.md` imports this file via `@AGENTS.md`.)

**If the user asks you to install naru on this computer, follow [INSTALL.md](INSTALL.md) (or [INSTALL.ko.md](INSTALL.ko.md) for Korean).**

## Rules
- **`apps/web` is a modified fork of CloudCLI UI (AGPL-3.0-or-later).** Build new screens from the existing UI primitives (`src/shared/ui`), layout, theme tokens and `lucide-react` icons, and keep naru's brand styling and plain-language copy. Never delete `LICENSE`, `apps/web/LICENSE` or `apps/web/NOTICE`.
- **Keep code cross-platform (macOS and Windows).** Use `node:path` for paths and guard OS-specific shell commands by platform. Do not break the Linux branches that exist, but Linux is not a tested target.
- **Localhost and private Tailscale only.** Never bind the server or the Vite dev server to `0.0.0.0` and never use `tailscale funnel`. On the computer itself naru opens without a password by default; the optional password lock is in **Settings › Security**.
- **Instructions for the AIs belong in the naru kit** (`apps/web/server/modules/naru-kit`, appended to the system prompt), not in `CLAUDE.md`, which also applies to plain terminal sessions.
- **i18n (English and Korean):** keep every user-facing string in the translation files (`apps/web/src/modules/i18n/locales/{en,ko}`, `apps/web/server/shared/i18n/`, `apps/web/electron/naru/strings.js`, `apps/deck/plugin/com.naru.deck.sdPlugin/bin/strings.js`). `en` is the default locale; change `en` and `ko` together. Tests check key parity and hard-coded Korean in the UI.
- **UI changes:** take desktop-width screenshots before and after, and keep them under `artifacts/` (git-ignored).
- **Secrets:** never commit or print `.env` files, tokens, passwords or database files.

## Commands
```bash
# Node 22 is required (other major versions fail the client tests)
cd apps/web && npm ci && npm run build:client
cd apps/web && npm run typecheck       # client and server TypeScript
cd apps/web && npm run test:client     # UI tests (vitest)
cd apps/web && npm run test            # server tests (node:test)
cd apps/deck && npm ci && npm test     # deck plugin tests
cd apps/post && npm ci && npm test     # mailbox Worker tests
node scripts/naru-doctor.mjs           # health check of the naru installed on this computer
```
