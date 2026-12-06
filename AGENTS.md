# AGENTS.md — naru

naru is an open-source multi-AI workspace for running **Claude Code**, **OpenAI Codex**, and **Gemini** across your computers (Mac, Windows, and Linux) from one screen. See [README.md](README.md) for architecture and usage. (`CLAUDE.md` imports this file via `@AGENTS.md`.)

**If the user asks you to install naru on this computer, follow [INSTALL.md](INSTALL.md) (or [INSTALL.ko.md](INSTALL.ko.md) for Korean).**

## Rules
- **`apps/web` is a modified fork of CloudCLI UI (AGPL-3.0-or-later).** Keep the existing UI primitives (`src/shared/ui`), layout, theme tokens, and `lucide-react` icons while preserving naru's brand styling and plain-language copy. Never delete `LICENSE`, `apps/web/LICENSE`, or `apps/web/NOTICE`.
- **Keep code cross-platform (Mac, Windows, and Linux).** Use `node:path` for paths and guard OS-specific shell commands by platform.
- **Localhost and private Tailscale only.** Never bind the server or Vite dev server to `0.0.0.0`, never use `tailscale funnel`, and never enable `VITE_IS_PLATFORM` (it disables auth boundaries). Local launch is passwordless by default; optional password lock lives in **Settings › Security**.
- **App-level AI instructions belong in `systemPrompt.append` (naru kit)**, not in `CLAUDE.md`.
- **i18n (English & Korean):** Keep all user-facing strings in translation files (`apps/web/src/modules/i18n/locales/{en,ko}`, `apps/web/server/shared/i18n/`, `electron/naru/strings.js`, `apps/deck/.../strings.js`). Use `en` as the default locale and update both `en` and `ko` together (verified by automated parity and hardcoded-Hangul tests).
- **UI verification:** Capture desktop-width before/after screenshots when changing UI (keep screenshots under `artifacts/`, which is git-ignored).
- **Secrets:** Never commit or print `.env` files, tokens, passwords, or database files.

## Commands
```bash
# Use Node 22 (other major versions fail client tests)
cd apps/web && npm ci && npm run build:client
cd apps/web && npm run test:client     # UI tests (vitest)
cd apps/web && npm run test            # Server tests (node:test)
cd apps/deck && npm test               # Deck plugin tests
cd apps/post && npm test               # Mailbox Worker tests
node scripts/naru-doctor.mjs           # Local health check
```
