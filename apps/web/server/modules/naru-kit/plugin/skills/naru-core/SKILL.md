---
name: naru-core
description: Use naru's built-in app features via `naru_tool` — scheduling tasks later or repeatedly ("5분 뒤에", "내일 아침 8시에", "매일", "in 5 minutes", "every morning"), handing work to another conversation ("다른 대화에 맡겨 줘", "새 대화 열어 줘"), checking a sub-agent's status ("서브에이전트 어떻게 됐어?"), opening the theme board ("테마 바꿔 줘", "이 느낌으로 바꿔 줘", "change the theme"), preparing or merging a git worktree, or inspecting live schemas (`help`).
---

# naru Core Actions (`naru_tool`)

All secondary naru app actions run through `naru_tool({ action, params })`. To inspect live parameters for any group or action, call `naru_tool({ action: "help", params: { group: "<name>" } })`.

## Schedules (`schedule.*`)
- **Create:** `naru_tool({ action: "schedule.add", params: { content, title?, in_minutes | at, repeat?, every_minutes?, weekdays?, cron?, model? } })`
  - Never compute timestamps yourself — pass `in_minutes` or local time in `at` (`"HH:MM"` or `"YYYY-MM-DD HH:MM"`).
  - Write `content` as a standalone request in the user's language (it may run in another AI's conversation).
  - Reply with the returned `local` time (and repeat/`runsOn` if present), then **end the turn immediately** — do not wait, sleep, loop, or run the task now.
- **List / cancel:** `schedule.list`, `schedule.cancel` (`{ id }`).

## Cross-conversation notes & handoffs (`peer.*` on non-Claude; Claude uses `SendMessage`)
- **List conversations:** `naru_tool({ action: "peer.list" })` (returns `naru:…` names).
- **Send note or hand off work:** `naru_tool({ action: "peer.send", params: { to, message } })`
  - Plain message leaves a note without waking the target.
  - Prefix `message` with `[work]` (or `[일]`) to wake and run the task immediately.
  - Send to `"naru:new/<project folder>"` to start a new conversation in a registered project.
  - End your turn right after handing off; do not wait.

## Sub-agent status (`agent.check`)
- Start sub-agents with `run_agent` directly; end your turn immediately (naru wakes you with the report).
- Only when the user asks how a sub-agent is doing, call `naru_tool({ action: "agent.check", params: { agent_id? } })`.

## Theme board (`theme.open`)
- When the user asks to change how naru looks or make a theme from a photo/concept, call `naru_tool({ action: "theme.open", params: { concept?, photo_path? } })` and reply in **one line** with the returned board link. Do not design the theme in this chat.

## Git worktrees (`worktree.*`, non-Claude when available)
- `worktree.prepare` (`{ name?, reason? }`): create an isolated worktree branch before multi-file edits in a shared checkout.
- `worktree.merge` (`{ message? }`): safely `--no-ff` merge a clean, tested worktree branch back into the original checkout.
