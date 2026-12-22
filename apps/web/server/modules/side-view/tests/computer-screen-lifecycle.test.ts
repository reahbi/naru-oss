import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { ComputerScreenStatus } from '@/modules/side-view/computer-screen.service.js';
import {
  SCREEN_HOST_WATCHER,
  ensureScreenHostRunning,
  startScreenHostWithNaru,
  stopScreenHostWithNaru,
  screenShareOn,
  startScreenHost,
  stopScreenHost,
  turnScreenShareOff,
  type ScreenHostDeps,
} from '@/modules/side-view/computer-screen.lifecycle.js';

// naru (docs/specs/computer-screen.md §13): TailRemote starts with naru and stops with naru,
// with no tray icon and no start of its own at sign-in.

const status = (state: ComputerScreenStatus['state'], platform: NodeJS.Platform): ComputerScreenStatus =>
  ({ state, platform, url: null, version: null, needs: [], selfStarts: false });

function fake(platform: 'darwin' | 'win32', options: { running?: boolean; installed?: boolean; choice?: boolean | null; ownsHome?: boolean; answers?: boolean; winMode?: 'host' | 'tray' } = {}) {
  const app = platform === 'darwin' ? '/Applications/TailRemote.app' : 'C:\\Program Files\\TailRemote\\TailRemote.exe';
  let running = options.running ?? false;
  let choice = options.choice === undefined ? null : options.choice;
  const record = { runs: [] as string[], launched: [] as string[], watched: 0, written: [] as boolean[] };
  const deps: ScreenHostDeps = {
    platform,
    arch: platform === 'darwin' ? 'arm64' : 'x64',
    ownsHome: options.ownsHome ?? true,
    status: async () => status(running ? 'ready' : 'stopped', platform),
    run: async (file, args) => {
      record.runs.push([path.basename(file), ...args].join(' '));
      if (file === 'powershell.exe') return { code: 0, out: `${options.winMode ?? 'host'}\n` };
      if (file.endsWith('open') && options.answers !== false) running = true;
      if (file === 'taskkill.exe' || file.endsWith('pkill')) running = false;
      return { code: 0, out: '' };
    },
    launchHidden: (file, args) => {
      record.launched.push([file, ...args].join(' '));
      if (options.answers !== false) running = true;
      return 4242;
    },
    exists: (file) => (options.installed ?? true) && file === app,
    installPaths: [app],
    readChoice: () => choice,
    writeChoice: async (on) => { choice = on; record.written.push(on); },
    watchOwner: () => { record.watched += 1; },
    wait: async () => undefined,
  };
  return { deps, record, isRunning: () => running };
}

test('a Mac starts it through LaunchServices with no window, after marking its login item as done', async () => {
  const mac = fake('darwin');
  assert.equal(await startScreenHost(mac.deps), true);
  assert.deepEqual(mac.record.runs, [
    'defaults write com.reddawn.tailremote ConfiguredLoginItem -bool true',
    'open -g -a /Applications/TailRemote.app --args --headless',
  ]);
  assert.equal(mac.record.watched, 1, 'the watcher that stops it with naru is in place before it starts');

  // Right after [켜기] installed it: its window, once, for the permission buttons.
  const fresh = fake('darwin');
  await startScreenHost(fresh.deps, { showWindow: true });
  assert.equal(fresh.record.runs.at(-1), 'open -a /Applications/TailRemote.app');
});

test('Windows clears its sign-in start, ends a tray copy, and starts the window-less host', async () => {
  const pc = fake('win32');
  assert.equal(await startScreenHost(pc.deps), true);
  assert.deepEqual(pc.record.runs, [
    'reg.exe add HKCU\\Software\\TailRemote /v ConfiguredLoginItem /t REG_DWORD /d 1 /f',
    'reg.exe query HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run /v TailRemote',
    'reg.exe delete HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run /v TailRemote /f',
    'taskkill.exe /IM TailRemote.exe',
    'taskkill.exe /IM TailRemote.exe /F',
  ]);
  assert.deepEqual(pc.record.launched, ['C:\\Program Files\\TailRemote\\TailRemote.exe --host']);
});

test('Windows replaces an already-running tray copy with --host, but leaves an existing --host running', async () => {
  const trayUp = fake('win32', { running: true, winMode: 'tray' });
  assert.equal(await startScreenHost(trayUp.deps), true);
  assert.ok(trayUp.record.runs.includes('taskkill.exe /IM TailRemote.exe'), 'politely closes the tray copy to clear its taskbar icon');
  assert.ok(trayUp.record.runs.includes('taskkill.exe /IM TailRemote.exe /F'));
  assert.deepEqual(trayUp.record.launched, ['C:\\Program Files\\TailRemote\\TailRemote.exe --host']);

  const hostUp = fake('win32', { running: true, winMode: 'host' });
  assert.equal(await startScreenHost(hostUp.deps), true);
  assert.ok(!hostUp.record.runs.some((line) => line.startsWith('taskkill.exe')), 'existing --host stays untouched across restarts');
  assert.deepEqual(hostUp.record.launched, []);
});

test('a program that already answers is taken over as it is; a missing or silent one is reported', async () => {
  const up = fake('darwin', { running: true });
  assert.equal(await startScreenHost(up.deps), true);
  assert.ok(!up.record.runs.some((line) => line.startsWith('open')));
  assert.equal(up.record.watched, 1);

  assert.equal(await startScreenHost(fake('win32', { installed: false }).deps), false);
  assert.equal(await startScreenHost(fake('win32', { answers: false }).deps), false);
});

test('naru looks after it only when sharing is on, and never from a test server', async () => {
  assert.equal(await screenShareOn(fake('darwin', { choice: true }).deps), true);
  assert.equal(await screenShareOn(fake('darwin', { choice: false }).deps), false);
  // Never chosen: a computer that had it installed before this switch keeps it on.
  assert.equal(await screenShareOn(fake('darwin', { choice: null }).deps), true);
  assert.equal(await screenShareOn(fake('darwin', { choice: null, installed: false }).deps), false);
  // A server started with its own HOME (a test server) leaves the real program alone.
  assert.equal(await screenShareOn(fake('darwin', { choice: true, ownsHome: false }).deps), false);
});

test('[Turn off] stops it and keeps it off', async () => {
  const pc = fake('win32', { running: true, choice: true });
  await turnScreenShareOff(pc.deps);
  assert.deepEqual(pc.record.written, [false]);
  assert.equal(pc.isRunning(), false);
  assert.equal(await screenShareOn(pc.deps), false);

  const mac = fake('darwin', { running: true });
  await stopScreenHost(mac.deps);
  assert.deepEqual(mac.record.runs, ['pkill -x TailRemote']);
});

test('the watcher stops it when its naru ends, unless a newer naru took it over', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-screen-watch-'));
  // A stand-in "naru" (a process that ends when told) and a stand-in stop command on PATH.
  const owner = path.join(dir, 'owner');
  const stopped = path.join(dir, 'stopped');
  const bin = path.join(dir, 'bin');
  await fs.mkdir(bin);
  // The watcher calls absolute paths on macOS; run it as if on Windows, where taskkill.exe comes from PATH.
  const taskkill = path.join(bin, 'taskkill.exe');
  writeFileSync(taskkill, `#!/bin/sh\necho "$@" >> "${stopped}"\n`, { mode: 0o755 });

  const runWatch = async (takeOver: boolean) => {
    await fs.rm(stopped, { force: true });
    const naru = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    writeFileSync(owner, String(naru.pid));
    const watcher = spawn(process.execPath, ['-e', SCREEN_HOST_WATCHER, String(naru.pid), owner, 'win32'], {
      stdio: 'ignore',
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    });
    if (takeOver) writeFileSync(owner, '999999');
    naru.kill('SIGKILL');
    await new Promise<void>((resolve) => watcher.on('exit', () => resolve()));
    try { return readFileSync(stopped, 'utf8').trim(); } catch { return ''; }
  };

  assert.equal(await runWatch(false), '/IM TailRemote.exe /F', 'naru was killed, not shut down: the watcher still stops it');
  assert.equal(await runWatch(true), '', 'a newer naru owns it now: left running');
  await fs.rm(dir, { recursive: true, force: true });
});

test('started once with naru, again only when asked for, and never while naru stops', async () => {
  const mac = fake('darwin', { choice: true });
  startScreenHostWithNaru(() => false, mac.deps);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(mac.isRunning(), true, 'naru started: so did the program');

  // It went away (a crash, someone quit it). Nothing on a timer notices; the next question does.
  await stopScreenHost(mac.deps);
  assert.equal(mac.isRunning(), false);
  await ensureScreenHostRunning(mac.deps);
  assert.equal(mac.isRunning(), true);

  // naru is stopping: a question that comes in now starts nothing.
  await stopScreenHostWithNaru(mac.deps);
  assert.equal(mac.isRunning(), false);
  await ensureScreenHostRunning(mac.deps);
  assert.equal(mac.isRunning(), false);

  // Sharing off: nothing is started either.
  const off = fake('darwin', { choice: false });
  startScreenHostWithNaru(() => false, off.deps);
  await ensureScreenHostRunning(off.deps);
  assert.equal(off.isRunning(), false);
});
