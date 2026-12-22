import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createNaruUpdate } from '@/modules/naru-update/naru-update.service.js';

// A hub clone with origin/main two commits ahead of an older clone, as on the
// Mac hub and a Windows computer that has not been updated yet.
const SCRIPT = path.resolve(process.cwd(), '..', '..', 'scripts', 'naru-update.mjs');
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const commit = (cwd: string, file: string, text: string) => {
  fs.writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-update-'));
  const hub = path.join(root, 'hub');
  fs.mkdirSync(hub);
  git(hub, 'init', '-q', '-b', 'main');
  const first = commit(hub, 'a.txt', '1');
  const other = path.join(root, 'other');
  git(root, 'clone', '-q', hub, other);
  commit(hub, 'a.txt', '2');
  const latest = commit(hub, 'b.txt', '3');
  // The hub's own fetch result: origin/main = its main.
  git(hub, 'update-ref', 'refs/remotes/origin/main', latest);
  // The updater script lives in the clone it updates.
  fs.mkdirSync(path.join(other, 'scripts'));
  fs.copyFileSync(SCRIPT, path.join(other, 'scripts', 'naru-update.mjs'));
  return { root, hub, other, first, latest };
}

test('naru update: versions are commits, compared with origin/main', async () => {
  const { root, hub, first, latest } = setup();
  try {
    const update = createNaruUpdate({ repo: hub, dataDir: path.join(root, 'data') });
    const version = await update.version();
    assert.equal(version.commit, latest);
    assert.equal(version.runningCommit, latest);
    assert.equal(version.restartNeeded, false);
    assert.equal(version.dirty, false);
    assert.equal(version.update, null);
    assert.deepEqual(await update.compare(first), { behind: 2, ahead: 0 });
    assert.deepEqual(await update.compare(latest), { behind: 0, ahead: 0 });
    assert.deepEqual(await update.compare('0123456789abcdef0123456789abcdef01234567'), { behind: null, ahead: null }, 'a commit the hub does not have');
    assert.equal(await update.bundleSince(latest), null, 'nothing to send');
    const { target } = await update.target();
    assert.equal(target?.commit, latest);
    // A new commit on disk that this process has not restarted into.
    commit(hub, 'c.txt', '4');
    assert.equal((await update.version()).restartNeeded, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('naru update: the bundle from the hub fast-forwards the other clone', async () => {
  const { root, hub, other, first, latest } = setup();
  try {
    const update = createNaruUpdate({ repo: hub, dataDir: path.join(root, 'data') });
    const bundle = await update.bundleSince(first);
    assert.ok(bundle && fs.existsSync(bundle));
    const data = path.join(root, 'other-data');
    execFileSync(process.execPath, [path.join(other, 'scripts', 'naru-update.mjs'), '--bundle', bundle as string, '--code-only'], { env: { ...process.env, NARU_UPDATE_DATA_DIR: data }, stdio: 'pipe' });
    fs.rmSync(bundle as string, { force: true });
    assert.equal(git(other, 'rev-parse', 'HEAD'), latest);
    const state = JSON.parse(fs.readFileSync(path.join(data, 'naru-update.json'), 'utf8'));
    assert.equal(state.state, 'done');
    assert.equal(state.from, first);
    assert.equal(state.to, latest);
    // The other clone cannot reach GitHub: what the hub sent becomes its latest, so its own page
    // says "up to date" instead of "Latest: <old> · n commits ahead of origin" (RM, 2026-11-04).
    assert.equal(git(other, 'rev-parse', 'refs/remotes/origin/main'), latest);
    const there = createNaruUpdate({ repo: other, dataDir: data });
    assert.equal((await there.target()).target?.commit, latest);
    assert.deepEqual(await there.compare(latest), { behind: 0, ahead: 0 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('naru update: a clone updated by an older script still counts the bundle it got as the latest', async () => {
  const { root, other, first, latest } = setup();
  try {
    // What the updater before 2026-11-04 left behind: HEAD and refs/naru/update at the hub's tip,
    // origin/main where the clone was made.
    git(other, 'fetch', '-q', path.join(root, 'hub'), `+refs/heads/main:refs/naru/update`);
    git(other, 'merge', '--ff-only', '-q', 'refs/naru/update');
    assert.equal(git(other, 'rev-parse', 'refs/remotes/origin/main'), first);
    const there = createNaruUpdate({ repo: other, dataDir: path.join(root, 'other-data') });
    assert.equal((await there.target()).target?.commit, latest);
    assert.deepEqual(await there.compare(latest), { behind: 0, ahead: 0 });
    assert.deepEqual(await there.compare(first), { behind: 2, ahead: 0 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('naru update: a clone with its own commits is not touched', async () => {
  const { root, hub, other, first } = setup();
  try {
    const own = commit(other, 'mine.txt', 'local work');
    const update = createNaruUpdate({ repo: hub, dataDir: path.join(root, 'data') });
    const bundle = await update.bundleSince(first);
    const data = path.join(root, 'other-data');
    assert.throws(() => execFileSync(process.execPath, [path.join(other, 'scripts', 'naru-update.mjs'), '--bundle', bundle as string, '--code-only'], { env: { ...process.env, NARU_UPDATE_DATA_DIR: data }, stdio: 'pipe' }));
    fs.rmSync(bundle as string, { force: true });
    assert.equal(git(other, 'rev-parse', 'HEAD'), own);
    const state = JSON.parse(fs.readFileSync(path.join(data, 'naru-update.json'), 'utf8'));
    assert.equal(state.state, 'failed');
    assert.match(state.error, /update it by hand/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('naru update: a run whose process is gone shows as failed, one that restarted into its commit as done', async () => {
  const { root, hub, latest } = setup();
  try {
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    const update = createNaruUpdate({ repo: hub, dataDir: data });
    await update.version();
    fs.writeFileSync(path.join(data, 'naru-update.json'), JSON.stringify({ state: 'running', step: 'build', pid: 999_999_9 }));
    assert.equal(update.readRun()?.state, 'failed');
    assert.equal(update.isBusy(), false);
    fs.writeFileSync(path.join(data, 'naru-update.json'), JSON.stringify({ state: 'restarting', step: 'restart', pid: 999_999_9, to: latest }));
    assert.equal(update.readRun()?.state, 'done');
    fs.writeFileSync(path.join(data, 'naru-update.json'), JSON.stringify({ state: 'running', step: 'build', pid: process.pid }));
    assert.equal(update.isBusy(), true);
    assert.throws(() => update.start({ ref: 'HEAD', token: 't' }), /already running/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// The updater against a fake server: answers /api/computer/status from a list, last answer repeats.
async function runWaitOnly(root: string, other: string, answers: Array<number | { runningSessions: number; pendingApprovals: number }>, extraEnv: Record<string, string> = {}) {
  const http = await import('node:http');
  let index = 0;
  const server = http.createServer((request, response) => {
    const answer = answers[Math.min(index, answers.length - 1)];
    index += 1;
    if (typeof answer === 'number') {
      response.writeHead(answer, { 'content-type': 'application/json' }).end('{"error":"no"}');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const data = path.join(root, 'wait-data');
  const { spawn } = await import('node:child_process');
  const code = await new Promise<number | null>((resolve) => {
    const child = spawn(process.execPath, [path.join(other, 'scripts', 'naru-update.mjs'), '--ref', 'HEAD', '--wait-only'], {
      env: { ...process.env, NARU_UPDATE_DATA_DIR: data, NARU_UPDATE_TOKEN: 't', SERVER_PORT: String(port), NARU_UPDATE_WAIT_POLL_MS: '20', ...extraEnv },
      stdio: 'ignore',
    });
    child.on('exit', resolve);
  });
  server.close();
  return { code, polls: index, state: JSON.parse(fs.readFileSync(path.join(data, 'naru-update.json'), 'utf8')) };
}

test('naru update: the restart waits for running turns to end, and a refused answer is not "nothing runs"', async () => {
  const { root, other } = setup();
  try {
    const busy = { runningSessions: 2, pendingApprovals: 0 };
    const { code, polls, state } = await runWaitOnly(root, other, [busy, busy, 401, 401, { runningSessions: 0, pendingApprovals: 1 }, { runningSessions: 0, pendingApprovals: 0 }]);
    assert.equal(code, 0);
    assert.equal(state.state, 'done');
    assert.equal(polls, 6);
    const lines = state.log.join('\n');
    assert.match(lines, /waiting: 2 running, 0 waiting for approval/);
    assert.match(lines, /cannot read the running turns \(HTTP 401\)/);
    assert.match(lines, /waiting: 0 running, 1 waiting for approval/);
    // Each change is logged once, not every poll.
    assert.equal(state.log.filter((line: string) => line.includes('2 running')).length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('naru update: a turn that never ends fails only at the backstop, without restarting', async () => {
  const { root, other } = setup();
  try {
    const { code, state } = await runWaitOnly(root, other, [401], { NARU_UPDATE_WAIT_MIN: '0.005' });
    assert.equal(code, 1);
    assert.equal(state.state, 'failed');
    assert.match(state.error, /press Update again/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('naru update: a run that only waits for turns does not block a newer update, which replaces it', async () => {
  const { root, other } = setup();
  const { spawn } = await import('node:child_process');
  const waiter = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  try {
    const data = path.join(root, 'other-data');
    fs.mkdirSync(data);
    // Port 9: nothing listens, so the new run treats the server as down and does not wait on this Mac's naru.
    const update = createNaruUpdate({ repo: other, dataDir: data, port: 9 });
    fs.writeFileSync(path.join(data, 'naru-update.json'), JSON.stringify({ state: 'running', step: 'waiting', pid: waiter.pid }));
    assert.equal(update.isBusy(), false);
    const gone = new Promise((resolve) => waiter.on('exit', resolve));
    update.start({ ref: 'HEAD', token: 't' });
    await gone;
    assert.notEqual(JSON.parse(fs.readFileSync(path.join(data, 'naru-update.json'), 'utf8')).pid, waiter.pid);
  } finally {
    waiter.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('naru update: Linux restart uses user/system systemd and falls back safely', async () => {
  const { pathToFileURL } = await import('node:url');
  const { restartLinux } = await import(pathToFileURL(SCRIPT).href) as {
    restartLinux: (options: Record<string, unknown>) => string;
  };

  // 1. user systemd active -> systemctl --user restart --no-block
  {
    const calls: string[] = [];
    const logs: string[] = [];
    const outcome = restartLinux({
      unit: 'naru',
      uid: 1001,
      serverPid: 4242,
      env: {},
      spawn: (cmd: string, args: string[]) => {
        calls.push(`${cmd} ${args.join(' ')}`);
        return { status: 0, stdout: '', stderr: '' };
      },
      onLog: (line: string) => logs.push(line),
    });
    assert.equal(outcome, 'ok');
    assert.deepEqual(calls, ['systemctl --user is-active --quiet naru', 'systemctl --user restart --no-block naru']);
    assert.deepEqual(logs, ['restart: systemd --user naru']);
  }

  // 2. system systemd active (non-root, Oracle Linux) -> sudo -n systemctl restart --no-block
  {
    const calls: string[] = [];
    const outcome = restartLinux({
      unit: 'naru',
      uid: 1001,
      serverPid: 4242,
      env: {},
      spawn: (cmd: string, args: string[]) => {
        calls.push(`${cmd} ${args.join(' ')}`);
        if (args[0] === '--user') return { status: 1, stdout: '', stderr: '' };
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    assert.equal(outcome, 'ok');
    assert.deepEqual(calls, [
      'systemctl --user is-active --quiet naru',
      'systemctl is-active --quiet naru',
      'sudo -n systemctl restart --no-block naru',
    ]);
  }

  // 3. system systemd active (root) -> systemctl restart --no-block without sudo
  {
    const calls: string[] = [];
    const outcome = restartLinux({
      unit: 'naru',
      uid: 0,
      serverPid: 4242,
      env: {},
      spawn: (cmd: string, args: string[]) => {
        calls.push(`${cmd} ${args.join(' ')}`);
        if (args[0] === '--user') return { status: 1, stdout: '', stderr: '' };
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    assert.equal(outcome, 'ok');
    assert.equal(calls.at(-1), 'systemctl restart --no-block naru');
  }

  // 4. systemd stops this cgroup mid-restart (SIGTERM) -> keep state='restarting' instead of failing
  {
    let failed = false;
    const outcome = restartLinux({
      unit: 'naru',
      uid: 1001,
      serverPid: 4242,
      env: {},
      spawn: (_cmd: string, args: string[]) => {
        if (args[0] === '--user') return { status: 1 };
        if (args[0] === 'is-active') return { status: 0 };
        return { status: null, signal: 'SIGTERM', stdout: '', stderr: '' };
      },
      onFail: () => { failed = true; return 'failed'; },
    });
    assert.equal(outcome, 'signaled');
    assert.equal(failed, false);
  }

  // 5. sudo -n denied on system service -> fall back to SIGTERM on server PID so Restart=always restarts it
  {
    const killed: Array<[number, string]> = [];
    const outcome = restartLinux({
      unit: 'naru',
      uid: 1001,
      serverPid: 4242,
      env: { INVOCATION_ID: 'abc' },
      isAlive: (pid: number) => pid === 4242,
      kill: (pid: number, signal: string) => killed.push([pid, signal]),
      spawn: (cmd: string, args: string[]) => {
        if (args[0] === '--user') return { status: 1 };
        if (cmd === 'systemctl' && args[0] === 'is-active') return { status: 0 };
        return { status: 1, stdout: '', stderr: 'sudo: a password is required' };
      },
    });
    assert.equal(outcome, 'ok');
    assert.deepEqual(killed, [[4242, 'SIGTERM']]);
  }

  // 6. no systemd unit and no supervisor -> fail cleanly
  {
    let error = '';
    restartLinux({
      unit: 'naru',
      uid: 1001,
      serverPid: 4242,
      env: {},
      isAlive: () => false,
      spawn: () => ({ status: 1 }),
      onFail: (message: string) => { error = message; return 'failed'; },
    });
    assert.match(error, /systemd unit \(naru\)/);
  }
});

// 2026-12-18: the packages are installed whenever they were not installed from this lock,
// not only when the lock changed between the old and new commit.
test('naru update: installed packages are checked against package-lock.json', async () => {
  const { pathToFileURL } = await import('node:url');
  const { depsMatchLock, writeDepsStamp } = await import(pathToFileURL(SCRIPT).href) as {
    depsMatchLock: (webDir: string) => boolean;
    writeDepsStamp: (webDir: string) => void;
  };
  const web = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-deps-'));
  try {
    assert.equal(depsMatchLock(web), true, 'no lock: nothing to compare');
    fs.writeFileSync(path.join(web, 'package-lock.json'), '{"v":1}');
    fs.mkdirSync(path.join(web, 'node_modules'));
    assert.equal(depsMatchLock(web), false, 'never stamped: install once');
    writeDepsStamp(web);
    assert.equal(depsMatchLock(web), true, 'installed from this lock');
    fs.writeFileSync(path.join(web, 'package-lock.json'), '{"v":2}');
    assert.equal(depsMatchLock(web), false, 'the lock moved on (a merge made before the update)');
  } finally {
    fs.rmSync(web, { recursive: true, force: true });
  }
});

// 2026-12-22: on Windows Start-Process conhost.exe --headless writes conhost's PID (the child's
// ppid) into naru-update.json before the script starts; the script must not lock itself out.
test('naru update: does not lock itself out on its own parent wrapper PID or matching runId', async () => {
  const { root, other } = setup();
  const { spawn, spawnSync } = await import('node:child_process');
  const otherProc = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  try {
    const data = path.join(root, 'lock-data');
    const stateFile = path.join(data, 'naru-update.json');
    fs.mkdirSync(data, { recursive: true });

    // 1. State file holds our PID (= child's ppid, simulating Windows conhost.exe wrapper).
    fs.writeFileSync(stateFile, JSON.stringify({ state: 'running', step: 'start', pid: process.pid, startedAt: new Date().toISOString(), log: [] }));
    const ppidRun = spawnSync(process.execPath, [SCRIPT, '--ref', 'HEAD', '--code-only'], {
      cwd: other,
      env: { ...process.env, NARU_UPDATE_DATA_DIR: data },
      encoding: 'utf8',
    });
    assert.equal(ppidRun.status, 0, ppidRun.stderr);
    assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).state, 'done');

    // 2. State file holds an unrelated live PID, but shares the same runId.
    fs.writeFileSync(stateFile, JSON.stringify({ state: 'running', step: 'start', pid: otherProc.pid, runId: 'run-same', startedAt: new Date().toISOString(), log: [] }));
    const runIdRun = spawnSync(process.execPath, [SCRIPT, '--ref', 'HEAD', '--code-only'], {
      cwd: other,
      env: { ...process.env, NARU_UPDATE_DATA_DIR: data, NARU_UPDATE_RUN_ID: 'run-same' },
      encoding: 'utf8',
    });
    assert.equal(runIdRun.status, 0, runIdRun.stderr);
    const afterSame = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(afterSame.state, 'done');
    assert.equal(afterSame.runId, 'run-same');

    // 3. State file holds an unrelated live PID and a different runId -> still blocked with exit 3.
    fs.writeFileSync(stateFile, JSON.stringify({ state: 'running', step: 'code', pid: otherProc.pid, runId: 'run-other', startedAt: new Date().toISOString(), log: [] }));
    const blocked = spawnSync(process.execPath, [SCRIPT, '--ref', 'HEAD', '--code-only'], {
      cwd: other,
      env: { ...process.env, NARU_UPDATE_DATA_DIR: data, NARU_UPDATE_RUN_ID: 'run-new' },
      encoding: 'utf8',
    });
    assert.equal(blocked.status, 3);
    assert.match(blocked.stderr, /another update is running/);
  } finally {
    otherProc.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
