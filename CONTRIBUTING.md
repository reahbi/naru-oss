# Contributing to naru

Thank you for looking at the code. This page says how to run, check and send a change.

## How this repository is maintained

This repository is exported from the maintainer's working repository: each update here is a copy of that tree with the maintainer's personal files left out. That has two consequences.

- **A pull request is not merged here directly.** An accepted pull request is applied in the working repository and appears here with the next export. The public history is a series of `export:` commits, so your commit itself does not appear in it; the pull request stays as the public record of your contribution.
- **Source comments cite things you cannot open.** Comments mention design notes such as `docs/specs/…` or `docs/PLAN.md` and milestone codes such as `(M14)` or `T5`. These refer to the maintainer's private design notes and internal milestones, which are not in this repository. Treat them as labels; the comment around them should still explain the code. In new code, write the reason instead of a code.

Small, focused pull requests are the easiest to carry over. For a larger change, open an issue first and describe what you want to do.

## Setup

You need **git** and **Node 22** (`apps/web/.nvmrc`; other major versions fail the client tests).

```bash
git clone https://github.com/reahbi/naru-oss.git
cd naru-oss/apps/web
npm ci
```

`npm ci` builds two native modules (the terminal and SQLite). On Windows that can need Python and the Visual Studio Build Tools.

## Run

```bash
cd apps/web
npm run dev            # the server (port 3001) and the Vite dev server (port 5173)
```

Open http://localhost:5173. At least one AI CLI (Claude Code, Codex, Gemini `agy` or OpenCode) has to be installed and signed in for a chat to answer.

If naru is already installed on the same computer, the dev server would compete for port 3001 and use the same database. Give it its own ports and database (bash syntax; in PowerShell set the three `$env:` variables first):

```bash
SERVER_PORT=3101 VITE_PORT=5273 DATABASE_PATH="$HOME/naru-dev/auth.db" npm run dev
```

## Build

```bash
cd apps/web
npm run build:client   # the web UI into dist/
npm run build          # the web UI and the compiled server (dist-server/)
```

The background service runs the server from source with `tsx` and serves `dist/`, so `build:client` is the build an installed naru needs.

## Check your change

```bash
cd apps/web
npm run typecheck      # client and server TypeScript
npm run lint           # oxlint
npm run test:client    # UI tests (vitest)
npm run test           # server tests (node:test)
```

- One server test file: `npx tsx --tsconfig server/tsconfig.json --test server/modules/<module>/tests/<file>.test.ts`
- One UI test file: `npx vitest run src/modules/<module>/<file>.test.tsx`
- `npm run lint` currently reports errors. Most come from the module-boundary rules in `.oxlintrc.json`, which do not yet know every module naru added. Your change does not have to fix them, but it should not add new ones.

The other two packages have their own tests:

```bash
cd apps/deck && npm ci && npm test     # Stream Deck / Mirabox plugin
cd apps/post && npm ci && npm test     # mailbox Worker (starts wrangler dev locally)
```

## Rules for a change

- **Mac and Windows.** New code has to run on both: use `node:path` for paths and guard OS-specific commands by platform.
- **English and Korean together.** Every user-facing string lives in a translation file (`apps/web/src/modules/i18n/locales/{en,ko}`, `apps/web/server/shared/i18n/`, `apps/web/electron/naru/strings.js`, `apps/deck/plugin/com.naru.deck.sdPlugin/bin/strings.js`). Add or change the `en` and `ko` entries in the same commit; tests fail when the keys differ or when Korean text is hard-coded in the UI.
- **Loopback and Tailscale only.** Nothing may bind to `0.0.0.0` or depend on an open port. See [SECURITY.md](SECURITY.md).
- **Keep the licence files.** `apps/web` is a modified fork of CloudCLI UI; do not remove `LICENSE`, `apps/web/LICENSE` or `apps/web/NOTICE`, and add a notice when you bring in third-party code.
- **UI changes** need a before and an after screenshot at desktop width in the pull request.
- **No secrets** in commits, logs or screenshots: `.env`, tokens, passwords, database files.

Where things are: [apps/web/docs/ARCHITECTURE.md](apps/web/docs/ARCHITECTURE.md). The conventions for server and client modules are written down in `apps/web/.agents/skills/backend-module-standards` and `frontend-module-standards`.

## Reporting

- A bug or an idea: open an issue with the template.
- A security problem: do not open an issue. Follow [SECURITY.md](SECURITY.md).

## Licence

naru is licensed under [AGPL-3.0-or-later](LICENSE). By sending a contribution you agree that it is licensed under the same terms.

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
