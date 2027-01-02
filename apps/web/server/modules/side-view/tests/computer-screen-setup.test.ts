import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { ComputerScreenStatus } from '@/modules/side-view/computer-screen.service.js';
import {
  SCREEN_HOST_DIR,
  SCREEN_HOST_RELEASE,
  SCREEN_HOST_VERSION,
  appendWindowsServiceUserAcl,
  computerScreenSetupState,
  macSignerOk,
  parseWindowsUserSid,
  runScreenSetup,
  openScreenPermissionPane,
  screenPermissionPane,
  settleComputerScreenSetupForTests,
  settleScreenPermissionWatchForTests,
  startComputerScreenSetup,
  windowsInstallScript,
  windowsSignerOk,
  type ScreenSetupDeps,
  type ScreenSetupStep,
} from '@/modules/side-view/computer-screen.setup.js';

// naru (docs/specs/computer-screen.md §9, §11): "화면 공유 켜기" installs TailRemote from the
// file naru ships, only when it is exactly that file and signed by the pinned publisher.

const shipped = (platform: 'darwin' | 'win32') => fs.readFile(path.join(SCREEN_HOST_DIR, SCREEN_HOST_RELEASE[platform]!.file));
const MAC_SIGNED = [
  'Identifier=com.reddawn.tailremote',
  'Authority=Developer ID Application: Red Dawn Digital LLC (SM85ZMALZ9)',
  'Authority=Developer ID Certification Authority',
  'TeamIdentifier=SM85ZMALZ9',
].join('\n');
const WIN_SIGNED = 'Valid\nCN="Shanghai Resu Information Technology Co., Ltd.", O="Shanghai Resu Information Technology Co., Ltd.", L=Shanghai, C=CN\n';

const status = (state: ComputerScreenStatus['state'], platform: NodeJS.Platform): ComputerScreenStatus =>
  ({ state, platform, url: null, version: null, needs: state === 'needs-action' ? ['screen-recording'] : [], selfStarts: false });

type Fake = {
  deps: ScreenSetupDeps;
  runs: string[];
  started: number;
  windows: boolean[];
  chosen: number;
  steps: ScreenSetupStep[];
  read: string[];
};

/** A computer where the program appears once the install command has run and answers once started. */
function fake(platform: 'darwin' | 'win32', overrides: Partial<ScreenSetupDeps> & { signer?: string; started?: boolean } = {}): Fake {
  const app = platform === 'darwin' ? '/Applications/TailRemote.app' : 'C:\\Program Files\\TailRemote\\TailRemote.exe';
  let installed = false;
  let started = false;
  const record: Fake = { runs: [], started: 0, windows: [], chosen: 0, steps: [], read: [], deps: undefined as unknown as ScreenSetupDeps };
  record.deps = {
    platform,
    arch: platform === 'darwin' ? 'arm64' : 'x64',
    status: async () => status(started ? 'needs-action' : installed ? 'stopped' : 'not-installed', platform),
    readBundled: async (file) => {
      record.read.push(file);
      return fs.readFile(path.join(SCREEN_HOST_DIR, file));
    },
    run: async (file, args, options) => {
      const elevated = file === 'powershell.exe' && args.at(-1)?.includes('-Verb RunAs');
      record.runs.push(elevated ? `powershell.exe RunAs ${path.basename(options?.env?.NARU_SCREEN_INSTALL ?? '')}` : [path.basename(file), ...args.slice(0, 2)].join(' '));
      if (file.endsWith('codesign') && args[0] === '-dv') return { code: 0, out: overrides.signer ?? MAC_SIGNED };
      // The elevated batch file installs, then ends the tray copy the setup started.
      if (elevated) { installed = true; return { code: 0, out: '' }; }
      if (file === 'whoami.exe') return { code: 0, out: '"RM\\kim","S-1-5-21-1308426796-16256704-4032449935-1002"\r\n' };
      if (file === 'powershell.exe') return { code: 0, out: overrides.signer ?? WIN_SIGNED };
      if (file.endsWith('ditto')) installed = true;
      return { code: 0, out: '' };
    },
    chooseOn: async () => { record.chosen += 1; },
    startHost: async (showWindow) => { record.started += 1; record.windows.push(showWindow); started = overrides.started ?? true; return started; },
    exists: (file) => installed && file === app,
    installPaths: [app],
    tempDir: () => fs.mkdtemp(path.join(os.tmpdir(), 'naru-screen-test-')),
    wait: async () => undefined,
    onStep: (step) => record.steps.push(step),
    ...overrides,
  };
  return record;
}

test('the files naru ships are the official ones, with their license and source beside them', async () => {
  for (const platform of ['darwin', 'win32'] as const) {
    const release = SCREEN_HOST_RELEASE[platform]!;
    assert.ok(release.file.includes(SCREEN_HOST_VERSION));
    assert.equal(createHash('sha256').update(await shipped(platform)).digest('hex'), release.sha256, release.file);
  }
  const beside = await fs.readdir(SCREEN_HOST_DIR);
  assert.ok(beside.includes('LICENSE') && beside.includes('README.md'));
  assert.ok(beside.includes(`tailremote-${SCREEN_HOST_VERSION}-source.tar.gz`), 'AGPL: the source travels with the program');
  const readme = await fs.readFile(path.join(SCREEN_HOST_DIR, 'README.md'), 'utf8');
  for (const release of Object.values(SCREEN_HOST_RELEASE)) assert.ok(readme.includes(release!.sha256), 'the README lists the same checksums');
});

test('only the pinned publisher passes the signature check', () => {
  assert.equal(macSignerOk(MAC_SIGNED, 'SM85ZMALZ9'), true);
  assert.equal(macSignerOk(MAC_SIGNED.replaceAll('SM85ZMALZ9', 'ABCDE12345'), 'SM85ZMALZ9'), false);
  // An ad-hoc or Mac App Store signature of the same team is not a Developer ID application.
  assert.equal(macSignerOk('TeamIdentifier=SM85ZMALZ9\nAuthority=Apple Development: someone (SM85ZMALZ9)', 'SM85ZMALZ9'), false);
  const signer = SCREEN_HOST_RELEASE.win32!.signer;
  assert.equal(windowsSignerOk(WIN_SIGNED, signer), true);
  assert.equal(windowsSignerOk(WIN_SIGNED.replace('Valid', 'NotSigned'), signer), false);
  assert.equal(windowsSignerOk('Valid\nCN="Someone Else Ltd.", C=US', signer), false);
});

test('a Mac is installed from the verified image and started by its full path', async () => {
  const mac = fake('darwin');
  assert.equal(await runScreenSetup(mac.deps), null);
  assert.deepEqual(mac.steps, ['verify', 'install', 'start']);
  assert.deepEqual(mac.read, ['TailRemote-2.6.2-arm64.dmg']);
  const order = mac.runs.map((line) => line.split(' ')[0]);
  assert.deepEqual(order, ['hdiutil', 'codesign', 'spctl', 'codesign', 'ditto', 'hdiutil']);
  assert.deepEqual([mac.chosen, mac.started], [1, 1], 'the choice is kept, and naru starts it its own way');
  assert.deepEqual(mac.windows, [true], 'just installed: its window once, for the [Grant] buttons');
});

test('Windows runs the signed setup with one permission prompt, configures the on-demand service, then naru starts it', async () => {
  const pc = fake('win32');
  assert.equal(await runScreenSetup(pc.deps), null);
  assert.deepEqual(pc.steps, ['verify', 'install', 'start']);
  assert.deepEqual(pc.runs, [
    'powershell.exe -NoProfile -NonInteractive',
    // Its own start at sign-in is marked as done before its setup ever starts it.
    'reg.exe add HKCU\\Software\\TailRemote',
    'reg.exe query HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    'reg.exe delete HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    'whoami.exe /user /fo',
    'powershell.exe RunAs install.cmd',
  ]);
  assert.deepEqual([pc.chosen, pc.started, pc.windows], [1, 1, [false]]);

  const sid = 'S-1-5-21-1308426796-16256704-4032449935-1002';
  assert.equal(parseWindowsUserSid(`"RM\\kim","${sid}"\r\n`), sid);
  assert.equal(parseWindowsUserSid('invalid; calc.exe'), null);
  const baseSddl = 'D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)S:(AU;FA;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;WD)';
  const withUser = appendWindowsServiceUserAcl(baseSddl, sid);
  assert.equal(
    withUser,
    `D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWRPWPLORC;;;${sid})S:(AU;FA;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;WD)`,
  );
  assert.equal(appendWindowsServiceUserAcl(withUser!, sid), withUser, 'idempotent when ACE already present');
  assert.equal(appendWindowsServiceUserAcl(baseSddl, 'S-1-5-18'), null, 'rejects non-user SIDs');

  const script = windowsInstallScript('TailRemote-2.6.2-windows-x64-setup.exe', sid);
  assert.ok(script.includes('"%~dp0TailRemote-2.6.2-windows-x64-setup.exe" /VERYSILENT --no-remote-unlock'));
  assert.ok(script.includes('start "" /wait "%tr_exe%" --install-service >nul 2>&1'));
  assert.ok(script.includes('sc.exe config TailRemote start= demand >nul 2>&1'));
  assert.ok(script.includes(`(A;;CCLCSWRPWPLORC;;;${sid})`));
  assert.ok(script.includes('sc.exe stop TailRemote >nul 2>&1'));
  // Rejects bad SID strings instead of interpolating them.
  assert.ok(!windowsInstallScript('TailRemote-2.6.2-windows-x64-setup.exe', 'bad;whoami').includes('sdset'));
});

test('a changed or missing file, or a stranger\'s signature, installs nothing', async () => {
  const changed = fake('darwin', { readBundled: async () => Buffer.concat([await shipped('darwin'), Buffer.from('x')]) });
  assert.equal(await runScreenSetup(changed.deps), 'checksum');
  assert.deepEqual(changed.runs, []);

  const missing = fake('win32', { readBundled: async () => { throw new Error('ENOENT'); } });
  assert.equal(await runScreenSetup(missing.deps), 'checksum');
  assert.deepEqual(missing.runs, []);

  const stranger = fake('darwin', { signer: MAC_SIGNED.replaceAll('SM85ZMALZ9', 'ABCDE12345') });
  assert.equal(await runScreenSetup(stranger.deps), 'signature');
  assert.ok(!stranger.runs.some((line) => line.startsWith('ditto')), 'nothing is copied');
  assert.ok(stranger.runs.at(-1)?.startsWith('hdiutil detach'), 'the image is put away again');

  const fakeSetup = fake('win32', { signer: 'Valid\nCN="Someone Else Ltd.", C=US' });
  assert.equal(await runScreenSetup(fakeSetup.deps), 'signature');
  assert.equal(fakeSetup.runs.length, 1, 'the setup file never runs');
});

test('a program that is already there is only started, and a running one is left alone', async () => {
  const stopped = fake('win32');
  stopped.deps.status = (() => {
    let asked = 0;
    return async () => status((asked += 1) > 2 ? 'ready' : 'stopped', 'win32');
  })();
  stopped.deps.exists = () => true;
  assert.equal(await runScreenSetup(stopped.deps), null);
  assert.deepEqual(stopped.read, []);
  assert.equal(stopped.started, 1);

  // Already running: nothing installed, but naru takes it over from now on.
  const up = fake('darwin', { status: async () => status('needs-action', 'darwin') });
  assert.equal(await runScreenSetup(up.deps), null);
  assert.deepEqual([up.read, up.runs, up.steps, up.chosen, up.started], [[], [], [], 1, 1]);
});

test('other computers are refused, and a program that never answers is reported', async () => {
  const linux = fake('darwin', { platform: 'linux' });
  assert.equal(await runScreenSetup(linux.deps), 'platform');
  const silent = fake('darwin', { started: false });
  assert.equal(await runScreenSetup(silent.deps), 'start');
});

test('one setup runs at a time and its failure stays readable', async () => {
  const mac = fake('darwin', { signer: 'TeamIdentifier=NOPE' });
  const { onStep: _onStep, ...deps } = mac.deps;
  assert.equal(startComputerScreenSetup(deps).state, 'working');
  assert.equal(startComputerScreenSetup(deps).state, 'working');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(computerScreenSetupState(), { state: 'failed', step: 'verify', error: 'signature' });
  assert.equal(mac.read.length, 1, 'the second press started nothing');
  await settleComputerScreenSetupForTests();
  assert.equal(computerScreenSetupState().state, 'idle');
});

test('the permission pages are opened on a Mac that still misses one: accessibility, then screen recording', async () => {
  const mac = (needs: ComputerScreenStatus['needs'], state: ComputerScreenStatus['state'] = 'needs-action'): ComputerScreenStatus => ({ state, platform: 'darwin', url: null, version: '2.6.2', needs, selfStarts: false });
  // Screen Recording is only noticed after the program reopens, so it is asked for last.
  assert.match(screenPermissionPane(mac(['screen-recording', 'accessibility'])) ?? '', /Privacy_Accessibility$/);
  assert.match(screenPermissionPane(mac(['screen-recording', 'network'])) ?? '', /Privacy_ScreenCapture$/);
  assert.equal(screenPermissionPane(mac(['network'])), null);
  assert.equal(screenPermissionPane(mac([], 'ready')), null);
  assert.equal(screenPermissionPane({ ...mac(['screen-recording']), platform: 'win32' }), null);

  // One page at a time, each opened once, the next one when the switch before it went on.
  const answers = [
    mac(['screen-recording', 'accessibility']), // asked by the button
    mac(['screen-recording', 'accessibility']), // the watch: opens Accessibility
    mac(['screen-recording', 'accessibility']), // still off: nothing new
    mac(['screen-recording']), // Accessibility went on: opens Screen Recording
    mac(['screen-recording']),
    mac([], 'ready'), // the program reopened: done
  ];
  const opened: string[] = [];
  const deps = {
    status: async () => answers.shift() ?? mac([], 'ready'),
    run: async (file: string, args: string[]) => { opened.push(`${file} ${args[0].split('?')[1]}`); return { code: 0, out: '' }; },
    wait: async () => undefined,
  };
  assert.equal(await openScreenPermissionPane(deps), true);
  await settleScreenPermissionWatchForTests();
  assert.deepEqual(opened, ['/usr/bin/open Privacy_Accessibility', '/usr/bin/open Privacy_ScreenCapture']);

  // Nothing missing: nothing is opened.
  assert.equal(await openScreenPermissionPane({ ...deps, status: async () => mac([], 'ready') }), false);
  assert.equal(opened.length, 2);
});

test('a Mac that was just installed gets the permission page without being asked', async () => {
  await settleComputerScreenSetupForTests();
  const needs: ComputerScreenStatus = { state: 'needs-action', platform: 'darwin', url: null, version: '2.6.2', needs: ['screen-recording', 'accessibility'], selfStarts: false };
  const answers: ComputerScreenStatus[] = [needs, needs, needs, { ...needs, state: 'ready', needs: [] }];
  const ran: string[] = [];
  startComputerScreenSetup({
    platform: 'darwin',
    arch: 'arm64',
    status: async () => answers.shift() ?? { ...needs, state: 'ready', needs: [] },
    readBundled: async () => { throw new Error('not needed: the program is already there'); },
    run: async (file, args) => { ran.push(`${path.basename(file)} ${args[0]}`); return { code: 0, out: '' }; },
    chooseOn: async () => undefined,
    startHost: async () => true,
    exists: () => true,
    installPaths: ['/Applications/TailRemote.app'],
    tempDir: async () => os.tmpdir(),
    wait: async () => undefined,
  });
  assert.equal((await settleComputerScreenSetupForTests()).state, 'idle');
  await new Promise((resolve) => setImmediate(resolve));
  await settleScreenPermissionWatchForTests();
  assert.deepEqual(ran, ['open x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility']);
});
