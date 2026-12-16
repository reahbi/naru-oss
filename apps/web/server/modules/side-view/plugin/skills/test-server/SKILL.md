---
name: test-server
description: Start this project's test (dev) server and show it in naru's side browser, asking which one with a choice card when the project has several. Use when the user asks to run or start the server or site, e.g. "start the server", "run the dev server and show it", "open localhost", "start the site and show me", "open the admin screen", "서버 켜 줘", "테스트 서버 켜고 옆 화면에 열어 줘", "localhost 띄워 줘", "사이트 켜서 보여 줘", "관리자 화면 켜 줘", or a message from the side view's [Start server & open here] ([서버 켜고 여기 띄우기]) button. Not for deploying.
---

# Start the test server and show it in the side view

The user is usually not a developer: they want to see their site. You choose commands, ports and order. Ask only **which screen** they want to see, never about commands, ports, frameworks or folders.

## 1. Find what can be started (read only, quick)

- `.claude/launch.json` → its `configurations` are the project's own list; use them as they are.
- `package.json` scripts `dev`, `start`, `serve`, `preview`, `storybook`, in the root and in each workspace package (`workspaces`, `pnpm-workspace.yaml`, `apps/*`, `packages/*`, `frontend/`, `backend/`, `web/`, `admin/`, …).
- Other stacks: `manage.py runserver`, Rails `bin/dev`, `docker-compose.yml` services with ports, `Procfile`, Makefile `dev`/`run`, a uvicorn/Flask/FastAPI entry, `hugo server`, a plain `index.html` (serve it with a static server).
- The README's "how to run" part.
- Group by what the user would **see**. A *site* is a page they open (shop, admin, landing page, Storybook). A *helper* is something a site needs (API server, database, worker): it is not a choice of its own — start it together with the site that needs it.
- See what already runs: listening ports (Mac/Linux `lsof -nP -iTCP -sTCP:LISTEN`, Windows `Get-NetTCPConnection -State Listen` with the owning process) whose process is in this project's folder. A site that already answers is reused, never started twice.

## 2. Pick, or ask once

- **One site** (with its helpers): start it. Do not ask.
- **The user already named one**: "open the admin screen" / "관리자 화면 켜 줘", or an address that did not answer (`localhost:5173` → the site on that port): start that one. Do not ask.
- **Two or more sites** the user could mean: before starting anything, ask once with a choice card — `AskUserQuestion` (Claude), `ask_question` (Gemini), `request_user_input` (Codex):
  - Question, in the user's language: "Which screen should I start?" (header "Screen") — in Korean "어떤 화면을 켤까요?" (header "켤 화면").
  - Each option's label says what they will see, in plain words in the user's language (e.g. "Customer storefront", "Admin dashboard", "Component gallery" / "손님이 보는 쇼핑몰", "관리자 화면"). Its description is one line on what they can do there, plus "· already running" (in Korean "· 이미 켜져 있음") when it runs. No commands, ports or package names; a folder name only when nothing else tells two options apart.
  - First the most likely one, with " (Recommended)" (in Korean " (추천)") at the end of its label: the main site visitors use, or the one this conversation has been working on.
  - Up to 4 options. Add "Start all" (in Korean "전부 켜기") only for 2–3 sites that make sense side by side. Test runners, docs builders and watchers are not options.
- No choice card in this harness, or the card fails: ask the same in one short message with numbered choices, then stop and wait for the answer.
- Nothing to start (a library, a command-line tool, no server): say so in one plain sentence.

## 3. Start it so it keeps running

- Missing dependencies (no `node_modules`, no virtualenv): install them first with the project's own tool (the lock file tells: npm · pnpm · yarn · bun, uv · pip). Tell the user in one line that you are getting things ready.
- Start it detached, so it lives on after your reply: Claude Code's background Bash (`run_in_background`); otherwise `nohup … &` on Mac/Linux, `Start-Process -WindowStyle Hidden` on Windows. Send its output to a log file in the system temp folder.
- localhost only. Never add `--host 0.0.0.0` or anything that opens it to the network.
- Port taken by something else: use the next free port the tool accepts.
- Wait until the address answers (about 60 seconds at most). If it does not, read the end of the log, fix what you can (a missing env file from its `.example`, a missing install), or tell the user plainly what is wrong.

## 4. Show it

- Open the address in the side browser with the `mcp__naru__browser_*` tools (`browser_list_sessions` or `browser_create_session`, then `browser_navigate`). If a tab already shows the address that did not answer, reload or navigate that tab instead of opening another.
- Several sites started ("Start all"): give each site its own tab in the side browser — the first in the current tab, each other with `browser_tabs` (`action: "new"`, `url`) — then `browser_tabs` `select` the main one so it is in front. Only sites get tabs, never helpers (API, database).
- Reply in one or two plain lines: what is showing (and, with several, that the others are in the tabs above), and that it stays on after this reply.
