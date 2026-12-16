# naru mailbox (`apps/post`)

An optional, small Cloudflare Worker with a D1 database that you deploy to **your own**
Cloudflare account. It is how news from outside reaches naru without naru ever being
open to the internet:

- Your site or app posts a short message (a review, a purchase, an inquiry, an error
  report) to the Worker, with the send key of its channel.
- Your naru hub calls out to the Worker once a minute, stores what arrived, and tells
  the Worker to delete it.
- The news shows up in naru's **Mailbox** view. A message marked as something to do can
  be started as a conversation in the project it belongs to.

naru works without it. Nothing here is needed unless you want that.

## What the Worker does

| Route | Key | What it does |
|---|---|---|
| `POST /in/<channel>` | the channel's send key | Stores one message. The body is a JSON object of at most 64 KB with a `title`. Sending the same `dedupe` value twice stores it once. |
| `GET /out?after=&limit=` | naru key | Returns the messages after a sequence number, at most 100 at a time. |
| `POST /ack` `{ "upto": n }` | naru key | Deletes every message up to that sequence number. |
| `GET /admin/channels` | naru key | Lists the channels. |
| `POST /admin/channels` `{ "name": "…" }` | naru key | Makes a channel and returns its address and send key. The key is shown once; only its hash is stored. |
| `POST /admin/channels/<id>/rotate` | naru key | Replaces a channel's send key. |
| `DELETE /admin/channels/<id>` | naru key | Removes a channel and its waiting messages. |
| `GET /health` | none | Answers that the Worker is up. |

Keys are sent as `Authorization: Bearer <key>`. The **naru key** is the secret `NARU_KEY`
that you set at deploy time; only your hub has it. Each channel has its own **send key**,
which is all a site needs and can do nothing but add messages to that channel. Messages
that naru never picked up are deleted after seven days by a daily scheduled run.

You do not call the admin routes yourself: naru makes and removes channels for you.

## Deploy

You need a Cloudflare account and Node 22.

```bash
cd apps/post
npm ci
npx wrangler login
npx wrangler d1 create naru-post
```

`d1 create` prints a `database_id`. Put it in place of the zeros in `wrangler.jsonc`. If
you would rather not edit a tracked file, copy `wrangler.jsonc` to `wrangler.local.jsonc`
(git-ignored), put the id there, and add `-c wrangler.local.jsonc` to the commands below.

```bash
npx wrangler d1 migrations apply naru-post --remote   # creates the two tables
npx wrangler deploy                                   # or: npm run deploy:local
```

`deploy` prints the Worker's address, `https://naru-post.<your-subdomain>.workers.dev`.

Now make the naru key, a long random secret of at least 16 characters, and give it to the
Worker. `secret put` asks for the value; paste it there, not on the command line.

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
npx wrangler secret put NARU_KEY
```

Until `NARU_KEY` is set, the Worker refuses everything the hub asks for, so no channel
can be made and nothing can be stored.

Check it: `https://naru-post.<your-subdomain>.workers.dev/health` should answer
`{"ok":true,"service":"naru-post","version":1}`.

## Connect your hub

Tell naru where the mailbox is with one request to the naru server on your **hub**
computer (the one you added your other computers to; with a single computer, that one).
There is no screen for this step yet.

`POST /api/mailbox/config` takes a JSON body with two fields:

```json
{ "url": "https://naru-post.<your-subdomain>.workers.dev", "key": "<your NARU_KEY>" }
```

- `url` must start with `https://`.
- `key` is the same value you gave to `wrangler secret put NARU_KEY`.

The request needs a naru sign-in token. On the hub computer itself, with the password
lock off, you can get one from `POST /api/auth/local`:

```bash
# macOS; 3001 is the default SERVER_PORT
TOKEN=$(curl -s -X POST http://127.0.0.1:3001/api/auth/local | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).token")
curl -s -X POST http://127.0.0.1:3001/api/mailbox/config \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"url":"https://naru-post.<your-subdomain>.workers.dev","key":"<your NARU_KEY>"}'
```

```powershell
# Windows
$token = (Invoke-RestMethod -Method Post http://127.0.0.1:3001/api/auth/local).token
$body = @{ url = 'https://naru-post.<your-subdomain>.workers.dev'; key = '<your NARU_KEY>' } | ConvertTo-Json
Invoke-RestMethod -Method Post http://127.0.0.1:3001/api/mailbox/config -Headers @{ Authorization = "Bearer $token" } -ContentType 'application/json' -Body $body
```

If you turned the password lock on, get the token from `POST /api/auth/login` with
`{ "username": "…", "password": "…" }` instead.

naru stores the address and the key in its own database, fetches once straight away, and
answers with the mailbox's state. From then on the hub fetches every minute, and
**Check now** in the Mailbox view fetches at once.

## Open a channel for a project

Once the hub is connected, open a conversation in the project of the site or app and say,
for example, `"Connect this app to the mailbox"`. naru makes a channel, keeps its send key
in a private file, and adds a small sender to the project's code.

A sender is one HTTP request:

```bash
curl -X POST "https://naru-post.<your-subdomain>.workers.dev/in/<channel id>" \
  -H "Authorization: Bearer <send key>" -H "Content-Type: application/json" \
  -d '{"kind":"review.new","label":"Review","title":"Five stars for the spring set","body":"Arrived quickly.","dedupe":"review_1842"}'
```

| Field | Meaning |
|---|---|
| `title` | Required. What the news is about (naru keeps the first 200 characters). |
| `kind` | A short type in dot words, such as `review.new` or `order.paid`. |
| `label` | The short label you read in the Mailbox view. |
| `todo` | `false` for news that needs nothing from you. Anything else counts as something to do. |
| `body` | The text itself (naru keeps the first 8,000 characters). |
| `link` | An `http(s)` address where you can look at it. |
| `group` | An id that ties related messages together (an order, a review). |
| `dedupe` | A stable id for the event, so a retry is stored once. |
| `occurred_at` | When it happened, as an ISO date. |
| `data` | A small JSON object with extra details. |

Do not put names, e-mail addresses, phone numbers or payment details in a message.

## Develop and test

```bash
cd apps/post
npm ci
npm test                 # starts `wrangler dev` with a local D1 and checks the mailbox rules
npm run migrate:local    # local D1 tables, for `npm run dev`
npm run dev              # the Worker on http://127.0.0.1:8799
```

`npm test` writes a temporary `.dev.vars` with a test key and removes it when it ends, so
do not run it while you keep a `.dev.vars` of your own in this folder.

The code is one file, `src/index.ts`; the tables are in `migrations/0001_init.sql`.
