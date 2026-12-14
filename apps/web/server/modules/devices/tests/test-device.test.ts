/**
 * phone-isolation 유닛(2026-12-08 사용자: “시험 폰에서 한 일이 실사용 폰에 아무 영향도 주면 안 된다”).
 * 2026-12-03 Note20의 운전 화면이 시험 문장을 S24로 쓰던 실사용 세션에 보내 76초 돌았다 — 시험 폰은 시험 세션에만 쓴다.
 * 도우미(시험 폰 · 시험 세션) · /ws 쓰기 거절 · HTTP 관문 · 시험 세션의 소리 알림 · 시스템 알림이 시험 폰에만 가는지.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { appConfigDb, closeConnection, devicesDb, initializeDatabase, notificationPreferencesDb, sessionsDb, testSessionsDb, userDb } from '@/modules/database/index.js';
import type { DeviceRow } from '@/modules/database/repositories/devices.db.js';
import { allTestDeviceNames, blocksSessionWrite, isRealPhoneDeviceId, isTestDeviceId, isTestDeviceName, isTestProject, isTestSession, noteSessionCreated, realPhoneNames, secretaryNameOfDevice, TEST_DEVICE_CODE, TEST_DEVICE_MESSAGE } from '@/modules/devices/test-device.js';
import { createTestDeviceGuard } from '@/modules/devices/test-device.guard.js';
import { refuseTestDeviceWrite } from '@/modules/websocket/services/chat-websocket.service.js';
import { clientDevices, connectedClients } from '@/modules/websocket/services/websocket-state.service.js';
import { broadcastSpeechEvent } from '@/modules/voice-reply/voice-reply.instance.js';
import { registerDesktopNotificationClient, resendNotificationPayload } from '@/modules/notifications/index.js';

const NOTE20 = 'a38a665b-8680-4561-946a-f3eadb2d78c9';
const S24 = 'e0ac4017-9b12-472c-b240-1fddd67ae22d';
const OTHER_TEST = 'c0ffee00-0000-4000-8000-000000000003';
const REAL = '11111111-1111-4111-8111-111111111111';
const SCRATCH = '22222222-2222-4222-8222-222222222222';
const SCRATCH_WT = '33333333-3333-4333-8333-333333333333';
const MINE = '44444444-4444-4444-8444-444444444444';

function device(id: string, name: string, role: string | null = null): DeviceRow {
  const t = '2026-12-08T00:00:00.000Z';
  return { id, name, role, platform: 'android', app_version: '0.11.92', via: 'tailscale', created_at: t, approved_at: t, last_seen_at: t, last_addr: null, revoked_at: null, secretary_name: name };
}

async function withDb(run: () => void | Promise<void>): Promise<void> {
  const previous = process.env.DATABASE_PATH;
  const dir = await mkdtemp(path.join(tmpdir(), 'phone-isolation-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  devicesDb.insertDevice(device(NOTE20, 'TEST-PHONE-01'));
  devicesDb.insertDevice(device(S24, 'MAIN-PHONE-01', 'main'));
  devicesDb.insertDevice(device(OTHER_TEST, 'Pixel', 'test'));
  appConfigDb.set('naru_secretary', JSON.stringify({ testDevices: ['TEST-PHONE-01'] }));
  sessionsDb.createAppSession(REAL, 'claude', '/Users/me/projects/mainbridge');
  sessionsDb.createAppSession(SCRATCH, 'claude', '/Users/me/naru-scratch');
  sessionsDb.createAppSession(SCRATCH_WT, 'claude', '/Users/me/naru-scratch/wt-demo-worktrees/wt-1');
  sessionsDb.createAppSession(MINE, 'claude', '/Users/me/projects/mainbridge');
  testSessionsDb.add(MINE, NOTE20);
  try {
    await run();
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test('시험 폰: 설정 testDevices의 기기 · role=test 기기. 모르는 기기 · 실사용 폰은 아니다', async () => {
  await withDb(() => {
    assert.equal(isTestDeviceId(NOTE20), true);
    assert.equal(isTestDeviceId(OTHER_TEST), true, 'role=test');
    assert.equal(isTestDeviceId(S24), false);
    assert.equal(isTestDeviceId(null), false, '옛 토큰 · 웹은 실사용(예전 그대로)');
    assert.equal(isTestDeviceId('nope-0000-unknown'), false);
    assert.equal(isTestDeviceName('TEST-PHONE-01'), true);
    assert.equal(isTestDeviceName('Pixel'), true);
    assert.equal(isTestDeviceName('MAIN-PHONE-01'), false);
    // 설정을 바꾸면 바로(다음 요청부터)
    appConfigDb.set('naru_secretary', JSON.stringify({ testDevices: [] }));
    assert.equal(isTestDeviceId(NOTE20), false);
  });
});

test('시험 세션: 시험 폰이 만든 세션 · naru-scratch와 그 안 워크트리. 실사용 프로젝트의 세션은 아니다', async () => {
  await withDb(() => {
    assert.equal(isTestSession(SCRATCH), true);
    assert.equal(isTestSession(SCRATCH_WT), true);
    assert.equal(isTestSession(MINE), true, '시험 폰이 만든 세션');
    assert.equal(isTestSession(REAL), false);
    assert.equal(isTestSession('99999999-0000-4000-8000-000000000000'), false, '모르는 세션은 실사용');
    assert.equal(isTestProject('/Users/me/naru-scratch2'), true, 'naru-scratch…(흐름과 같은 규칙)');
    // 설정으로 목록을 바꾼다
    appConfigDb.set('naru_test_projects', JSON.stringify(['sandbox']));
    assert.equal(isTestProject('/Users/me/sandbox/app'), true);
    assert.equal(isTestProject('/Users/me/projects/mainbridge'), false);
    // 시험 폰이 아니면 만든 세션을 적지 않는다
    noteSessionCreated(REAL, S24);
    assert.equal(isTestSession(REAL), false);
    noteSessionCreated(REAL, NOTE20);
    assert.equal(isTestSession(REAL), true);
    // 시험 폰의 대화가 맡긴 일(숨은 하위 대화)도 시험 세션 — 그 허락을 시험 폰이 누를 수 있다.
    sessionsDb.createAppSession('55555555-5555-4555-8555-555555555555', 'claude', '/Users/me/projects/ps5', 'child', false, MINE);
    assert.equal(isTestSession('55555555-5555-4555-8555-555555555555'), true);
    assert.equal(blocksSessionWrite(NOTE20, '55555555-5555-4555-8555-555555555555'), false);
    sessionsDb.createAppSession('66666666-6666-4666-8666-666666666666', 'claude', '/Users/me/projects/ps5', 'child', false, '77777777-7777-4777-8777-777777777777');
    assert.equal(isTestSession('66666666-6666-4666-8666-666666666666'), false, '실사용 대화가 맡긴 일은 실사용');
  });
});

function fakeWs() {
  const sent: Array<Record<string, unknown>> = [];
  return { ws: { readyState: 1, send: (data: string) => sent.push(JSON.parse(data)) } as never, sent };
}
const runtime = (pending: Record<string, string[]> = {}) => ({
  runtime: { getPendingApprovalsForSession: (sid: string) => (pending[sid] ?? []).map((requestId) => ({ requestId })) },
}) as never;

test('/ws chat.send: 시험 폰 → 실사용 세션은 protocol_error로 거절, 시험 세션 · naru-scratch · 실사용 폰은 지나간다', async () => {
  await withDb(() => {
    const a = fakeWs();
    assert.equal(refuseTestDeviceWrite(a.ws, NOTE20, { type: 'chat.send', sessionId: REAL, content: '시험 문장' }, runtime()), true);
    assert.equal(a.sent.length, 1);
    const frame = a.sent[0];
    assert.equal(frame.kind, 'protocol_error');
    assert.equal(frame.code, TEST_DEVICE_CODE);
    assert.equal(frame.error, TEST_DEVICE_MESSAGE);
    assert.equal(frame.sessionId, REAL);
    assert.equal(frame.requestType, 'chat.send', '폰이 보낸 말을 실패로 표시한다');

    for (const sid of [SCRATCH, SCRATCH_WT, MINE]) {
      assert.equal(refuseTestDeviceWrite(fakeWs().ws, NOTE20, { type: 'chat.send', sessionId: sid }, runtime()), false, sid);
    }
    assert.equal(refuseTestDeviceWrite(fakeWs().ws, S24, { type: 'chat.send', sessionId: REAL }, runtime()), false, '실사용 폰');
    assert.equal(refuseTestDeviceWrite(fakeWs().ws, null, { type: 'chat.send', sessionId: REAL }, runtime()), false, '기기 모름');
    // 읽기(subscribe)는 막지 않는다
    assert.equal(refuseTestDeviceWrite(fakeWs().ws, NOTE20, { type: 'chat.subscribe', sessions: [{ sessionId: REAL }] }, runtime()), false);
    // 멈추기 · 끼워 넣기도 막는다(steer는 requestType을 싣는다, abort는 안 싣는다)
    const b = fakeWs();
    assert.equal(refuseTestDeviceWrite(b.ws, NOTE20, { type: 'chat.steer', sessionId: REAL }, runtime()), true);
    assert.equal(b.sent[0].requestType, 'chat.steer');
    const c = fakeWs();
    assert.equal(refuseTestDeviceWrite(c.ws, NOTE20, { type: 'chat.abort', sessionId: REAL }, runtime()), true);
    assert.equal('requestType' in c.sent[0], false);
  });
});

test('/ws chat.permission-response: 시험 폰은 실사용 세션의 승인에 답하지 못한다(돌고 있는 세션에서 요청 번호로 찾는다)', async () => {
  await withDb(async () => {
    const { chatRunRegistry } = await import('@/modules/websocket/services/chat-run-registry.service.js');
    chatRunRegistry.startRun({ appSessionId: REAL, provider: 'claude', providerSessionId: null, connection: null, userId: null });
    chatRunRegistry.startRun({ appSessionId: SCRATCH, provider: 'claude', providerSessionId: null, connection: null, userId: null });
    try {
      const deps = runtime({ [REAL]: ['req-real'], [SCRATCH]: ['req-scratch'] });
      assert.equal(refuseTestDeviceWrite(fakeWs().ws, NOTE20, { type: 'chat.permission-response', requestId: 'req-real', allow: true }, deps), true);
      assert.equal(refuseTestDeviceWrite(fakeWs().ws, NOTE20, { type: 'chat.permission-response', requestId: 'req-scratch', allow: true }, deps), false);
      assert.equal(refuseTestDeviceWrite(fakeWs().ws, S24, { type: 'chat.permission-response', requestId: 'req-real', allow: true }, deps), false);
    } finally {
      chatRunRegistry.clearAll();
    }
  });
});

async function listen(app: express.Express) {
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, url: string, dev: string | null, body?: unknown) => {
    const res = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...(dev ? { 'x-dev': dev } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) as Record<string, unknown> | null };
  };
  return { call, close: () => new Promise<void>((r) => server.close(() => r())) };
}

function guardedApp(hits: string[]) {
  const app = express();
  app.use(express.json());
  const authenticate: express.RequestHandler = (req, _res, next) => {
    (req as express.Request & { deviceId?: string | null }).deviceId = req.header('x-dev') ?? null;
    next();
  };
  app.use('/api', createTestDeviceGuard({ authenticate, speechSession: (id) => (id === 'sp-real' ? REAL : id === 'sp-test' ? SCRATCH : null) }));
  const hit = (name: string, body: unknown = { ok: true }): express.RequestHandler => (_req, res) => {
    hits.push(name);
    res.json(body);
  };
  app.post('/api/providers/:p/sessions/:id/active-model', hit('active-model'));
  app.put('/api/providers/:p/models/default', hit('default-model'));
  app.post('/api/providers/sessions', hit('create', { success: true, data: { sessionId: 'new-from-test-0001' } }));
  app.post('/api/providers/sessions/:id/fork', hit('fork', { success: true, data: { sessionId: 'fork-from-test-0001' } }));
  app.put('/api/providers/sessions/:id', hit('rename'));
  app.post('/api/board/cards/:id/read', hit('read', { card: { sessionId: 'x' } }));
  app.post('/api/board/cards/:id/done', hit('done'));
  app.post('/api/voice-reply/:id/played', hit('played'));
  app.put('/api/settings/notification-preferences', hit('prefs'));
  app.patch('/api/notifications/endpoints/:channel/:endpointId', hit('endpoint'));
  app.get('/api/providers/sessions/:id', hit('get'));
  return app;
}

test('HTTP 관문: 시험 폰은 실사용 세션을 못 바꾸고(403), 읽음은 조용히 넘기고, 만든 세션은 시험 세션이 된다', async () => {
  await withDb(async () => {
    const hits: string[] = [];
    const srv = await listen(guardedApp(hits));
    try {
      // 12-05: 시험 폰이 실사용 세션의 모델을 바꿨다
      let r = await srv.call('POST', `/api/providers/claude/sessions/${REAL}/active-model`, NOTE20, { model: 'opus' });
      assert.equal(r.status, 403);
      assert.deepEqual(r.body, { error: TEST_DEVICE_MESSAGE, code: TEST_DEVICE_CODE });
      r = await srv.call('POST', `/api/providers/claude/sessions/${SCRATCH}/active-model`, NOTE20, { model: 'opus' });
      assert.equal(r.status, 200);
      r = await srv.call('POST', `/api/providers/claude/sessions/${REAL}/active-model`, S24, { model: 'opus' });
      assert.equal(r.status, 200, '실사용 폰은 그대로');
      r = await srv.call('POST', `/api/providers/claude/sessions/${REAL}/active-model`, null, { model: 'opus' });
      assert.equal(r.status, 200, '기기 모름(웹 · 옛 토큰)은 그대로');
      assert.equal((await srv.call('PUT', `/api/providers/sessions/${REAL}`, NOTE20, { summary: 'x' })).status, 403, '이름 바꾸기');

      // 모두의 기본 모델 · 알림 설정
      r = await srv.call('PUT', '/api/providers/claude/models/default', NOTE20, { model: 'x' });
      assert.equal(r.status, 403);
      assert.equal(r.body?.code, 'TEST_DEVICE_GLOBAL_SETTING');
      assert.equal((await srv.call('PUT', '/api/settings/notification-preferences', NOTE20, {})).status, 403);
      assert.equal((await srv.call('PATCH', `/api/notifications/endpoints/desktop/${S24}`, NOTE20, { enabled: false })).status, 403, '남의 알림 끝점');
      assert.equal((await srv.call('PATCH', `/api/notifications/endpoints/desktop/${NOTE20}`, NOTE20, { enabled: false })).status, 200, '제 알림 끝점');

      // 읽음: 실사용 세션이면 길에 안 닿고 200(S24의 끝남 표시가 남는다)
      const before = hits.length;
      r = await srv.call('POST', `/api/board/cards/${REAL}/read`, NOTE20);
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { card: null });
      assert.equal(hits.length, before);
      assert.equal((await srv.call('POST', `/api/board/cards/${SCRATCH}/read`, NOTE20)).body?.card !== null, true);
      assert.equal((await srv.call('POST', `/api/board/cards/${REAL}/done`, NOTE20)).status, 403);

      // 음성 답 “틀었음”: 실사용 세션의 소리면 넘긴다
      const playedBefore = hits.filter((h) => h === 'played').length;
      await srv.call('POST', '/api/voice-reply/sp-real/played', NOTE20);
      await srv.call('POST', '/api/voice-reply/sp-test/played', NOTE20);
      await srv.call('POST', '/api/voice-reply/sp-real/played', S24);
      assert.equal(hits.filter((h) => h === 'played').length - playedBefore, 2);

      // 읽기는 막지 않는다
      assert.equal((await srv.call('GET', `/api/providers/sessions/${REAL}`, NOTE20)).status, 200);

      // 새 세션 · 실사용 세션의 갈래: 만들 수 있고, 만든 것은 시험 세션
      assert.equal((await srv.call('POST', '/api/providers/sessions', NOTE20, { provider: 'claude', projectPath: '/Users/me/projects/mainbridge' })).status, 200);
      assert.equal((await srv.call('POST', `/api/providers/sessions/${REAL}/fork`, NOTE20, {})).status, 200);
      await new Promise((r2) => setTimeout(r2, 20));
      assert.equal(isTestSession('new-from-test-0001'), true);
      assert.equal(isTestSession('fork-from-test-0001'), true);
      assert.equal(blocksSessionWrite(NOTE20, 'new-from-test-0001'), false);
    } finally {
      await srv.close();
    }
  });
});

test('speech_ready: 시험 세션의 소리는 기기 목록의 실사용 폰(S24)에만 안 간다 — 시험 폰 · 웹 · 기기 모르는 연결은 받는다', async () => {
  await withDb(() => {
    const got = new Map<string, string[]>();
    const client = (name: string, dev: string | null) => {
      const c = { readyState: 1, send: (p: string) => got.set(name, [...(got.get(name) ?? []), JSON.parse(p).sessionId]) };
      connectedClients.add(c as never);
      clientDevices.set(c, dev);
      return c;
    };
    const clients = [client('note20', NOTE20), client('s24', S24), client('web', null)];
    try {
      broadcastSpeechEvent({ kind: 'speech_ready', sessionId: SCRATCH, speechId: 'a', asset: 'x.mp3', source: 'claude' });
      broadcastSpeechEvent({ kind: 'speech_ready', sessionId: REAL, speechId: 'b', asset: 'y.mp3', source: 'claude' });
      broadcastSpeechEvent({ kind: 'speech_failed', sessionId: MINE, speechId: 'c', error: 'x' });
      assert.deepEqual(got.get('note20'), [SCRATCH, REAL, MINE]);
      assert.deepEqual(got.get('s24'), [REAL]);
      assert.deepEqual(got.get('web'), [SCRATCH, REAL, MINE], '데스크톱 · 웹(기기 없음)은 naru-scratch 소리도 받는다');
    } finally {
      for (const c of clients) connectedClients.delete(c as never);
    }
  });
});

test('시스템 알림: naru-scratch 세션 알림은 데스크톱 끝점 · 시험 폰엔 가고 S24 끝점엔 안 간다, 실사용 세션은 모두에게', async () => {
  await withDb(async () => {
    const userId = Number(userDb.createUser('owner', 'hash').id);
    notificationPreferencesDb.updatePreferences(userId, { ...notificationPreferencesDb.getPreferences(userId), channels: { webPush: false, desktop: true } } as never);
    const got = new Map<string, number>();
    const sock = (name: string) => ({ readyState: 1, OPEN: 1, send: () => got.set(name, (got.get(name) ?? 0) + 1), close() {} });
    registerDesktopNotificationClient({ userId, deviceId: NOTE20, platform: 'android', ws: sock('note20') as never });
    registerDesktopNotificationClient({ userId, deviceId: S24, platform: 'android', ws: sock('s24') as never });
    registerDesktopNotificationClient({ userId, deviceId: 'naru-desktop-mac', platform: 'darwin', ws: sock('mac') as never });

    resendNotificationPayload(userId, { title: 't', body: 'b', data: { sessionId: SCRATCH, code: 'run.stopped', tag: 'claude:s:run.stopped' } });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(Object.fromEntries(got), { note20: 1, mac: 1 });

    resendNotificationPayload(userId, { title: 't', body: 'b', data: { sessionId: REAL, code: 'run.stopped', tag: 'claude:r:run.stopped' } });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(Object.fromEntries(got), { note20: 2, s24: 1, mac: 2 });
    // 폐기된 폰 · 목록에 없는 기기는 실사용 폰으로 치지 않는다(예전처럼 받는다)
    assert.equal(isRealPhoneDeviceId('naru-desktop-mac'), false);
    assert.equal(isRealPhoneDeviceId(S24), true);
    assert.equal(isRealPhoneDeviceId(NOTE20), false);
  });
});

test('시험 폰 판정 하나: 설정 testDevices ∪ role=test, 실사용 폰 이름 · 시험 폰 토큰의 비서 이름', async () => {
  await withDb(() => {
    assert.deepEqual([...allTestDeviceNames()].sort(), ['Pixel', 'TEST-PHONE-01']);
    assert.deepEqual(realPhoneNames(), ['MAIN-PHONE-01']);
    // 시험 폰 토큰의 비서 이름은 시험 폰 목록에 든 이름(비서 이름이 달라도)
    devicesDb.updateDevice(NOTE20, { secretary_name: 'note20-alias' });
    assert.equal(secretaryNameOfDevice(NOTE20), 'TEST-PHONE-01');
    assert.equal(secretaryNameOfDevice(S24), 'MAIN-PHONE-01');
  });
});

test('/c/<컴퓨터>/api/... 길도 같은 관문: 다른 컴퓨터의 실사용 세션 · 프로젝트는 403, 그 컴퓨터의 naru-scratch 프로젝트는 지나간다', async () => {
  await withDb(async () => {
    const hits: string[] = [];
    const app = express();
    app.use(express.json());
    const authenticate: express.RequestHandler = (req, _res, next) => {
      (req as express.Request & { deviceId?: string | null }).deviceId = req.header('x-dev') ?? null;
      next();
    };
    const folders: Record<string, string> = { 'aaaaaaaa-0000-4000-8000-00000000000a': 'C:\\Users\\me\\naru-scratch', 'bbbbbbbb-0000-4000-8000-00000000000b': 'C:\\Users\\me\\shop' };
    app.use('/c/:computerId', createTestDeviceGuard({ authenticate, stripApi: true, projectFolder: (id) => folders[id] ?? null }));
    app.use('/c/:computerId', (req, res) => { hits.push(req.path); res.json({ relayed: true }); });
    const srv = await listen(app);
    try {
      const remoteSession = '55555555-5555-4555-8555-555555555555';
      assert.equal((await srv.call('POST', `/c/pc1/api/providers/claude/sessions/${remoteSession}/active-model`, NOTE20, { model: 'x' })).status, 403);
      assert.equal((await srv.call('POST', '/c/pc1/api/projects/bbbbbbbb-0000-4000-8000-00000000000b/toggle-star', NOTE20)).status, 403);
      assert.equal((await srv.call('POST', '/c/pc1/api/projects/aaaaaaaa-0000-4000-8000-00000000000a/toggle-star', NOTE20)).status, 200);
      assert.equal((await srv.call('POST', '/c/pc1/api/projects/bbbbbbbb-0000-4000-8000-00000000000b/toggle-star', S24)).status, 200, '실사용 폰은 그대로');
      assert.equal((await srv.call('GET', '/c/pc1/api/flow/digest?scope=computer', NOTE20)).status, 200, '읽기는 그대로');
      // 그 컴퓨터에 새 세션: 시험 세션으로 적는다(넘긴 답에서)
      noteSessionCreated(remoteSession, NOTE20);
      assert.equal((await srv.call('POST', `/c/pc1/api/providers/claude/sessions/${remoteSession}/active-model`, NOTE20, { model: 'x' })).status, 200);
      assert.equal(hits.length, 4, '막힌 둘은 그 컴퓨터로 안 넘어갔다');
    } finally {
      await srv.close();
    }
  });
});
