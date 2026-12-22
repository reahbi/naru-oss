import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';

import {
  SCREEN_HOST_LOCAL_KEY_HEADER,
  getComputerScreenStatus,
  isSupportedScreenHost,
  probeScreenHost,
  readScreenHostLocalKey,
  readScreenHostStatus,
  screenHostInstallPaths,
  screenHostLocalKeyPath,
} from '@/modules/side-view/computer-screen.service.js';
import { SCREEN_INSTRUCTIONS_CLAUDE, SCREEN_INSTRUCTIONS_OTHER, SCREEN_PLUGIN_DIR, SCREEN_SKILL_FILE } from '@/modules/side-view/computer-screen.skill.js';

// naru (docs/specs/computer-screen.md): the header's [Remote] button asks the
// conversation's computer whether TailRemote is ready there.

const READY_MAC = {
  name: 'Mac Studio',
  url: 'https://my-mac.tail1234.ts.net:7443',
  screenRecording: true,
  accessibility: true,
  displays: [{ id: 1 }],
  update: { current: '2.0.0' },
};

test('only Apple Silicon Macs and x64 Windows can host the screen', () => {
  assert.equal(isSupportedScreenHost('darwin', 'arm64'), true);
  assert.equal(isSupportedScreenHost('win32', 'x64'), true);
  assert.equal(isSupportedScreenHost('darwin', 'x64'), false);
  assert.equal(isSupportedScreenHost('win32', 'arm64'), false);
  assert.equal(isSupportedScreenHost('linux', 'arm64'), false);
});

test('a ready Mac answer gives the viewer address and nothing left to do', () => {
  assert.deepEqual(readScreenHostStatus(READY_MAC, 'darwin'), { url: 'https://my-mac.tail1234.ts.net:7443', version: '2.0.0', needs: [], selfStarts: false });
  // A Mac whose TailRemote is still a login item says so; Windows never does (naru clears it there).
  assert.equal(readScreenHostStatus({ ...READY_MAC, launchAtLogin: true }, 'darwin')?.selfStarts, true);
  assert.equal(readScreenHostStatus({ ...READY_MAC, launchAtLogin: true }, 'win32')?.selfStarts, false);
  // A trailing slash is dropped, so the pane and the test page see one address.
  assert.equal(readScreenHostStatus({ ...READY_MAC, url: 'https://my-mac.tail1234.ts.net:7443/' }, 'darwin')?.url, 'https://my-mac.tail1234.ts.net:7443');
});

test('a Mac lists what a person still has to allow, in the order they meet it', () => {
  const reading = readScreenHostStatus({ ...READY_MAC, screenRecording: false, accessibility: false, url: '', networkError: 'Connect Tailscale to continue.', displays: [] }, 'darwin');
  assert.deepEqual(reading?.needs, ['screen-recording', 'accessibility', 'network', 'display']);
  assert.equal(reading?.url, null);
});

test('Windows reports no Mac permissions, so they are not asked for', () => {
  const reading = readScreenHostStatus({ name: 'PC', url: 'https://pc.tail1234.ts.net:7443', displays: [{}], update: { currentVersion: '2.0.0' } }, 'win32');
  assert.deepEqual(reading, { url: 'https://pc.tail1234.ts.net:7443', version: '2.0.0', needs: [], selfStarts: false });
});

test('only a tailnet HTTPS address on the viewer port is passed on', () => {
  for (const url of ['http://my-mac.tail1234.ts.net:7443', 'https://example.com:7443', 'https://my-mac.tail1234.ts.net:8443', 'https://evil.com/?x=.ts.net:7443', 'javascript:alert(1)', 'https://10.0.0.5:7444']) {
    const reading = readScreenHostStatus({ ...READY_MAC, url }, 'darwin');
    assert.equal(reading?.url, null, url);
    assert.deepEqual(reading?.needs, ['network'], url);
  }
});

test('an answer that is not TailRemote\'s is no answer', () => {
  assert.equal(readScreenHostStatus(null, 'darwin'), null);
  assert.equal(readScreenHostStatus('ok', 'darwin'), null);
  assert.equal(readScreenHostStatus([], 'darwin'), null);
  assert.equal(readScreenHostStatus({ hello: 'world', url: 'https://my-mac.tail1234.ts.net:7443' }, 'darwin'), null);
});

test('the install places are the app on a Mac and the program folders on Windows', () => {
  assert.deepEqual(screenHostInstallPaths('darwin', {}, '/Users/me'), ['/Applications/TailRemote.app', '/Users/me/Applications/TailRemote.app']);
  assert.deepEqual(
    screenHostInstallPaths('win32', { ProgramFiles: 'C:\\Program Files', ProgramW6432: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, 'C:\\Users\\me'),
    ['C:\\Program Files\\TailRemote\\TailRemote.exe', 'C:\\Users\\me\\AppData\\Local\\Programs\\TailRemote\\TailRemote.exe'],
  );
  assert.deepEqual(screenHostInstallPaths('linux', {}, '/home/me'), []);
});

test('the status names the state the guide shows', async () => {
  const mac = { platform: 'darwin' as const, arch: 'arm64' };
  assert.equal((await getComputerScreenStatus({ platform: 'linux', arch: 'arm64', probe: async () => READY_MAC })).state, 'unsupported');
  assert.equal((await getComputerScreenStatus({ ...mac, probe: async () => null, exists: () => false })).state, 'not-installed');
  assert.equal((await getComputerScreenStatus({ ...mac, probe: async () => null, exists: (file) => file === '/Applications/TailRemote.app' })).state, 'stopped');
  const needs = await getComputerScreenStatus({ ...mac, probe: async () => ({ ...READY_MAC, accessibility: false }) });
  assert.equal(needs.state, 'needs-action');
  assert.deepEqual(needs.needs, ['accessibility']);
  const ready = await getComputerScreenStatus({ ...mac, probe: async () => READY_MAC });
  assert.deepEqual(ready, { state: 'ready', platform: 'darwin', url: 'https://my-mac.tail1234.ts.net:7443', version: '2.0.0', needs: [], selfStarts: false });
});

test('the computer-screen skill: a plugin for Claude, its file for the others, steps for Mac and Windows', () => {
  assert.equal(JSON.parse(readFileSync(path.join(SCREEN_PLUGIN_DIR, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'naru-screen');
  const skill = readFileSync(SCREEN_SKILL_FILE, 'utf8');
  assert.match(skill, /^---\nname: computer-screen\n/);
  assert.ok(SCREEN_INSTRUCTIONS_CLAUDE.includes('naru-screen:computer-screen'));
  assert.ok(SCREEN_INSTRUCTIONS_OTHER.includes(SCREEN_SKILL_FILE));
  // Both systems are explained, and the rules that keep the setup safe are in the text.
  assert.match(skill, /Mac setup \(once\)/);
  assert.match(skill, /Windows setup \(once\)/);
  assert.match(skill, /Do not create a `tailremote` symlink/);
  assert.match(skill, /Never use `tailscale funnel`/);
  assert.match(skill, /no extra password/);
});

test('local capability key paths and parser match TailRemote v2.3.0+ on macOS and Windows', () => {
  assert.equal(screenHostLocalKeyPath('darwin', {}, '/Users/me'), '/Users/me/Library/Application Support/TailRemote/local.key');
  assert.equal(screenHostLocalKeyPath('darwin', { TAILREMOTE_SETTINGS_PATH: '/tmp/custom/settings.json' }, '/Users/me'), '/tmp/custom/local.key');
  assert.equal(screenHostLocalKeyPath('win32', { ProgramData: 'C:\\ProgramData' }, 'C:\\Users\\me'), 'C:\\ProgramData\\TailRemote\\local.key');
  assert.equal(screenHostLocalKeyPath('linux', {}, '/home/me'), null);

  const valid = '0123456789abcdef'.repeat(4);
  assert.equal(readScreenHostLocalKey('darwin', {}, '/Users/me', () => `${valid}\n`), valid);
  assert.equal(readScreenHostLocalKey('darwin', {}, '/Users/me', () => 'not-a-hex-key'), null);
  assert.equal(readScreenHostLocalKey('darwin', {}, '/Users/me', () => { throw new Error('ENOENT'); }), null);
});

test('probeScreenHost sends the X-TailRemote-Local header when a key is present', async () => {
  const valid = 'a'.repeat(64);
  const server = http.createServer((req, res) => {
    if (req.headers[SCREEN_HOST_LOCAL_KEY_HEADER.toLowerCase()] !== valid) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unknown host.' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(READY_MAC));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    assert.equal(await probeScreenHost(`http://127.0.0.1:${port}/api/status`, null), null);
    assert.deepEqual(await probeScreenHost(`http://127.0.0.1:${port}/api/status`, valid), READY_MAC);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
