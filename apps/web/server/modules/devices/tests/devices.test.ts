/**
 * sec-devices 유닛(docs/specs/secretary.md §기기): 기기 토큰 확인 · Tailscale 로그인에 실린 기기 · 허브 쪽 폐기(토큰 · 소켓 · 비서 몫 ·
 * 같은 기기 · 주소의 로그인) · 새 기기 코드(10분 · 한 번에 하나 · 다섯 번 틀리면 1시간 · 승인 뒤 한 번 토큰) · 로그인 입구가 옛 몸을 깨지 않음.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import express from 'express';

import type { DeviceRow, PairingRow } from '@/modules/database/repositories/devices.db.js';
import { createDeviceSockets, createDevices, DEVICE_REVOKED_CLOSE, LOCK_MS, normalizeCode, type DeviceStore } from '@/modules/devices/index.js';
import { createTailscaleAuthRouter } from '@/modules/tailscale-auth/index.js';

function memoryStore(): DeviceStore & { devices: Map<string, DeviceRow>; pairings: Map<string, PairingRow>; kv: Map<string, string> } {
  const devices = new Map<string, DeviceRow>();
  const pairings = new Map<string, PairingRow>();
  const kv = new Map<string, string>();
  return {
    devices, pairings, kv,
    getDevice: (id) => (devices.has(id) ? { ...devices.get(id)! } : null),
    listDevices: () => [...devices.values()].map((d) => ({ ...d })),
    insertDevice: (r) => void devices.set(r.id, { ...r }),
    updateDevice: (id, p) => { const d = devices.get(id); if (d) devices.set(id, { ...d, ...p }); },
    insertPairing: (r) => void pairings.set(r.id, { ...r }),
    getPairing: (id) => (pairings.has(id) ? { ...pairings.get(id)! } : null),
    listPairings: (states) => [...pairings.values()].filter((p) => states.includes(p.state)).map((p) => ({ ...p })),
    updatePairing: (id, p) => { const r = pairings.get(id); if (r) pairings.set(id, { ...r, ...p }); },
    kvGet: (k) => kv.get(k) ?? null,
    kvSet: (k, v) => void kv.set(k, v),
  };
}

const PHONE = { id: 'b0c5e9a2-1111-4a4a-9f9f-000000000001', name: 'SM-S921N', platform: 'android', appVersion: '0.11.38' };
const S24 = { id: 'b0c5e9a2-2222-4a4a-9f9f-000000000002', name: 'SM-S928N', platform: 'android', appVersion: '0.11.38' };

function setup() {
  let t = Date.parse('2026-11-23T05:00:00Z');
  const store = memoryStore();
  const sockets = createDeviceSockets();
  const issued: string[] = [];
  const d = createDevices({ store, sockets, now: () => t, hubOrigin: () => 'https://mac.tail1.ts.net', issueToken: (id) => { issued.push(id); return `jwt-for-${id}`; } });
  return { d, store, sockets, issued, tick: (ms: number) => { t += ms; } };
}

function fakeSocket() {
  const closed: Array<[number, string]> = [];
  let onClose: () => void = () => {};
  return { closed, close(code = 1000, reason = '') { closed.push([code, reason]); onClose(); }, once(_e: 'close', fn: () => void) { onClose = fn; } };
}

test('기기 토큰 확인: dev 없는 옛 토큰은 먹고(필수일 때만 막음) · 목록에 없는 기기 · 폐기된 기기는 안 먹는다', () => {
  const { d } = setup();
  assert.deepEqual(d.gate(undefined), { ok: true, deviceId: null });
  assert.deepEqual(d.gate(undefined, { requireDevice: true }), { ok: false, code: 'AUTH_DEVICE_REQUIRED' });
  assert.deepEqual(d.gate('nope-0000-0000'), { ok: false, code: 'AUTH_DEVICE_REVOKED' }, '목록에 없는 기기');
  const r = d.tailscaleLogin(PHONE, '100.64.1.5');
  assert.equal(r.ok, true);
  assert.deepEqual(d.gate(PHONE.id), { ok: true, deviceId: PHONE.id });
});

test('Tailscale 로그인의 기기: 목록에 오른다(승인 없이) · 사람이 바꾼 이름 · 자리는 다시 붙어도 그대로 · 틀린 칸은 거절 표시', () => {
  const { d } = setup();
  assert.equal(d.tailscaleLogin(PHONE, null).ok, true);
  d.patch(PHONE.id, { name: '시험 폰 Note20', role: 'test' });
  d.tailscaleLogin({ ...PHONE, name: 'SM-S921N', appVersion: '0.12.0' }, '100.64.1.5');
  const v = d.get(PHONE.id)!;
  assert.deepEqual([v.name, v.role, v.roleLabel, v.appVersion, v.via], ['시험 폰 Note20', 'test', 'Test phone', '0.12.0', 'tailscale']);
  assert.deepEqual(d.tailscaleLogin({ id: 'x', name: 'a' }, null), { ok: false, code: 'DEVICE_INVALID' });
  assert.throws(() => d.patch(PHONE.id, { role: 'boss' }), /Role must be|자리는/);
});

test('허브 쪽 폐기: 토큰 무효 · 열린 소켓 닫힘 · 비서 몫 지우기 · 같은 기기 id와 그 tailnet 주소의 로그인 거절 → 새 코드로 승인하면 되살아난다', () => {
  const { d, sockets } = setup();
  d.tailscaleLogin(PHONE, '100.64.1.5');
  d.tailscaleLogin(S24, '100.64.1.9');
  d.noteSecretaryName(PHONE.id, 'SM-S921N');
  const ws1 = fakeSocket();
  const ws2 = fakeSocket();
  sockets.track(PHONE.id, ws1);
  sockets.track(PHONE.id, ws2);
  assert.equal(d.get(PHONE.id)!.online, true);
  const forgot: string[] = [];
  d.onRevoked((row) => forgot.push(row.secretary_name ?? ''));
  const r = d.revoke(PHONE.id);
  assert.equal(r.closedSockets, 2);
  assert.deepEqual(ws1.closed, [[DEVICE_REVOKED_CLOSE, 'device revoked']]);
  assert.deepEqual(forgot, ['SM-S921N']);
  assert.deepEqual(d.gate(PHONE.id), { ok: false, code: 'AUTH_DEVICE_REVOKED' });
  assert.deepEqual(d.gate(S24.id), { ok: true, deviceId: S24.id }, '다른 기기는 그대로');
  assert.deepEqual(d.tailscaleLogin(PHONE, '100.64.1.5'), { ok: false, code: 'DEVICE_REVOKED' });
  assert.deepEqual(d.tailscaleLogin({ ...PHONE, id: 'b0c5e9a2-3333-4a4a-9f9f-000000000003' }, '100.64.1.5'), { ok: false, code: 'DEVICE_REVOKED' }, '같은 tailnet 주소에서 새 id로');
  // 새 코드로 승인
  const p = d.createPairing();
  const c = d.claim({ code: p.code, device: PHONE });
  d.approve(c.pairing, { role: 'test' });
  assert.deepEqual(d.gate(PHONE.id), { ok: true, deviceId: PHONE.id });
  assert.equal(d.tailscaleLogin(PHONE, '100.64.1.5').ok, true);
});

test('새 기기 코드: 8자 · 10분 · 한 번에 하나 · 코드 넣기 → 허브 승인 → 한 번만 토큰', () => {
  const { d, issued, tick } = setup();
  const a = d.createPairing();
  assert.match(a.code, /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
  assert.equal(a.qr, `naru://pair?hub=${encodeURIComponent('https://mac.tail1.ts.net')}&code=${normalizeCode(a.code)}`);
  const b = d.createPairing();
  assert.throws(() => d.claim({ code: a.code, device: S24 }), /Incorrect pairing code|맞지 않다/, '새 코드를 만들면 앞 코드는 무효');
  const c = d.claim({ code: b.code.toLowerCase().replace('-', ' '), device: S24 });
  assert.equal(c.state, 'claimed');
  assert.deepEqual(d.pairStatus({ pairing: c.pairing, secret: c.secret }), { state: 'claimed' });
  assert.throws(() => d.pairStatus({ pairing: c.pairing, secret: 'wrong' }), /not found|없다/);
  assert.equal(d.listPairings().pairings[0].device?.name, 'SM-S928N');
  const dev = d.approve(c.pairing, { role: 'sub', name: '보조 폰 S24' });
  assert.deepEqual([dev.name, dev.role, dev.via], ['보조 폰 S24', 'sub', 'pair']);
  const s = d.pairStatus({ pairing: c.pairing, secret: c.secret }) as { state: string; token?: string };
  assert.deepEqual([s.state, s.token, issued], ['approved', `jwt-for-${S24.id}`, [S24.id]]);
  assert.deepEqual(d.pairStatus({ pairing: c.pairing, secret: c.secret }), { state: 'done' }, '토큰은 한 번만');
  // 10분이 지나면 무효
  const e = d.createPairing();
  tick(10 * 60e3 + 1);
  assert.throws(() => d.claim({ code: e.code, device: PHONE }), /Incorrect pairing code|맞지 않다/);
  // 거절
  const f = d.createPairing();
  const g = d.claim({ code: f.code, device: PHONE });
  d.deny(g.pairing);
  assert.deepEqual(d.pairStatus({ pairing: g.pairing, secret: g.secret }), { state: 'denied' });
});

test('다섯 번 틀리면 1시간 잠김 — 지금 코드도 무효 · 잠긴 동안 맞는 코드도 · 새 코드도 안 됨 · 맞히면 틀린 수를 비운다', () => {
  const { d, tick } = setup();
  const a = d.createPairing();
  for (let i = 1; i <= 4; i += 1) {
    try { d.claim({ code: 'ZZZZ-ZZZZ', device: PHONE }); } catch (error) { assert.equal((error as { extra: { left: number } }).extra.left, 5 - i); }
  }
  // 맞히면 비운다
  d.claim({ code: a.code, device: PHONE });
  const b = d.createPairing();
  for (let i = 1; i <= 4; i += 1) assert.throws(() => d.claim({ code: 'ZZZZ-ZZZZ', device: PHONE }), (e: { status: number }) => e.status === 401);
  assert.throws(() => d.claim({ code: 'ZZZZ-ZZZZ', device: PHONE }), (e: { status: number; code: string }) => e.status === 423 && e.code === 'PAIR_LOCKED');
  assert.throws(() => d.claim({ code: b.code, device: PHONE }), (e: { status: number }) => e.status === 423, '잠긴 동안 맞는 코드도');
  assert.throws(() => d.createPairing(), (e: { status: number }) => e.status === 423);
  tick(LOCK_MS + 1);
  assert.throws(() => d.claim({ code: b.code, device: PHONE }), /Incorrect pairing code|맞지 않다/, '잠길 때 그 코드는 무효가 됐다');
  const c = d.createPairing();
  assert.equal(d.claim({ code: c.code, device: PHONE }).state, 'claimed');
});

test('로그인 입구: 기기를 실으면 기기 토큰 · 안 실으면 예전 그대로 · 폐기된 기기는 403 · 틀린 칸은 옛 토큰으로', async () => {
  const { d } = setup();
  const tokens: Array<string | null> = [];
  const app = express();
  app.use(express.json());
  app.use('/api/auth/tailscale', createTailscaleAuthRouter({
    policy: () => ({ tsHost: 'mac.tail1.ts.net', owners: ['owner@example.com'] }),
    getUser: () => ({ id: 1, username: 'me' }),
    generateToken: (_u, o) => { tokens.push(o?.deviceId ?? null); return `jwt:${o?.deviceId ?? 'legacy'}`; },
    touchLastLogin: () => {},
    devices: d,
  }));
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  // fetch는 Host 머리를 못 바꾼다 — tailscale serve가 붙이는 머리를 http.request로
  const login = (body: unknown) => new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/auth/tailscale', method: 'POST', headers: { 'content-type': 'application/json', host: 'mac.tail1.ts.net', 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.64.1.5', 'tailscale-user-login': 'owner@example.com' } }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(raw) as Record<string, unknown> }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
  try {
    const legacy = await login({});
    assert.deepEqual([legacy.status, legacy.body.token, legacy.body.device], [200, 'jwt:legacy', undefined]);
    const dev = await login({ device: PHONE });
    assert.deepEqual([dev.status, dev.body.token, (dev.body.device as { id: string }).id], [200, `jwt:${PHONE.id}`, PHONE.id]);
    assert.equal(d.get(PHONE.id)!.lastSeenAt !== null, true);
    const bad = await login({ device: { id: 'x' } });
    assert.deepEqual([bad.status, bad.body.token, bad.body.deviceError], [200, 'jwt:legacy', 'DEVICE_INVALID']);
    d.revoke(PHONE.id);
    const gone = await login({ device: PHONE });
    assert.deepEqual([gone.status, (gone.body.error as { code: string }).code], [403, 'DEVICE_REVOKED']);
  } finally {
    server.close();
  }
});
