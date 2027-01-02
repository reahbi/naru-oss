import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { browserHandoffsDb, closeConnection, initializeDatabase, sessionDraftsDb, sessionsDb, userDb, userPreferencesDb } from '@/modules/database/index.js';
import {
  canTransition,
  continuationText,
  createHandoff,
  describeWhy,
  finishHandoff,
  getHandoff,
  HANDOFF_TTL_MS,
  listHandoffs,
  markHandoffUser,
  markHandoffWaiting,
  notificationText,
  onHandoffChanged,
  reopenHandoff,
  setHandoffQueueKick,
  sweepExpiredHandoffs,
} from '@/modules/browser-live/browser-login.service.js';
import { createBrowserLoginRouter } from '@/modules/browser-live/browser-login.routes.js';
import {
  BROWSER_LOGIN_INSTRUCTIONS,
  BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE,
  BROWSER_LOGIN_TOOL,
  browserLoginInstructions,
  createRequestBrowserLoginTool,
  defaultLoginBrowser,
  requestBrowserLogin,
} from '@/modules/browser-live/request-browser-login.tool.js';
import { buildNotificationPayload, createNotificationEvent } from '@/modules/notifications/index.js';
import { readQueuedChatMessage } from '@/shared/utils.js';

// naru (M13, docs/specs/browser-login.md §6.0, §6.4): login handoffs, their endings, the tool.

const SESSION = '11111111-2222-4333-8444-555555555555';
const T0 = Date.parse('2026-11-14T03:00:00Z');

async function withDb(run: (userId: number) => void | Promise<void>): Promise<void> {
  const previous = process.env.DATABASE_PATH;
  const dir = await mkdtemp(path.join(tmpdir(), 'browser-login-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    const user = userDb.createUser('owner', 'hash');
    userPreferencesDb.savePreferences(Number(user.id), { userLanguage: 'ko' });
    sessionsDb.createAppSession(SESSION, 'claude', dir, 'Login session');
    await run(Number(user.id));
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
  }
}

const silent = { notify: () => undefined };

test('the reason line follows the spec table', () => {
  assert.equal(describeWhy('no_saved_login'), 'Aside에 저장된 계정이 없어요');
  assert.equal(describeWhy('login_failed'), '저장된 계정으로 로그인하지 못했어요');
  assert.equal(describeWhy('two_factor'), '2단계 인증이 필요해요');
  assert.equal(describeWhy('captcha'), '사람 확인(CAPTCHA)이 필요해요');
  assert.equal(describeWhy('other: 계정이 잠겼어요'), '계정이 잠겼어요');
  assert.equal(notificationText({ site: '쿠팡', machine: '허브 Mac', whyText: '2단계 인증이 필요해요' }), '로그인이 필요해요 · 쿠팡 (허브 Mac) — 2단계 인증이 필요해요');
  assert.equal(continuationText('쿠팡', 'done'), '브라우저 로그인 끝났어요(쿠팡). 페이지가 로그인된 상태인지 먼저 확인하고 이어서 해 주세요.');
  assert.equal(continuationText('쿠팡', 'failed'), '로그인은 안 하기로 했어요.');
});

test('the state machine: waiting ⇄ user, then one ending; expired can be reopened', () => {
  assert.equal(canTransition('waiting', 'user'), true);
  assert.equal(canTransition('user', 'waiting'), true);
  assert.equal(canTransition('user', 'expired'), false, 'no expiry under someone driving the tab');
  assert.equal(canTransition('expired', 'waiting'), true);
  for (const final of ['done', 'failed', 'cancelled'] as const) {
    for (const to of ['waiting', 'user', 'done', 'failed', 'expired', 'cancelled'] as const) assert.equal(canTransition(final, to), false, `${final} → ${to}`);
  }
});

test('a handoff waits 30 minutes, expires, can be reopened, and finishing it queues the follow-up once', async () => {
  await withDb(async (userId) => {
    userPreferencesDb.savePreferences(userId, { userLanguage: 'en' });
    const changes: string[] = [];
    const off = onHandoffChanged((view) => changes.push(view.status));
    let kicks = 0;
    setHandoffQueueKick(() => { kicks += 1; });
    try {
      const notified: string[] = [];
      const view = createHandoff({ sessionId: SESSION, userId, browser: 'aside', tab: 'TAB1', site: 'the-internet', why: 'no_saved_login', tried: 'Aside exec', reason: 'test', runOptions: { permissionMode: 'bypassPermissions', model: 'opus' }, machine: '허브 Mac' },
        { now: () => T0, notify: (v) => notified.push(notificationText(v)) });
      assert.equal(view.status, 'waiting');
      assert.equal(view.expiresAt, new Date(T0 + HANDOFF_TTL_MS).toISOString());
      assert.deepEqual(notified, ['로그인이 필요해요 · the-internet (허브 Mac) — No saved login in Aside']);
      assert.equal(JSON.stringify(view).includes('bypassPermissions'), false, 'run options stay on the server');

      assert.equal(markHandoffUser(view.id, T0 + 1000)?.status, 'user');
      assert.equal(sweepExpiredHandoffs(T0 + HANDOFF_TTL_MS + 5000), 0, 'a tab being driven does not expire');
      assert.equal(markHandoffWaiting(view.id, T0 + 2000)?.status, 'waiting');
      // take restarted the clock: T0 + 1000 + 30 min.
      assert.equal(sweepExpiredHandoffs(T0 + HANDOFF_TTL_MS + 500), 0);
      assert.equal(sweepExpiredHandoffs(T0 + HANDOFF_TTL_MS + 1000), 1);
      assert.equal(getHandoff(view.id, T0 + HANDOFF_TTL_MS + 1000)?.status, 'expired');
      assert.equal(reopenHandoff(view.id, T0 + HANDOFF_TTL_MS + 2000)?.status, 'waiting');
      assert.equal(reopenHandoff(view.id), null, 'only an expired one reopens');

      const done = finishHandoff(view.id, 'done', { now: T0 + HANDOFF_TTL_MS + 3000 });
      assert.equal(done.ok, true);
      assert.equal(done.ok && done.queued, true);
      assert.equal(kicks, 1);
      const queued = sessionDraftsDb.listQueuedMessages();
      assert.equal(queued.length, 1);
      const message = readQueuedChatMessage(queued[0].queuedMessage);
      assert.equal(message?.content, 'Browser login finished (the-internet). Please verify the page is logged in first and continue.');
      assert.deepEqual(message?.options, { permissionMode: 'bypassPermissions', model: 'opus' });
      assert.equal(queued[0].sessionId, SESSION);

      const again = finishHandoff(view.id, 'failed');
      assert.deepEqual([again.ok, !again.ok && again.code], [false, 'closed'], 'the other device\'s press finds it closed');
      assert.equal(sessionDraftsDb.listQueuedMessages().length, 1, 'nothing queued twice');
      assert.deepEqual(changes, ['waiting', 'user', 'waiting', 'expired', 'waiting', 'done']);
    } finally {
      off();
      setHandoffQueueKick(null);
    }
  });
});

test('안 할래요 queues the refusal; a newer request cancels an older waiting one', async () => {
  await withDb(async (userId) => {
    userPreferencesDb.savePreferences(userId, { userLanguage: 'en' });
    const first = createHandoff({ sessionId: SESSION, userId, browser: 'aside', site: 'a', why: 'captcha' }, silent);
    const second = createHandoff({ sessionId: SESSION, userId, browser: 'aside', site: 'b', why: 'two_factor' }, silent);
    assert.equal(getHandoff(first.id)?.status, 'cancelled');
    assert.deepEqual(listHandoffs(SESSION).map((h) => h.status).sort(), ['cancelled', 'waiting']);
    const result = finishHandoff(second.id, 'failed');
    assert.equal(result.ok, true);
    const message = readQueuedChatMessage(sessionDraftsDb.listQueuedMessages()[0].queuedMessage);
    assert.equal(message?.content, 'Decided not to log in.');
  });
});

test('the REST routes: list, get, done, fail, reopen — scoped to the session in the path', async () => {
  await withDb(async (userId) => {
    const view = createHandoff({ sessionId: SESSION, userId, browser: 'aside', site: 'site', why: 'no_saved_login' }, silent);
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => { (request as unknown as { user: unknown }).user = { id: userId }; next(); });
    app.use('/api/browser-login', createBrowserLoginRouter());
    const server = http.createServer(app).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/browser-login/sessions`;
    try {
      const list = await (await fetch(`${base}/${SESSION}/handoffs`)).json() as { handoffs: Array<{ id: string; whyText: string }> };
      assert.equal(list.handoffs[0].id, view.id);
      assert.equal(list.handoffs[0].whyText, 'Aside에 저장된 계정이 없어요');
      assert.equal((await fetch(`${base}/other-session/handoffs/${view.id}`)).status, 404, 'another session cannot reach it');
      assert.equal((await fetch(`${base}/${SESSION}/handoffs/${view.id}/reopen`, { method: 'POST' })).status, 409);
      const done = await fetch(`${base}/${SESSION}/handoffs/${view.id}/done`, { method: 'POST' });
      assert.equal(done.status, 200);
      assert.deepEqual(await done.json().then((body: any) => [body.handoff.status, body.queued]), ['done', true]);
      assert.equal((await fetch(`${base}/${SESSION}/handoffs/${view.id}/fail`, { method: 'POST' })).status, 409);
      assert.equal((await fetch(`${base}/${SESSION}/handoffs/bad%20id`)).status, 400);
    } finally {
      server.close();
    }
  });
});

test('request_browser_login: registered as mcp__naru__request_browser_login, creates the handoff, tells Claude to stop', async () => {
  await withDb(async (userId) => {
    const context = { sessionId: () => SESSION, userId, runOptions: { permissionMode: 'default' } };
    const sdkTool = createRequestBrowserLoginTool(context) as unknown as { name: string; handler: (args: unknown, extra: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }> };
    assert.equal(sdkTool.name, 'request_browser_login');
    assert.equal(BROWSER_LOGIN_TOOL, 'mcp__naru__request_browser_login');

    // The Claude runtime hands the tool, its allowed-tools name and its instructions to the naru MCP server.
    // naru-kit (provider-parity 단계 3): the list is assembled in buildNaruKit for every AI, Claude included.
    const provider = await readFile(path.join(process.cwd(), 'server/modules/providers/list/claude/claude-runtime.provider.js'), 'utf8');
    assert.match(provider, /buildNaruKit\(\{\r?\n\s+provider: 'claude',/);
    assert.match(provider, /aside: isAsideAvailable\(\),/);
    const kit = await readFile(path.join(process.cwd(), 'server/modules/naru-kit/naru-kit.tools.ts'), 'utf8');
    assert.match(kit, /createSendFileTool\(cwd\),/);
    assert.match(kit, /browserLoginTool,/);
    assert.match(kit, /SEND_FILE_TOOL,\r?\n\s+BROWSER_LOGIN_TOOL,/);
    assert.match(kit, /BROWSER_LOGIN_SECRET_GUARD/);
    assert.match(kit, /browserLoginPluginDir:\s*isClaude && browserReachable \? BROWSER_LOGIN_PLUGIN_DIR : null/);
    assert.match(BROWSER_LOGIN_INSTRUCTIONS, /Never ask the user for a password/);
    const skill = await readFile(path.join(process.cwd(), 'server/modules/browser-live/plugin/skills/browser-login/SKILL.md'), 'utf8');
    assert.match(skill, /^---\nname: browser-login\n/);
    assert.match(skill, /LOGIN_RESULT: ok \| already \| no_saved_login \| login_failed \| two_factor \| captcha \| other/);
    assert.match(skill, /\*\*Never\*\* ask the user for a password|Never ask the user for a password/);
    assert.match(skill, /exec/);

    const result = await sdkTool.handler({ site: 'the-internet', why: 'no_saved_login', tab: 'TAB1', tried: 'Aside exec: no saved login', reason: 'test' }, {});
    assert.notEqual(result.isError, true);
    const body = JSON.parse(result.content[0].text);
    assert.equal(body.requested, true);
    assert.equal(body.status, 'waiting');
    assert.equal(body.whyText, 'Aside에 저장된 계정이 없어요');
    assert.match(body.message, /End this turn now/);
    assert.equal(browserHandoffsDb.get(body.id)?.session_id, SESSION);

    // naru Chrome: refused while Settings > Browser is off, accepted when on; "no saved login" reads as not logged in there.
    assert.throws(() => requestBrowserLogin({ site: 'x', why: 'captcha', browser: 'chrome' }, context), /나루 브라우저가 꺼져 있어.*설정 › 플러그인 › 브라우저/);
    assert.throws(() => requestBrowserLogin({ site: 'x', why: 'captcha', browser: 'chrome' }, { ...context, chromeEnabled: () => false }), /꺼져 있어/);
    const chrome = requestBrowserLogin({ site: 'the-internet', why: 'no_saved_login', browser: 'chrome', tab: 't0123456789ab' }, { ...context, chromeEnabled: () => true });
    assert.equal(chrome.browser, 'chrome');
    assert.equal(chrome.tab, 't0123456789ab');
    assert.equal(chrome.whyText, 'naru Chrome에 로그인돼 있지 않아요');
    assert.equal(describeWhy('not_logged_in', 'chrome'), 'naru Chrome에 로그인돼 있지 않아요');
    assert.equal(describeWhy('no_saved_login', 'aside'), 'Aside에 저장된 계정이 없어요');
    assert.throws(() => requestBrowserLogin({ site: 'x', why: 'captcha' }, { ...context, sessionId: () => null }), /세션 id가 없어요/);
  });
});

test('without Aside (naru-kit §4.4): login instructions go through naru\'s browser and the tool defaults to "chrome"', async () => {
  // Which text a turn gets: Aside first where it is installed; naru's browser otherwise; nothing without either.
  assert.equal(browserLoginInstructions({ aside: true, chrome: false }), BROWSER_LOGIN_INSTRUCTIONS);
  assert.equal(browserLoginInstructions({ aside: true, chrome: true }), BROWSER_LOGIN_INSTRUCTIONS);
  assert.equal(browserLoginInstructions({ aside: false, chrome: true }), BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE);
  assert.equal(browserLoginInstructions({ aside: false, chrome: false }), null);
  assert.doesNotMatch(BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE, /Aside/);
  assert.match(BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE, /request_browser_login with browser "chrome"/);
  assert.match(BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE, /Never ask the user for a password/);

  assert.equal(defaultLoginBrowser({}), 'aside', 'unset keeps the old default');
  assert.equal(defaultLoginBrowser({ asideAvailable: () => true }), 'aside');
  assert.equal(defaultLoginBrowser({ asideAvailable: () => false }), 'chrome');

  await withDb(async (userId) => {
    const context = { sessionId: () => SESSION, userId, asideAvailable: () => false, chromeEnabled: () => true };
    const handed = requestBrowserLogin({ site: '네이버', why: 'not_logged_in', tab: 't0123456789ab' }, context);
    assert.equal(handed.browser, 'chrome', 'no browser given: naru\'s browser');
    assert.throws(() => requestBrowserLogin({ site: 'x', why: 'captcha', browser: 'aside' }, context), /Aside가 없어요/);

    // The tool says so too, and resolves the tab in naru's browser.
    const seen: string[] = [];
    const sdkTool = createRequestBrowserLoginTool({ ...context, resolveTab: async (browser, hint) => { seen.push(browser); return hint; } }) as unknown as {
      description: string;
      handler: (args: unknown, extra: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
    };
    assert.doesNotMatch(sdkTool.description, /Aside/);
    const result = await sdkTool.handler({ site: '네이버', why: 'not_logged_in', tab: 't0123456789ab' }, {});
    assert.notEqual(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).browser, 'chrome');
    assert.deepEqual(seen, ['chrome']);
  });
});

test('a desktop pane lent to the conversation can be handed over with the browser setting off', async () => {
  // The Claude runtime counts the pane as "naru Chrome can be handed over" for the login tool too.
  const provider = await readFile(path.join(process.cwd(), 'server/modules/naru-kit/naru-kit.tools.ts'), 'utf8');
  assert.match(provider, /chromeEnabled: \(\) => browserUseService\.isEnabled\(\) \|\| hasPaneLink\(appSessionId\(\)\),/);
  await withDb(async (userId) => {
    let settingOn = false;
    let paneLinked = true;
    const context = { sessionId: () => SESSION, userId, chromeEnabled: () => settingOn || paneLinked };
    const handed = requestBrowserLogin({ site: 'github.com', why: 'not_logged_in', browser: 'chrome', tab: 't0123456789ab' }, context);
    assert.equal(handed.browser, 'chrome');
    paneLinked = false;
    assert.throws(() => requestBrowserLogin({ site: 'github.com', why: 'not_logged_in', browser: 'chrome' }, context), /꺼져 있어/);
    settingOn = true;
    assert.equal(requestBrowserLogin({ site: 'github.com', why: 'not_logged_in', browser: 'chrome' }, context).browser, 'chrome');
  });
});

test('the notification reads as the spec sentence and carries the handoff id for the phone', async () => {
  await withDb(async () => {
    const payload = buildNotificationPayload(createNotificationEvent({
      provider: 'claude',
      sessionId: SESSION,
      kind: 'action_required',
      code: 'browser.login',
      meta: { text: '로그인이 필요해요 · 쿠팡 (허브 Mac) — 2단계 인증이 필요해요', handoffId: 'h-1' },
    } as never) as never) as { title: string; body: string; data: Record<string, unknown> };
    assert.equal(payload.body, '로그인이 필요해요 · 쿠팡 (허브 Mac) — 2단계 인증이 필요해요');
    assert.equal(payload.data.handoffId, 'h-1');
    assert.equal(payload.data.code, 'browser.login');
    assert.equal(payload.title, 'Login session');
  });
});

test('an invalid login target creates no request and leaves the previous card open', async () => {
  await withDb(async userId => {
    const before = createHandoff({ sessionId: SESSION, browser: 'aside', tab: 'test', userId, site: 'demo', why: 'captcha' }, silent);
    const t = createRequestBrowserLoginTool({ sessionId: () => SESSION, userId, resolveTab: async () => null });
    const result = await t.handler({ site: 'demo', why: 'captcha', tab: 'unknown', browser: 'aside', openerTab: undefined, tried: undefined, reason: undefined }, {} as never);
    assert.equal(result.isError, true);
    assert.equal(listHandoffs(SESSION).length, 1);
    assert.equal(getHandoff(before.id)?.status, 'waiting');
  });
});
