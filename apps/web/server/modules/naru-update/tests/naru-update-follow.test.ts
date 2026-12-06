import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createUpdateFollower, FOLLOW_KEY } from '@/modules/naru-update/naru-update.follow.js';
import { createNaruUpdate, type NaruVersion } from '@/modules/naru-update/naru-update.service.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const commit = (cwd: string, file: string, text: string) => {
  fs.writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

type Remote = { id: string; name: string; origin: string; version: Partial<NaruVersion> | null; applyStatus?: number };

/** A hub clone (origin/main = latest) and fake other computers that answer from `version`. */
function setup(remotes: Remote[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-follow-'));
  const hub = path.join(root, 'hub');
  fs.mkdirSync(hub);
  git(hub, 'init', '-q', '-b', 'main');
  const first = commit(hub, 'a.txt', '1');
  const latest = commit(hub, 'b.txt', '2');
  git(hub, 'update-ref', 'refs/remotes/origin/main', latest);
  const store = new Map<string, string>();
  const applied: Array<{ id: string; bytes: number }> = [];
  const update = createNaruUpdate({ repo: hub, dataDir: path.join(root, 'data') });
  const follower = createUpdateFollower({
    update,
    store: { get: (key) => store.get(key) ?? null, set: (key, value) => void store.set(key, value) },
    remoteComputers: () => remotes,
    remoteJson: async <T,>(computer: { id: string }) => {
      const remote = remotes.find((item) => item.id === computer.id)!;
      if (!remote.version) throw new Error('The operation was aborted due to timeout');
      return { runningCommit: remote.version.commit, restartNeeded: false, dirty: false, update: null, date: '', subject: '', ...remote.version } as T;
    },
    remoteRequest: async (computer, _path, init) => {
      const remote = remotes.find((item) => item.id === computer.id)!;
      applied.push({ id: computer.id, bytes: (init.body as Uint8Array | Buffer).length });
      return new Response(JSON.stringify(remote.applyStatus && remote.applyStatus >= 400 ? { error: 'boom' } : { started: true }), { status: remote.applyStatus ?? 202 });
    },
    log: () => undefined,
  });
  return { root, first, latest, store, applied, follower };
}

test('update follower: nothing happens until the user has pressed Update', async () => {
  const remotes: Remote[] = [{ id: 'win', name: 'Windows', origin: 'https://win', version: null }];
  const { root, first, follower, applied } = setup(remotes);
  try {
    remotes[0].version = { commit: first };
    assert.deepEqual(await follower.tick(), []);
    assert.equal(applied.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('update follower: a computer that was off when the user pressed Update catches up once it answers', async () => {
  const remotes: Remote[] = [
    { id: 'laptop', name: 'MacBook', origin: 'https://laptop', version: null },
    { id: 'win', name: 'Windows', origin: 'https://win', version: null },
  ];
  const { root, first, latest, store, follower, applied } = setup(remotes);
  try {
    remotes[1].version = { commit: latest };
    await follower.remember();
    assert.equal(store.get(FOLLOW_KEY), latest);
    // Asleep: skipped quietly. The one already there: left alone.
    assert.deepEqual(await follower.tick(), []);
    // It wakes up on the old commit.
    remotes[0].version = { commit: first };
    assert.deepEqual(await follower.tick(), ['laptop']);
    assert.equal(applied.length, 1);
    assert.ok(applied[0].bytes > 0, 'the missing commits go as a bundle');
    // Its update is under way: not sent twice.
    remotes[0].version = { commit: first, update: { state: 'running', step: 'waiting' } };
    assert.deepEqual(await follower.tick(), []);
    // Done.
    remotes[0].version = { commit: latest };
    assert.deepEqual(await follower.tick(), []);
    assert.equal(applied.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('update follower: an update that stopped before its restart is finished; a computer with its own commits is not touched', async () => {
  const remotes: Remote[] = [
    { id: 'rm', name: 'RM', origin: 'https://rm', version: null },
    { id: 'dev', name: 'Dev', origin: 'https://dev', version: null },
  ];
  const { root, first, latest, follower, applied } = setup(remotes);
  try {
    await follower.remember();
    remotes[0].version = { commit: latest, runningCommit: first, restartNeeded: true, update: { state: 'failed', step: 'waiting', from: first, to: latest } };
    remotes[1].version = { commit: 'f'.repeat(40) };
    assert.deepEqual(await follower.tick(), ['rm']);
    assert.deepEqual(applied, [{ id: 'rm', bytes: 0 }], 'only a restart: no bundle');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('update follower: a catch-up that keeps failing stops after three tries until the next press', async () => {
  const remotes: Remote[] = [{ id: 'win', name: 'Windows', origin: 'https://win', version: null, applyStatus: 500 }];
  const { root, first, follower, applied } = setup(remotes);
  try {
    remotes[0].version = { commit: first };
    await follower.remember();
    for (let i = 0; i < 5; i += 1) await follower.tick();
    assert.equal(applied.length, 3);
    await follower.remember();
    await follower.tick();
    assert.equal(applied.length, 4);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
