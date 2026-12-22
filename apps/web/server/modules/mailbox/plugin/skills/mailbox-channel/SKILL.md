---
name: mailbox-channel
description: Connect this project's website or app to the naru mailbox (우체통) so outside news — reviews, purchases, inquiries, signups, review-room answers, error reports — arrives in naru. Use when the user says things like "open a channel", "send reviews to naru", "tell me when something is bought", "connect this app to the mailbox", "통로 열어 줘", "후기 오면 나루로 오게 해 줘", "구매되면 알려 줘", "우체통에 연결", or presses the channel button on a project.
---

# Connecting a mailbox channel

The user is usually not a developer. They decide *what* should reach them; you do everything technical. Never ask them about addresses, keys, JSON or code.

Tools (via `naru_tool`): `mailbox.channel_list`, `mailbox.channel_create`, `mailbox.list`, `mailbox.get`, `mailbox.done`, `mailbox.rule_set`.
Design: the app POSTs one small JSON per event to the user's mailbox Worker; the naru hub fetches it every minute and shows it in the Mailbox tab (우체통) beside Flow (흐름).

## 1. Look first (no questions yet)

- Run `naru_tool({ action: "mailbox.channel_list" })`. If this project already has a channel, say so and ask whether to add more kinds of news to it rather than opening a second one.
- Read the project: what runs it (Cloudflare Worker / Pages, Next.js, Express or another Node server, Supabase or Firebase functions, Python…), where it is deployed, and **where an outside person leaves something** — the code path that saves a review, an order or payment webhook, a contact form, a signup, a review-room decision. Note the exact function where the save succeeds.
- Read the project's `CLAUDE.md` / docs for rules about deploying, secrets and who may change what. Those rules win over this skill.

## 2. Ask (AskUserQuestion, at most 3 questions, plain words in the user's language)

1. **"What should I tell you about?"** — in Korean "무엇이 오면 알려 드릴까요?" (multiSelect). One option per thing you found, in the user's words ("When a customer leaves a review", "When a payment completes" / "이용자가 후기를 남겼을 때", "결제가 끝났을 때"), each with a one-line description. Recommend the ones that need action.
2. **"Which of these should pile up as to-dos?"** — in Korean "이 중 할 일로 쌓을 것은?" Only ask if it is not obvious. Things that need work (a bad review, an inquiry, a correction request) are to-dos (`todo: true`; 할 일); plain notices (a purchase, a signup, an approval) are news (`todo: false`; 소식) and only counted.
3. **"What should happen when it arrives?"** — in Korean "받으면 어떻게 할까요?" Options: "Just tell me" (recommended; "알려만 주기") or "Let Claude start work by itself on some news" ("어떤 소식은 Claude가 저절로 일하기"). For the second, ask which news and what to do (suggest an instruction from the project's `CLAUDE.md`), then save it with `naru_tool({ action: "mailbox.rule_set", params })` after the channel exists. Rules are saved switched off: tell the user to turn it on in the Mailbox tab (우체통) → [Channels] ([통로]) → the rule's switch.

Put the recommended option first and mark it " (Recommended)" (in Korean " (추천)"). If the user's answer is free text, follow it.

## 3. Open the channel and wire the app

1. Call `naru_tool({ action: "mailbox.channel_create", params: { name, project? } })` with a short name the user will recognise, in their language ("Reviews", "Payments", "Review room" / "후기", "결제", "검수실"). It returns `url`, `key_file` (a private file with the send key), `format`, `rules` and, for workers.dev mailboxes, `same_account_note`.
2. **The key is a secret and stays in `key_file`.** Never `cat` it to the screen, never paste it into a command, a tracked file, a commit or a log line — always redirect the file:
   - Cloudflare Worker: `npx wrangler secret put NARU_POST_KEY < key_file`. The address goes in `vars` as `NARU_POST_URL`.
   - Node / Next.js / Python servers: the host's secret settings (Vercel/Render/Fly env, or a git-ignored `.env`: `printf 'NARU_POST_KEY=%s\n' "$(cat key_file)" >> .env`) as `NARU_POST_KEY` and `NARU_POST_URL`.
   - Delete `key_file` once the key is stored and the test message arrived.
3. Add one small sender next to the place where the save succeeds:
   - Send **after** the save succeeded, **once** (not on retries or replays), and **never make the user wait**: Workers `ctx.waitUntil(send(...))`; servers fire-and-forget or `await` with a 3-second timeout, swallowing errors. If either env value is missing, do nothing.
   - Body = `format`: `kind` (dot words, e.g. `review.new`, `order.paid`), `label` (short label the user reads in their language, e.g. "Review", "Paid" / "후기", "결제 완료"), `todo`, `title` (the app's own words: product, card or page title), `body` (what the outside person wrote, trimmed), `link` (where the user can see it in the app's admin), `group` (the review/order/card id), `dedupe` (a stable event id so a retry is stored once), `occurred_at` (ISO).
   - No names, emails, phone numbers or payment details in the body. Use roles ("the customer", "the reviewer") and ids.
   - Test or QA data: skip it, or send it with `label: "Test"` (or the same word in the user's language, e.g. "시험"), `todo: false` and a `[Test] ` title prefix (`[시험] `).
   - **Same Cloudflare account:** if the app is a Worker in the same account as the mailbox (see `same_account_note`), a plain `fetch` to the workers.dev address fails with error 1042. Add a service binding (`"services": [{ "binding": "NARU_POST", "service": "<mailbox_worker>" }]`) and send with `env.NARU_POST.fetch(url, init)`.
4. Add a test for the sender in the project's own test style (sent once after a save, skipped when not configured, never throws into the request).

Minimal Worker sender (adapt names to the project):

```ts
async function sendToNaru(env: Env, news: Record<string, unknown>) {
  if (!env.NARU_POST_URL || !env.NARU_POST_KEY) return;
  const init = { method: 'POST', headers: { Authorization: `Bearer ${env.NARU_POST_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(news), signal: AbortSignal.timeout(3000) };
  try { await (env.NARU_POST ? env.NARU_POST.fetch(env.NARU_POST_URL, init) : fetch(env.NARU_POST_URL, init)); } catch { /* never break the app */ }
}
// after the save succeeded:
ctx.waitUntil(sendToNaru(env, { kind: 'review.new', label: 'Review', todo: rating <= 3, title: product.name, body: review.text.slice(0, 2000), link: adminUrl, group: review.id, dedupe: review.id, occurred_at: new Date().toISOString() }));
```

## 4. Check, then ask before deploying

1. Run the project's tests.
2. Send one test message to the channel yourself (`curl -s -X POST "$URL" -H "Authorization: Bearer $(cat key_file)" -H 'Content-Type: application/json' -d '{…}'` with `label: "Test"`, `todo: false`, title `[Test] Channel connection check`, or the same in the user's language, e.g. `[시험] 통로 연결 확인`) and confirm it with `naru_tool({ action: "mailbox.list", params: { state: "all" } })`. Tell the user it is in the Mailbox tab (우체통) now.
3. Stop anything you started for the test (a local app server, `wrangler dev`, a tail) before you finish.
4. **Deploying is the user's decision.** Ask once, in the user's language (AskUserQuestion: "Deploy now?" — Deploy / Later; in Korean "지금 배포할까요?" — 배포 / 나중에), following the project's own deploy rules. After deploying, if the app has a safe test path, trigger one test event and confirm it arrives with `naru_tool({ action: "mailbox.list", params: { state: "all" } })`.

## 5. Tell the user, briefly

In plain words in the user's language: which events now reach the Mailbox, which become to-dos vs news, that nothing changes for their users if naru is off, and what is left (for example "Only deployment remains"). Record it in the project's own status/docs if the project keeps them.
