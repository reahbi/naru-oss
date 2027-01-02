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
  parseWindowsServiceState,
  startScreenHostWithNaru,
  stopScreenHostWithNaru,
  screenShareOn,
  startScreenHost,
  stopScreenHost,
  turnScreenShareOff,
  type ScreenHostDeps,
  type WindowsServiceState,
} from '@/modules/side-view/computer-screen.lifecycle.js';

// naru (docs/specs/computer-screen.md §13, §16): TailRemote starts with naru and stops with naru,
// with no tray icon and no start of its own at sign-in. On Windows, prefers the manual-start
// SYSTEM service (`TailRemote`) when installed so elevated apps/UAC/lock screen respond.

const status = (state: ComputerScreenStatus['state'], platform: NodeJS.Platform): ComputerScreenStatus =>
  ({ state, platform, url: null, version: null, needs: [], selfStarts: false });

function scQueryOut(state: WindowsServiceState): { code: number; out: string } {
  if (state === 'absent') return { code: 1060, out: '[SC] EnumQueryServicesStatus:OpenService FAILED 1060' };
  if (state === 'running') return { code: 0, out: '        STATE              : 4  RUNNING' };
  if (state === 'stopping') return { code: 0, out: '        STATE              : 3  STOP_PENDING' };
  return { code: 0, out: '        STATE              : 1  STOPPED' };
}

function fake(
  platform: 'darwin' | 'win32',
  options: {
    running?: boolean;
    installed?: boolean;
    choice?: boolean | null;
    ownsHome?: boolean;
    answers?: boolean;
    winMode?: 'host' | 'tray';
    serviceState?: WindowsServiceState;
    serviceStartCode?: number;
  } = {},
) {
  const app = platform === 'darwin' ? '/Applications/TailRemote.app' : 'C:\\Program Files\\TailRemote\\TailRemote.exe';
  let running = options.running ?? false;
  let choice = options.choice === undefined ? null : options.choice;
  let svcState: WindowsServiceState = options.serviceState ?? 'absent';
  const record = { runs: [] as string[], launched: [] as string[], watched: 0, written: [] as boolean[] };
  const deps: ScreenHostDeps = {
    platform,
    arch: platform === 'darwin' ? 'arm64' : 'x64',
    ownsHome: options.ownsHome ?? true,
    status: async () => status(running ? 'ready' : 'stopped', platform),
    run: async (file, args) => {
      record.runs.push([path.basename(file), ...args].join(' '));
      if (file === 'sc.exe') {
        if (args[0] === 'query') return scQueryOut(svcState);
        if (args[0] === 'start') {
          const code = options.serviceStartCode ?? 0;
          if (code === 0 || code === 1056) {
            svcState = 'running';
            if (options.answers !== false) running = true;
          }
          return { code, out: '' };
        }
        if (args[0] === 'stop') {
          if (svcState !== 'absent') svcState = 'stopped';
          running = false;
          return { code: 0, out: '' };
        }
      }
      if (file === 'powershell.exe') return { code: 0, out: `${options.winMode ?? 'host'}\n` };
      if (file.endsWith('open') && options.answers !== false) running = true;
      if (file === 'taskkill.exe') {
        if (svcState !== 'running') running = false;
      }
      if (file.endsWith('pkill')) running = false;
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
  return { deps, record, isRunning: () => running, serviceState: () => svcState };
}

test('parses sc.exe query state across English and Korean Windows output', () => {
  assert.equal(parseWindowsServiceState(1060, 'FAILED 1060'), 'absent');
  assert.equal(parseWindowsServiceState(0, ''), 'absent');
  assert.equal(parseWindowsServiceState(0, '        STATE              : 4  RUNNING'), 'running');
  assert.equal(parseWindowsServiceState(0, '        상태               : 4  RUNNING'), 'running');
  assert.equal(parseWindowsServiceState(0, '        상태               : 2  START_PENDING'), 'running');
  assert.equal(parseWindowsServiceState(0, '        상태               : 3  STOP_PENDING'), 'stopping');
  assert.equal(parseWindowsServiceState(0, '        상태               : 1  STOPPED'), 'stopped');
});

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

test('Windows without service clears sign-in start, ends a tray copy, and starts the window-less host', async () => {
  const pc = fake('win32');
  assert.equal(await startScreenHost(pc.deps), true);
  assert.deepEqual(pc.record.runs, [
    'reg.exe add HKCU\\Software\\TailRemote /v ConfiguredLoginItem /t REG_DWORD /d 1 /f',
    'reg.exe query HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run /v TailRemote',
    'reg.exe delete HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run /v TailRemote /f',
    'sc.exe query TailRemote',
    'taskkill.exe /IM TailRemote.exe',
    'taskkill.exe /IM TailRemote.exe /F',
  ]);
  assert.deepEqual(pc.record.launched, ['C:\\Program Files\\TailRemote\\TailRemote.exe --host']);
});

test('Windows with TailRemote service starts and stops it via SCM without launching a user-mode copy', async () => {
  const pc = fake('win32', { serviceState: 'stopped' });
  assert.equal(await startScreenHost(pc.deps), true);
  assert.ok(pc.record.runs.includes('sc.exe start TailRemote'));
  assert.deepEqual(pc.record.launched, []);
  assert.equal(pc.serviceState(), 'running');

  // Already running service: leaves it running untouched across restarts.
  const runningSvc = fake('win32', { running: true, serviceState: 'running', winMode: 'host' });
  assert.equal(await startScreenHost(runningSvc.deps), true);
  assert.ok(!runningSvc.record.runs.some((line) => line.startsWith('sc.exe start') || line.startsWith('taskkill.exe')));
  assert.deepEqual(runningSvc.record.launched, []);

  // Service running + stray user tray copy: closes only the user tray copy politely, keeps service running.
  const svcWithTray = fake('win32', { running: true, serviceState: 'running', winMode: 'tray' });
  assert.equal(await startScreenHost(svcWithTray.deps), true);
  assert.ok(svcWithTray.record.runs.includes('taskkill.exe /IM TailRemote.exe'));
  assert.ok(!svcWithTray.record.runs.includes('sc.exe stop TailRemote'));
  assert.equal(svcWithTray.serviceState(), 'running');

  // Stopping stops the service cleanly.
  await stopScreenHost(pc.deps);
  assert.ok(pc.record.runs.includes('sc.exe stop TailRemote'));
  assert.equal(pc.serviceState(), 'stopped');
  assert.equal(pc.isRunning(), false);

  // If sc start is refused (e.g. missing user DACL), falls back to user-mode --host.
  const denied = fake('win32', { serviceState: 'stopped', serviceStartCode: 5 });
  assert.equal(await startScreenHost(denied.deps), true);
  assert.ok(denied.record.runs.includes('sc.exe start TailRemote'));
  assert.deepEqual(denied.record.launched, ['C:\\Program Files\\TailRemote\\TailRemote.exe --host']);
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
  const pc = fake('win32', { running: true, choice: true, serviceState: 'running' });
  await turnScreenShareOff(pc.deps);
  assert.deepEqual(pc.record.written, [false]);
  assert.equal(pc.serviceState(), 'stopped');
  assert.equal(pc.isRunning(), false);
  assert.equal(await screenShareOn(pc.deps), false);

  const mac = fake('darwin', { running: true });
  await stopScreenHost(mac.deps);
  assert.deepEqual(mac.record.runs, ['pkill -x TailRemote']);
});

test('the watcher stops it when its naru ends, unless a newer naru took it over', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-screen-watch-'));
  // A stand-in "naru" (a process that ends when told) and stand-in stop commands on PATH.
  const owner = path.join(dir, 'owner');
  const stopped = path.join(dir, 'stopped');
  const bin = path.join(dir, 'bin');
  await fs.mkdir(bin);
  const sc = path.join(bin, 'sc.exe');
  writeFileSync(sc, `#!/bin/sh\necho "sc:$@" >> "${stopped}"\n`, { mode: 0o755 });
  const taskkill = path.join(bin, 'taskkill.exe');
  writeFileSync(taskkill, `#!/bin/sh\necho "taskkill:$@" >> "${stopped}"\n`, { mode: 0o755 });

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

  assert.equal(
    await runWatch(false),
    'sc:stop TailRemote\ntaskkill:/IM TailRemote.exe /F',
    'naru was killed, not shut down: the watcher stops both the Windows service and any user copy',
  );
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
