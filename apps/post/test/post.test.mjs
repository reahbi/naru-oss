// Runs the Worker locally (wrangler dev, real local D1) and checks the mailbox rules.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8799 + Math.floor(Math.random() * 100);
const BASE = `http://127.0.0.1:${PORT}`;
const NARU = 'test-naru-key';
let dev;

const call = (p, { method = 'GET', key, body } = {}) =>
  fetch(BASE + p, {
    method,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, data: await r.json() }));

before(async () => {
  rmSync(path.join(dir, '.wrangler', 'state'), { recursive: true, force: true });
  writeFileSync(path.join(dir, '.dev.vars'), `NARU_KEY=${NARU}\n`);
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'naru-post', '--local'], { cwd: dir, stdio: 'ignore', env: { ...process.env, CI: '1' } });
  dev = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1'], { cwd: dir, stdio: 'ignore', env: { ...process.env, CI: '1' } });
  for (let i = 0; i < 120; i += 1) {
    try { if ((await fetch(`${BASE}/health`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev did not start');
});
after(() => { dev?.kill('SIGTERM'); rmSync(path.join(dir, '.dev.vars'), { force: true }); });

test('mailbox: create channel, receive, dedupe, fetch, ack', async () => {
  assert.equal((await call('/out')).status, 401, 'out needs the naru key');
  const made = await call('/admin/channels', { method: 'POST', key: NARU, body: { name: '검수실' } });
  assert.equal(made.status, 201);
  const { id, key, url } = made.data;
  assert.match(id, /^ch_/);
  assert.ok(url.endsWith(`/in/${id}`));

  const msg = { kind: 'review.decision', label: '✕ 판정', todo: true, title: '쇼팽 p3', body: '붙임줄', dedupe: 'evt_1' };
  assert.equal((await call(`/in/${id}`, { method: 'POST', body: msg })).status, 401, 'no key');
  assert.equal((await call(`/in/${id}`, { method: 'POST', key: 'wrong', body: msg })).status, 401, 'wrong key');
  assert.equal((await call(`/in/${id}`, { method: 'POST', key: NARU, body: msg })).status, 401, 'naru key is not a send key');
  assert.equal((await call(`/in/${id}`, { method: 'POST', key, body: { kind: 'x' } })).status, 400, 'title required');
  assert.equal((await call(`/in/${id}`, { method: 'POST', key, body: 'not json' })).status, 400);
  assert.equal((await call(`/in/${id}`, { method: 'POST', key, body: { title: 'x'.repeat(70000) } })).status, 413);

  const first = await call(`/in/${id}`, { method: 'POST', key, body: msg });
  assert.equal(first.status, 202);
  assert.equal(first.data.duplicate, false);
  assert.equal((await call(`/in/${id}`, { method: 'POST', key, body: msg })).data.duplicate, true, 'same dedupe once');
  await call(`/in/${id}`, { method: 'POST', key, body: { ...msg, dedupe: 'evt_2', title: '두 번째' } });

  const got = await call('/out?after=0', { key: NARU });
  assert.equal(got.data.messages.length, 2);
  assert.equal(got.data.messages[0].message.title, '쇼팽 p3');
  assert.equal(got.data.messages[0].channel, id);
  const last = got.data.messages[1].seq;
  assert.equal((await call(`/out?after=${got.data.messages[0].seq}`, { key: NARU })).data.messages.length, 1);

  assert.equal((await call('/ack', { method: 'POST', key: NARU, body: { upto: last } })).data.deleted, 2);
  assert.equal((await call('/out?after=0', { key: NARU })).data.messages.length, 0);

  const rotated = await call(`/admin/channels/${id}/rotate`, { method: 'POST', key: NARU });
  assert.equal((await call(`/in/${id}`, { method: 'POST', key, body: { ...msg, dedupe: 'evt_3' } })).status, 401, 'old key stops');
  assert.equal((await call(`/in/${id}`, { method: 'POST', key: rotated.data.key, body: { ...msg, dedupe: 'evt_3' } })).status, 202);

  const listed = await call('/admin/channels', { key: NARU });
  assert.equal(listed.data.channels.length, 1);
  assert.equal(listed.data.channels[0].waiting, 1);
  assert.equal((await call(`/admin/channels/${id}`, { method: 'DELETE', key: NARU })).status, 200);
  assert.equal((await call(`/in/${id}`, { method: 'POST', key: rotated.data.key, body: msg })).status, 401, 'deleted channel');
  assert.equal((await call('/out?after=0', { key: NARU })).data.messages.length, 0, 'its messages are gone');
});
