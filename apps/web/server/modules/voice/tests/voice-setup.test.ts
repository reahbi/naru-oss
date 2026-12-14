import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { classifyFailure, createVoiceSetup, dictationPlan } from '../voice-setup.js';

type FakeChild = EventEmitter & { stdout: PassThrough; stderr: PassThrough };

function fakeSpawner() {
  const calls: { command: string; args: string[] }[] = [];
  let child: FakeChild | null = null;
  const spawn = (command: string, args: string[]) => {
    calls.push({ command, args });
    child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    return child as never;
  };
  return { spawn, calls, child: () => child as FakeChild };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('a Mac with Apple silicon installs Cohere, Windows installs whisper, others cannot install', () => {
  const mac = dictationPlan('/repo', 'darwin', true, {});
  assert.equal(mac?.engine, 'cohere');
  assert.deepEqual(mac?.args('ko'), ['/repo/scripts/naru-voice-launchd.sh', 'install-dictation']);

  const windows = dictationPlan('/repo', 'win32', false, { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' });
  assert.equal(windows?.engine, 'whisper');
  assert.ok(windows?.args('en').includes('-NoRestart'));
  assert.deepEqual(windows?.args('en').slice(-3), ['-Language', 'en', '-NoRestart']);

  assert.equal(dictationPlan('/repo', 'darwin', false, {}), null, 'Intel Mac');
  assert.equal(dictationPlan('/repo', 'linux', false, {}), null);
});

test('status says whether a backend is set and whether it is on this computer', () => {
  let url = '';
  const setup = createVoiceSetup({ repoRoot: '/repo', platform: 'darwin', appleSilicon: true, env: {}, backendUrl: () => url, onInstalled: () => {} });
  assert.deepEqual(
    { supported: setup.status().supported, configured: setup.status().configured, state: setup.status().state, sizeMB: setup.status().sizeMB },
    { supported: true, configured: false, state: 'idle', sizeMB: 3400 },
  );
  url = 'https://hub.example.ts.net/naru-voice/v1';
  assert.deepEqual([setup.status().configured, setup.status().local], [true, false]);
  url = 'http://127.0.0.1:3011/v1';
  assert.deepEqual([setup.status().configured, setup.status().local], [true, true]);
});

test('install follows the script steps, counts download progress, and reloads the backend when it ends well', async () => {
  const fake = fakeSpawner();
  let downloaded = 0;
  let installed = 0;
  const setup = createVoiceSetup({
    repoRoot: '/repo', platform: 'win32', appleSilicon: false, env: { PATH: 'C:\\Windows' },
    backendUrl: () => '', onInstalled: () => { installed += 1; },
    spawn: fake.spawn, freeBytes: () => 50 * 1024 ** 3, dirBytes: () => downloaded, progressIntervalMs: 5,
  });

  const started = setup.install('ko');
  assert.equal(started.state, 'installing');
  assert.equal(fake.calls[0].command, 'powershell.exe');
  assert.ok(fake.calls[0].args.includes('ko'));

  // A second press while it runs does not start another install.
  setup.install('ko');
  assert.equal(fake.calls.length, 1);

  fake.child().stdout.write('== step prepare\r\n== dictation engine: whisper.cpp\r\n== step download\r\n');
  await tick();
  assert.equal(setup.status().step, 'download');
  downloaded = 290 * 1024 * 1024;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(setup.status().percent, 50);
  // The folder reads empty for a moment (files being moved): the bar does not jump back.
  downloaded = 0;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(setup.status().percent, 50);

  fake.child().stdout.write('== step start\n');
  await tick();
  assert.equal(setup.status().step, 'start');
  fake.child().emit('close', 0);
  assert.equal(installed, 1);
  assert.equal(setup.status().state, 'ready');
});

test('a failed script shows a reason the screen can explain, and can be tried again', async () => {
  const fake = fakeSpawner();
  const setup = createVoiceSetup({
    repoRoot: '/repo', platform: 'darwin', appleSilicon: true, env: {},
    backendUrl: () => '', onInstalled: () => assert.fail('must not reload'),
    spawn: fake.spawn, freeBytes: () => null, dirBytes: () => 0,
  });
  setup.install('ko');
  assert.deepEqual(fake.calls[0].args, ['/repo/scripts/naru-voice-launchd.sh', 'install-dictation']);
  fake.child().stderr.write('error: no-homebrew: Python 3.11 is missing and Homebrew is not installed (https://brew.sh)\n');
  await tick();
  fake.child().emit('close', 3);
  const failed = setup.status();
  assert.equal(failed.state, 'failed');
  assert.equal(failed.error, 'no-homebrew');
  assert.match(failed.detail ?? '', /Homebrew/);

  setup.install('ko');
  assert.equal(fake.calls.length, 2);
  assert.equal(setup.status().error, null);
});

test('too little disk space fails before anything is downloaded', () => {
  const fake = fakeSpawner();
  const setup = createVoiceSetup({
    repoRoot: '/repo', platform: 'darwin', appleSilicon: true, env: {},
    backendUrl: () => '', onInstalled: () => {}, spawn: fake.spawn, freeBytes: () => 1024 ** 3,
  });
  const status = setup.install('ko');
  assert.equal(status.state, 'failed');
  assert.equal(status.error, 'disk');
  assert.equal(fake.calls.length, 0);
});

test('Windows script failures (thrown text, no error: line) are still read', () => {
  assert.equal(classifyFailure(['== step download', 'download failed: https://huggingface.co/x']).code, 'download');
  assert.equal(classifyFailure(['port 3011 is used by another program (python, pid 4)']).code, 'port');
  assert.equal(classifyFailure(['dictation engine did not answer on 127.0.0.1:3011; see x']).code, 'start');
  assert.deepEqual(classifyFailure(['something odd']), { code: 'unknown', detail: 'something odd' });
});
