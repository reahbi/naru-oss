---
name: browser-login
description: Drive naru's side-view / naru Chrome browser (`naru_tool` `browser.*` & `page_comments.*`) and safely handle login, 2FA, or CAPTCHA screens in Aside or naru Chrome using saved logins first or `request_browser_login`. Use when the user asks to open/inspect/click/highlight/screenshot a page in naru's browser or side view ("옆 화면 봐 줘", "사이드 뷰 확인해 줘", "어디 눌러야 돼", "누를 곳 표시해 줘", "옆 화면 메모", "localhost 열어 줘", "naru Chrome"), or when any browser task hits a login, 2FA, or CAPTCHA screen ("로그인 해 줘", "로그인 대신 해 줘", "캡차", "2단계 인증", "log in", "CAPTCHA").
---

# naru Browser Control & Login / 2FA / CAPTCHA Handoff

## Part 1 — Driving naru Chrome / Side View (`naru_tool`)
- Use `naru_tool({ action: "browser.*", params })` for test/localhost pages, side-view tabs, or web work when Aside is not installed (call `naru_tool({ action: "help", params: { group: "browser" } })` for exact parameters).
- Check existing tabs with `browser.list_sessions` before `browser.create_session`; read pages with `browser.snapshot` or `browser.take_screenshot` (returns a native image block directly).
- When the user asks where to click or look in the side view, point it out directly on the page with `browser.highlight` (`selector`/`text`/`x`+`y` + short `label`; `append: true` for numbered steps, `clear: true` to remove) instead of only describing it in text.
- Never close tabs you did not open in the side view; close sessions you created in standalone naru Chrome when done.
- For side-view memos (`"[옆 화면 메모 N]"`), inspect the target element with `browser.inspect` and verify edits in the same tab. Reply/resolve comments via `page_comments.list`, `page_comments.reply`, `page_comments.resolve`.

## Part 2 — Login, 2FA, and CAPTCHA Handoff (Non-negotiable rules)
- **Never** ask the user for a password, 2FA code, or other secret in the chat.
- **Never** guess or type credentials shown on a web page.
- Do not touch the handed-over tab while the user is logging in.
- While a CAPTCHA is being solved, do not reload the page or switch tabs.
- When the user says the login is done, verify that the page is actually logged in before continuing.

### Case A — Aside browser (when Aside is available)
1. First check whether you are already logged in (reload once, or check another open tab of that site — skip reload if a CAPTCHA is visible).
2. If not logged in — and you have NOT already tried Aside for this site or had the user log in for you in this conversation — call Aside's `exec` tool asking it to log in using **only** logins saved in its vault or connected password managers, and to end its reply with **exactly one line**:
   `LOGIN_RESULT: ok | already | no_saved_login | login_failed | two_factor | captcha | other: <one line>`
3. If `LOGIN_RESULT` is `ok` or `already`, continue the task and tell the user in one line (e.g., "Aside가 저장된 계정으로 쿠팡에 로그인했어요").
4. Read `listBrowserTabs()` immediately before requesting login. Copy the full targetId, and for a verification popup also supply `openerTab` (the targetId of the page that opened it). Keep both open. If the tool says no card was sent, recheck the IDs before retrying. Call `request_browser_login` with `browser: "aside"`, `tab` (Aside `targetId` or URL fragment), `site`, `why` (the `LOGIN_RESULT` keyword), `tried`, and `reason`, then **end your turn immediately**.

### Case B — naru Chrome / Side view browser
Do **not** hand a naru Chrome / side-view tab to Aside (it is a separate browser profile).
1. First check whether the page is already logged in.
2. Otherwise call `request_browser_login` with `browser: "chrome"`, `tab` = the session's `tabId` (or URL fragment), `site`, `why` (`not_logged_in`, `two_factor`, `captcha`, or `"other: <one line>"`), `tried`, and `reason`, then **end your turn immediately**.
