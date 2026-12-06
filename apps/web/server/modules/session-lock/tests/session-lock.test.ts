import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createSessionLock, describeHolder } from '@/modules/session-lock/index.js';

const withDir = async (fn: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-lock-test-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const alive = new Set([111, 222]);
const isPidAlive = (pid: number) => alive.has(pid);

test('acquire writes a naru lock and release removes it', async () => {
  await withDir(async (dir) => {
    const lock = createSessionLock({ lockDir: dir, pid: 111, isPidAlive });
    assert.deepEqual(await lock.acquire('s-1', 'project-a'), { ok: true });
    const holder = JSON.parse(await readFile(lock.lockPath('s-1'), 'utf8'));
    assert.equal(holder.bridge, 'naru');
    assert.equal(holder.pid, 111);
    assert.deepEqual(await lock.status('s-1'), { locked: false }, 'our own lock is not "locked" for us');
    await lock.release('s-1');
    await assert.rejects(readFile(lock.lockPath('s-1'), 'utf8'));
  });
});

test('a live claude-slack lock blocks acquire and shows as locked', async () => {
  await withDir(async (dir) => {
    const slack = createSessionLock({ lockDir: dir, pid: 222, bridgeName: 'slack', isPidAlive });
    await slack.acquire('s-2', 'C123');
    const naru = createSessionLock({ lockDir: dir, pid: 111, isPidAlive });
    const result = await naru.acquire('s-2');
    assert.equal(result.ok, false);
    const state = await naru.status('s-2');
    assert.equal(state.locked, true);
    assert.equal(describeHolder(state), 'claude-slack');
    await naru.release('s-2');
    assert.equal((await naru.status('s-2')).locked, true, 'release never removes another bridge\'s lock');
  });
});

test('a lock left by a dead process is reclaimed', async () => {
  await withDir(async (dir) => {
    await writeFile(path.join(dir, 's-3.lock'), JSON.stringify({ bridge: 'slack', pid: 999, at: 'x' }));
    const naru = createSessionLock({ lockDir: dir, pid: 111, isPidAlive });
    assert.equal((await naru.status('s-3')).locked, false);
    assert.deepEqual(await naru.acquire('s-3'), { ok: true });
    assert.equal(JSON.parse(await readFile(naru.lockPath('s-3'), 'utf8')).bridge, 'naru');
  });
});

test('a busy turn in a peer inflight file blocks the session', async () => {
  await withDir(async (dir) => {
    const statePath = path.join(dir, 'claude-discord', 'inflight.json');
    await mkdir(path.dirname(statePath), { recursive: true });
    await writeFile(statePath, JSON.stringify({ turns: { t: { threadId: 's-4', lifecyclePhase: 'running', updatedAt: new Date().toISOString() } } }));
    const naru = createSessionLock({ lockDir: dir, pid: 111, isPidAlive, peerStatePaths: [statePath] });
    const state = await naru.status('s-4');
    assert.equal(state.locked, true);
    assert.equal(describeHolder(state), 'claude-discord');
    assert.equal((await naru.acquire('s-4')).ok, false);
    assert.equal((await naru.status('other')).locked, false);
  });
});

test('no session id is never locked', async () => {
  const naru = createSessionLock({ lockDir: '/nonexistent', pid: 111, isPidAlive });
  assert.deepEqual(await naru.acquire(null), { ok: true });
  assert.deepEqual(await naru.status(undefined), { locked: false });
});

test('the lock stays while another turn of this process still holds the session', async () => {
  await withDir(async (dir) => {
    const lock = createSessionLock({ lockDir: dir, pid: 111, isPidAlive });
    await lock.acquire('s-5');
    await lock.acquire('s-5'); // a newer turn supersedes the held one
    await lock.release('s-5'); // the older run winds down
    assert.equal(JSON.parse(await readFile(lock.lockPath('s-5'), 'utf8')).bridge, 'naru');
    await lock.release('s-5');
    await assert.rejects(readFile(lock.lockPath('s-5'), 'utf8'));
  });
});

test('refreshing our own lock never fails the turn (Windows EPERM on a file being deleted)', async () => {
  const ours = JSON.stringify({ bridge: 'naru', pid: 111, conversationKey: null, at: new Date().toISOString() });
  const eexist = Object.assign(new Error('exists'), { code: 'EEXIST' });
  const eperm = Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
  const lock = createSessionLock({
    lockDir: '/locks', pid: 111, isPidAlive,
    fs: {
      mkdir: async () => undefined,
      open: async () => { throw eexist; },
      readFile: async () => ours,
      writeFile: async () => { throw eperm; },
      unlink: async () => undefined,
    } as never,
  });
  assert.deepEqual(await lock.acquire('s-eperm'), { ok: true });
});
