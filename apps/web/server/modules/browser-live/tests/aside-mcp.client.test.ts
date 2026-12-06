import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { AsideError, AsideMcpClient } from '@/modules/browser-live/aside-mcp.client.js';

// naru (M13, docs/specs/browser-login.md §2.1): the `aside mcp` client against a fake stdio server.

const FAKE_SERVER = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
let initialized = false;
let active = 0;
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { serverInfo: { name: 'fake' } } }) + '\\n'); return; }
  if (m.method === 'notifications/initialized') { initialized = true; return; }
  if (m.method === 'tools/call') {
    const { title, code } = m.params.arguments;
    if (!title || !code) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'bad' } }) + '\\n'); return; }
    if (code === 'exit') process.exit(3);
    if (code === 'hang') return;
    active += 1;
    const overlap = active > 1;
    setTimeout(() => {
      active -= 1;
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'pid=' + process.pid + ' init=' + initialized + ' overlap=' + overlap + ' code=' + code }] } }) + '\\n');
    }, 20);
  }
});
`;

async function fakeClient(options: { idleShutdownMs?: number } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'aside-fake-'));
  const script = path.join(dir, 'fake-aside.cjs');
  await writeFile(script, FAKE_SERVER);
  return new AsideMcpClient({ spawnImpl: () => spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'] }), ...options });
}

test('starts lazily, initializes first, and runs one call at a time', async () => {
  const client = await fakeClient();
  assert.equal(client.running, false);
  const results = await Promise.all([client.repl('a'), client.repl('b'), client.repl('c')]);
  assert.equal(client.starts, 1);
  for (const [index, result] of results.entries()) {
    assert.match(result.text, /init=true/);
    assert.match(result.text, /overlap=false/, 'calls never overlap');
    assert.match(result.text, new RegExp(`code=${'abc'[index]}$`));
  }
  client.stop();
});

test('a process that exits is started again on the next call', async () => {
  const client = await fakeClient();
  const first = await client.repl('one');
  await assert.rejects(client.repl('exit'), (error: unknown) => error instanceof AsideError && error.code === 'aside_off');
  const second = await client.repl('two');
  assert.equal(client.starts, 2);
  assert.notEqual(first.text.match(/pid=(\d+)/)?.[1], second.text.match(/pid=(\d+)/)?.[1]);
  client.stop();
});

test('an idle connection is closed, and a missing CLI is reported as aside_missing', async () => {
  const client = await fakeClient({ idleShutdownMs: 50 });
  await client.repl('x');
  assert.equal(client.running, true);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(client.running, false);

  const missing = new AsideMcpClient({ command: path.join(tmpdir(), 'no-such-aside-cli-for-naru') });
  await assert.rejects(missing.repl('x'), (error: unknown) => error instanceof AsideError && error.code === 'aside_missing');
  missing.stop();
});

test('a call stuck past its own limit restarts the connection, and the calls queued behind it still run', async () => {
  const client = await fakeClient();
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    const stuck = client.repl('hang', 'naru: live view', 100);
    const behind = client.repl('after', 'naru: live view', 1000);
    const started = Date.now();
    await assert.rejects(stuck, (error: unknown) => error instanceof AsideError && error.code === 'aside_timeout');
    const result = await behind;
    assert.match(result.text, /code=after$/);
    assert.ok(Date.now() - started < 1000, 'the queue is freed right after the short limit');
    assert.equal(client.starts, 2, 'a fresh process answered the queued call');
  } finally {
    console.warn = warn;
    client.stop();
  }
});
