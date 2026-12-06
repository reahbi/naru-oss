import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  BROWSER_TEXT,
  browserCandidates,
  chromeCandidates,
  clearStaleSingletonLock,
  findChromeExecutable,
  NaruChromeRuntime,
  closeRestoredTabs,
  NARU_CHROME_ARGS,
  parseProfileProcesses,
  profileDirFor,
  windowsProcessFilter,
} from '@/modules/browser-use/naru-chrome.runtime.js';

// naru (M13, docs/specs/browser-login.md §6.3): finding Chrome, the profile folder, stale locks, tab ids.

test('Chrome is looked for where each OS installs it, NARU_CHROME_PATH first', () => {
  const mac = chromeCandidates('darwin', {}, '/Users/me');
  assert.equal(mac[0], '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  assert.equal(mac[1], '/Users/me/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  const win = chromeCandidates('win32', { PROGRAMFILES: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\user\\AppData\\Local' }, 'C:\\Users\\user');
  assert.deepEqual(win.slice(0, 3), [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Users\\user\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
  ]);
  assert.equal(chromeCandidates('darwin', { NARU_CHROME_PATH: '/opt/chrome' })[0], '/opt/chrome');
});

test('Edge comes after Chrome on Windows and Mac (naru-kit §4.3)', () => {
  const winEnv = { PROGRAMFILES: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\user\\AppData\\Local' };
  assert.deepEqual(browserCandidates('win32', winEnv, 'C:\\Users\\user'), [
    { path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', kind: 'chrome' },
    { path: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', kind: 'chrome' },
    { path: 'C:\\Users\\user\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe', kind: 'chrome' },
    { path: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', kind: 'edge' },
    { path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', kind: 'edge' },
  ]);
  assert.deepEqual(browserCandidates('darwin', {}, '/Users/me').map((item) => item.kind), ['chrome', 'chrome', 'edge', 'edge']);
  assert.equal(browserCandidates('darwin', {}, '/Users/me')[2].path, '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  assert.deepEqual(browserCandidates('win32', { ...winEnv, NARU_CHROME_PATH: 'D:\\b\\chrome.exe' })[0], { path: 'D:\\b\\chrome.exe', kind: 'chrome' });

  // A Windows PC with only Edge (the stock install) finds Edge; Chrome still wins when both are there.
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  assert.deepEqual(findChromeExecutable(null, { platform: 'win32', env: winEnv, exists: (file) => file === edge }), { path: edge, kind: 'edge' });
  assert.deepEqual(findChromeExecutable(null, { platform: 'win32', env: winEnv, exists: (file) => file === edge || file === chrome }), { path: chrome, kind: 'chrome' });
  // A Mac with only Edge, and Edge before Playwright's Chromium.
  const macEdge = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
  const playwright = { chromium: { executablePath: () => '/pw/chromium' } };
  assert.deepEqual(findChromeExecutable(playwright, { platform: 'darwin', env: {}, home: '/Users/me', exists: (file) => file === macEdge || file === '/pw/chromium' }), { path: macEdge, kind: 'edge' });
});

test('a leftover browser on Windows is looked for among chrome.exe and msedge.exe', () => {
  assert.equal(windowsProcessFilter(), "Name='chrome.exe' OR Name='msedge.exe'");
  const dir = path.join(os.tmpdir(), 'naru-data', 'browser-profile');
  const rows = [
    { pid: 20, command: `"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --user-data-dir="${dir}" --restore-last-session` },
    { pid: 21, command: `"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --type=renderer --user-data-dir="${dir}"` },
  ];
  assert.deepEqual(parseProfileProcesses(rows, dir), [20], 'the Edge main process on naru\'s profile, not its helpers');
});

test('installed Chrome wins; Playwright Chromium is the fallback; nothing found is null', () => {
  const playwright = { chromium: { executablePath: () => '/pw/chromium' } };
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  assert.deepEqual(findChromeExecutable(playwright, { platform: 'darwin', env: {}, exists: (file) => file === chrome || file === '/pw/chromium' }), { path: chrome, kind: 'chrome' });
  assert.deepEqual(findChromeExecutable(playwright, { platform: 'darwin', env: {}, exists: (file) => file === '/pw/chromium' }), { path: '/pw/chromium', kind: 'chromium' });
  assert.equal(findChromeExecutable(null, { platform: 'darwin', env: {}, exists: () => false }), null);
});

test('the default profile is <data>/browser-profile; named profiles no longer collide', () => {
  const root = path.join(os.tmpdir(), 'naru-data');
  assert.equal(profileDirFor(null, root), path.join(root, 'browser-profile'));
  assert.equal(profileDirFor('  ', root), path.join(root, 'browser-profile'));
  const names = ['Work', 'work', 'work!', 'wörk', '업무'];
  const dirs = names.map((name) => profileDirFor(name, root));
  assert.equal(new Set(dirs).size, names.length, 'upstream mapped these to the same folder');
  assert.equal(profileDirFor('Work', root), dirs[0], 'the same name always gets the same folder');
  assert.match(path.basename(dirs[0]), /^work-[0-9a-f]{10}$/);
  assert.match(path.basename(dirs[4]), /^profile-[0-9a-f]{10}$/);
});

test('a SingletonLock left by a dead Chrome is cleared; a live one is kept', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-profile-'));
  try {
    const lock = path.join(dir, 'SingletonLock');
    fs.symlinkSync(`${os.hostname()}-424242`, lock);
    fs.writeFileSync(path.join(dir, 'SingletonCookie'), '');
    assert.equal(clearStaleSingletonLock(dir, os.hostname(), () => false), true);
    assert.equal(fs.existsSync(path.join(dir, 'SingletonCookie')), false);
    assert.throws(() => fs.readlinkSync(lock));

    fs.symlinkSync(`${os.hostname()}-${process.pid}`, lock);
    assert.equal(clearStaleSingletonLock(dir, os.hostname(), () => true), false, 'a running owner keeps it');
    assert.equal(fs.readlinkSync(lock), `${os.hostname()}-${process.pid}`);
    assert.equal(clearStaleSingletonLock(dir, 'another-host', () => true), true, 'a lock from another host is stale here');
    assert.equal(clearStaleSingletonLock(dir), false, 'no lock, nothing to do');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a leftover naru Chrome is recognised by its exact profile folder, main process only', () => {
  const dir = path.join(os.tmpdir(), 'naru-data', 'browser-profile');
  const rows = [
    { pid: 10, command: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${dir} --remote-debugging-pipe about:blank` },
    { pid: 11, command: `/Applications/Google Chrome.app/.../Google Chrome Helper --type=renderer --user-data-dir=${dir}` },
    { pid: 12, command: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${dir}-other` },
    { pid: 13, command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
    { pid: 14, command: `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir="${dir}" --no-first-run` },
  ];
  assert.deepEqual(parseProfileProcesses(rows, dir), [10, 14]);
});

class FakePage extends EventEmitter {
  closed = false;
  constructor(public address = 'about:blank') {
    super();
  }
  url() { return this.address; }
  isClosed() { return this.closed; }
  async close() {
    this.closed = true;
    this.emit('close');
  }
}

class FakeContext extends EventEmitter {
  pages_: FakePage[] = [new FakePage()];
  closed = false;
  pages() { return this.pages_; }
  async newPage() {
    const page = new FakePage();
    this.pages_.push(page);
    this.emit('page', page);
    return page;
  }
  async newCDPSession() {
    return { send: async () => ({ windowId: 1 }), detach: async () => undefined };
  }
  async close() {
    this.closed = true;
    this.emit('close');
  }
}

test('one context per profile: launched once with the background flags, tabs get stable ids, closing it is announced', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-data-'));
  const launches: Array<{ dir: string; options: any }> = [];
  const context = new FakeContext();
  const playwright = {
    chromium: {
      executablePath: () => process.execPath,
      launchPersistentContext: async (dir: string, options: any) => {
        launches.push({ dir, options });
        return context;
      },
    },
  };
  const runtime = new NaruChromeRuntime({ loadPlaywright: () => playwright, root: () => root, platform: 'linux', windowState: () => 'normal' });
  try {
    const [a, b] = await Promise.all([runtime.context(null), runtime.context(null)]);
    assert.equal(a, b);
    assert.equal(launches.length, 1, 'two callers at once share one launch');
    assert.equal(launches[0].dir, path.join(root, 'browser-profile'));
    assert.equal(launches[0].options.headless, false);
    assert.deepEqual(launches[0].options.viewport, { width: 1440, height: 900 });
    for (const flag of NARU_CHROME_ARGS) assert.ok(launches[0].options.args.includes(flag), flag);
    assert.deepEqual(launches[0].options.ignoreDefaultArgs, ['--enable-automation']);

    const first = runtime.tabs()[0];
    assert.match(first.id, /^t[0-9a-f]{12}$/);
    const page = await context.newPage();
    const id = runtime.idOf(page);
    assert.equal(runtime.idOf(page), id);
    assert.equal(runtime.page(id), page);
    runtime.markActive(id);
    assert.equal(runtime.activeTabId, id);
    await page.close();
    assert.equal(runtime.page(id), null);
    assert.equal(runtime.activeTabId, null);

    const closed: string[] = [];
    runtime.onContextClosed((key) => closed.push(key));
    const release = runtime.hold();
    assert.equal(runtime.held, true);
    release();
    release();
    assert.equal(runtime.held, false);
    await context.close();
    assert.equal(runtime.running, false);
    assert.deepEqual(closed, [path.join(root, 'browser-profile')]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('without Playwright or Chrome the launch explains what is missing', async () => {
  const none = new NaruChromeRuntime({ loadPlaywright: () => null, root: () => os.tmpdir() });
  await assert.rejects(none.context(null), (error: Error) => error.message === BROWSER_TEXT.playwrightMissing);
  assert.match(BROWSER_TEXT.playwrightMissing, /Settings › Plugins › Browser|설정 › 플러그인 › 브라우저/);
  assert.match(BROWSER_TEXT.browserMissing, /Chrome or Edge|Chrome이나 Edge/);
});

test('tabs Chrome restored from the last run are closed; one blank tab stays', async () => {
  const context = new FakeContext();
  context.pages_ = [new FakePage('https://the-internet.herokuapp.com/secure'), new FakePage('about:blank'), new FakePage('https://example.com/')];
  await closeRestoredTabs(context);
  assert.deepEqual(context.pages_.filter((page) => !page.closed).map((page) => page.url()), ['about:blank']);
  const onlyRestored = new FakeContext();
  onlyRestored.pages_ = [new FakePage('https://example.com/')];
  await closeRestoredTabs(onlyRestored);
  assert.deepEqual(onlyRestored.pages_.filter((page) => !page.closed).map((page) => page.url()), ['about:blank'], 'a blank tab is opened before the last restored one closes');
});
