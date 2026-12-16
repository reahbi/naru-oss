# naru architecture overview

A ten-minute map for a new contributor: what the pieces are, how one chat turn travels
through them, how the hub reaches other computers, and where to change things. It names
folders, files and functions, and leaves the detail to the code and its comments.

All paths are relative to `apps/web` unless they start with `scripts/` or `apps/`.

## The pieces

| Piece | Where | What it is |
|---|---|---|
| Server | `server/` | One Node process per computer: Express routes under `/api`, WebSockets, and the runtimes that drive the AI CLIs. Started from `server/index.ts`, which wires every module together. |
| Web UI | `src/` | A React + Vite single-page app. The server serves its build from `dist/`. |
| Desktop app | `electron/naru/` | A thin Electron shell around the web UI: the real side-browser pane, global shortcuts, desktop notifications, the deck bridge. It has no server of its own; it opens a naru server. |
| Shared | `shared/` | Code both the server and the web UI import: locales, theme slots, the font catalogue. |
| Deck plugin | `apps/deck` | A Stream Deck / Mirabox plugin that talks to the desktop app. |
| Mailbox Worker | `apps/post` | An optional Cloudflare Worker the server polls for outside news. |
| Scripts | `scripts/` | Installers, service setup, the health check, backup, the updater, the local voice server. |

The server keeps its own state in one SQLite database (`~/.cloudcli/auth.db`,
`server/modules/database`). Conversations are **not** stored there: each AI CLI keeps its
own history on disk, and naru indexes and reads it.

## Server modules (`server/modules`)

Each module is a folder with an `index.ts` that says what it exports and who uses it.
`server/shared` holds the types and helpers every module may import
(`types.ts`, `interfaces.ts`, `utils.ts`).

**Running the AIs**
- `providers` — the AI CLIs behind one contract: runtime, models, auth, MCP, skills, sessions, session sync. See its [README](../server/modules/providers/README.md).
- `naru-turn` — the turn skeleton that wraps every run so naru's features are written once (`naru-turn.service.ts`, `features/`).
- `naru-kit` — naru's own tools and instructions for the AIs, built in one place (`naru-kit.tools.ts`), and the bridge that serves the tools to Codex and Gemini (`naru-kit.bridge.ts`).
- `websocket` — the socket server and the chat gateway (`services/chat-websocket.service.ts`), the terminal socket, the plugin socket proxy. See its [README](../server/modules/websocket/README.md).
- `agent` — `/api/agent`: start a run over HTTP with an API key instead of the chat socket.
- `commands` — slash commands and each AI's own `/` commands.
- `provider-accounts` — several Claude and Gemini accounts: the encrypted vault and rotation at a limit.
- `plan-usage` — the 5-hour and weekly usage numbers.
- `rate-limit-resume` — resuming a turn after a usage limit, and recovering turns a restart interrupted.

**Projects, files and git**
- `projects` — the project list and cloning.
- `file-tree` — browsing, reading and writing project files.
- `git`, `github` — git status, branches and diffs; GitHub sign-in and tokens.
- `worktrees` — git worktrees as projects, and merging them back.
- `assets`, `send-file` — chat attachments, and files an AI sends to the user.

**Conversations and work**
- `scheduled-messages` — schedules and messages queued for later, sent by a timer that survives restarts.
- `flow` — the work log behind the Flow view, turn summaries and the morning briefing.
- `board` — the per-session state (running, waiting, done) the sidebar and the deck show.
- `peer-notes`, `cross-subagent` — notes between conversations, and handing work to another AI in its own worktree.
- `memory` — project memory shared by Claude, Codex and Gemini.
- `mailbox` — outside news fetched from the mailbox Worker.
- `naru-idle-archive` — idle conversations leave the active lists on their own.

**Several computers**
- `hub` — the list of other computers and everything relayed to them (below).
- `device-connect` — "Add a computer": setting up `tailscale serve` and the `.env` lines.
- `tailscale-auth` — signing in with a Tailscale identity.
- `access-guard` — the Host / Origin allow-list in front of every request.
- `computer` — what this computer is (name, platform) for the others.
- `devices` — the list of signed-in devices and removing one.
- `naru-update` — which commit each computer runs, and updating them from the hub.
- `shared-settings`, `user` — settings and preferences, synced from the hub.

**Screen, voice and hardware**
- `side-view` — the browser beside the chat, the Android phone screen, whole-computer screen sharing (`screen-host/`).
- `browser-use`, `browser-live` — the browser tools the AIs get, the live tab view and login handoff.
- `voice`, `voice-reply` — speech to text and text to speech through an OpenAI-compatible endpoint; spoken answers.
- `theme` — theme packs, the theme board and generated pictures.
- `deck` — the deck's rows and settings on the server side.

**Plumbing**
- `auth` — the local sign-in, the optional password lock, tokens.
- `database` — the connection, schema, migrations and one repository per table group.
- `settings`, `system`, `cli` — application settings, system routes, the `naru` command.
- `notifications`, `notification-snooze`, `naru-notify` — web push and desktop notifications.
- `plugins` — user-installed UI plugins (kept in `~/.claude-code-ui/plugins`).

**Optional modules that are stubs in this repository**
- `secretary`, `drive-log` and `database/repositories/secretary.db.ts` belong to a voice
  secretary and a phone app that are not published. Here they are small stubs with the
  same exports, so the server starts and the routes answer "not available". The UI hides
  its secretary items when the server reports `secretaryEnabled: false`.

## Client modules (`src/modules`)

`src/shared` holds what several modules use (`api.ts`, `types.ts`, `ui/`, `context/`).

- **Chat:** `chat` (composer, transcript, tool views, the session store), `command-palette`, `schedules`, `voice-reply`, `memory`.
- **Workspace:** `project-workspace` (the main layout and its state), `sidebar`, `flow`, `mailbox`, `kanban` (the board store behind the sidebar marks).
- **Tools beside the chat:** `side-view`, `browser-live`, `file-tree`, `code-editor`, `git-panel`, `shell`, `standalone-shell`.
- **Setup and settings:** `auth`, `onboarding`, `welcome-tour`, `settings`, `quick-settings-panel`, `provider-auth`, `mcp`, `skills`, `plugins`, `dictation-setup`, `theme-board`, `project-creation-wizard`.
- **Across the app:** `i18n` (locales `en` and `ko`), `hub` (the computer chip), `client-update` (reload when the server has a newer build).

## How one chat turn flows

1. **The client sends.** The composer (`src/modules/chat/composer`) sends `chat.send` over
   the one chat socket (`src/shared/context/WebSocketContext.tsx`, path `/ws`). The
   message names an **app session id**; the client never sees an AI's own session id.
2. **The gateway dispatches.** `chat-websocket.service.ts` reads the frame's `type`
   (`chat.send`, `chat.edit-send`, `chat.steer`, `chat.abort`, `chat.stop-task`,
   `chat.subscribe`, `chat.permission-response`), looks the session up in the database to
   learn its provider and project folder, and registers the run
   (`chat-run-registry.service.ts`).
3. **The run is wrapped.** `providerRuntimeService.run`
   (`providers/services/provider-runtime.service.ts`) resolves the provider from
   `provider.registry.ts` and hands the run to the turn skeleton (`naruTurns.run`), which
   prepares naru's tools and instructions and then calls the provider's `runtime.run(...)`.
4. **The runtime drives the CLI.** Each runtime speaks its AI's own protocol:
   Claude through the Claude Agent SDK (`claude-runtime.provider.js`), Codex through
   `codex app-server` (`codex-app-server.client.ts`), Gemini through `agy acp`
   (`gemini-acp.run.ts`), OpenCode through `opencode run --format json`
   (`opencode-runtime.provider.js`).
5. **Events are normalized.** The provider's `sessions.normalizeMessage` turns each raw
   event into a `NormalizedMessage` (`server/shared/types.ts`): one shape with a `kind`
   (text, tool use, tool result, permission request, `complete`, …) for every AI.
6. **The writer sends them back.** `chat-session-writer.service.ts` stamps each message
   with the app session id and a sequence number and sends it to every socket subscribed
   to that session. Every run ends with exactly one `complete`.
7. **The client stores them.** `useChatRealtimeHandlers` routes each frame into the
   session store (`src/modules/chat/hooks/useSessionStore.ts`), which keeps the messages
   loaded from history and the live ones per session and merges them for the transcript.
8. **History comes from disk.** When a session is opened, the client asks
   `/api/providers` for a page of messages; the provider's `sessions.fetchHistory` reads
   the AI's own files. A file watcher (`sessions-watcher.service.ts`) hands new or changed
   transcripts to the provider's synchronizer, which indexes them into the database; the
   change is announced as `session_upserted`, which is how the sidebar learns about a
   conversation started in a terminal.

A socket that reconnects sends `chat.subscribe` with the last sequence number it saw and
gets the missed events replayed. An approval card is a `permission_request` message; the
answer travels back as `chat.permission-response`.

## How the hub reaches other computers

Every computer runs the same server. One of them is made the **hub** by adding the others
to it (`hub/hub.registry.ts`, kept in the database). Each entry is the other computer's
own `https://<name>.ts.net` address, served by its `tailscale serve`.

- **Signing in.** The hub signs in to each computer with its Tailscale identity
  (`tailscale-auth` on that computer checks it) and keeps a token per computer
  (`hub.tokens.ts`).
- **Lists.** Requests for lists (projects, sessions, status) are answered by asking every
  computer and merging the results (`hub.aggregate.ts`). A computer that did not answer a
  moment ago is skipped for a while (`hub.health.ts`).
- **Routing.** For any other request, `hub.routing.ts` decides from the session id or
  project folder it names which computer owns it (`hub.index.ts`) and, if it is not this
  one, forwards it as the hub (`hub.relay.ts`). A request can also name the computer
  itself with the prefix `/c/<computerId>/…`.
- **Chat.** The browser still has one chat socket. For each browser socket the hub keeps
  a socket of its own to every other computer and passes frames about remote sessions
  through (`hub.chat.ts`). The terminal, plugin and live-browser sockets are relayed the
  same way under `/c/<computerId>/`.
- **Notifications and updates.** The hub listens to the other computers' notifications
  and sends them on (`hub.notify.ts`), and `naru-update` updates them from the hub.

The web UI does not know which computer a session lives on: it talks to one origin, and
the hub does the rest.

## Where the AIs' instructions and tools come from

naru adds tools (schedule a message, send a file, open the side browser, …) and
instructions to every Claude, Codex and Gemini turn. They have one source.

- Each feature module exports its tools and its instruction text next to its code, for
  example `scheduled-messages/scheduled-messages.tool.ts`, `send-file/send-file.tool.ts`,
  `side-view/side-view.skill.ts`.
- `buildNaruKit` (`naru-kit/naru-kit.tools.ts`) collects them for one run, depending on
  the provider, the user's language and what is switched on.
- **Claude** gets the tools as an in-process MCP server and the instructions appended to
  the Claude Code system prompt, both set up in `claude-runtime.provider.js`.
- **Codex and Gemini** get them through the turn skeleton (`naru-turn.service.ts`): the
  instructions travel with the run, and the tools are served by a small MCP bridge that
  calls back to `/api/naru-mcp` with a per-run token (`naru-kit.bridge.ts`).
- **Skills** that naru ships are plain `SKILL.md` files inside the modules that own them
  (`*/plugin/skills/`), for example `side-view/plugin/skills/test-server`.
- **OpenCode** is not part of the turn skeleton and gets none of this.

Per-turn features that are not tools — resume after a limit, the spoken answer, the
side-view tracker, memory — are the pieces under `naru-turn/features/` and
`memory/memory.feature.ts`. Each piece names the providers it handles.

## How a provider is added

A provider is one folder under `server/modules/providers/list/<id>/` with a wrapper class
that exposes seven facets (`runtime`, `models`, `auth`, `mcp`, `skills`, `sessions`,
`sessionSynchronizer`), registered in `provider.registry.ts`. The id is also part of the
`LLMProvider` type on both sides (`server/shared/types.ts`, `src/shared/types.ts`) and of
`PROVIDER_CAPABILITIES` (`providers/services/provider-capabilities.service.ts`), from
which the UI draws its composer without branching on the provider.

The step-by-step list, the file templates and the per-provider tables are in the
[providers README](../server/modules/providers/README.md). To give a new provider naru's
tools and per-turn features as well, add its id to the provider lists in
`naru-turn.service.ts` and pass the kit to its CLI the way the Codex and Gemini runtimes do.

## Conventions

- A module imports another module only through its `index.ts`. The lint rules in
  `.oxlintrc.json` describe the allowed directions.
- Server tests are `*.test.ts` files, mostly in `<module>/tests/`, and run with
  `node:test` (`npm run test`); UI tests are `*.test.ts(x)` files under `src/` and run
  with vitest (`npm run test:client`).
- User-facing text goes through the translation files, in English and Korean together.
- Comments cite `docs/specs/…` and codes such as `(M14)`: the maintainer's private design
  notes and milestones, not in this repository.

More detail for contributors: [CONTRIBUTING.md](../../../CONTRIBUTING.md).
