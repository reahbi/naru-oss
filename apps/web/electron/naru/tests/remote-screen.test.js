import assert from 'node:assert/strict';
import test from 'node:test';

import { REMOTE_SCREEN_PERMISSIONS, RemoteScreens, remoteScreenSize, remoteScreenUrl } from '../remote-screen.js';

// naru (docs/specs/computer-screen.md §12): the [원격] screen's own window.

test('only a tailnet viewer address is ever opened', () => {
  assert.equal(remoteScreenUrl('https://my-mac.tail1234.ts.net:7443'), 'https://my-mac.tail1234.ts.net:7443/');
  // A path on the viewer (a display) is dropped: the window always starts at the viewer's own page.
  assert.equal(remoteScreenUrl('https://my-mac.tail1234.ts.net:7443/display/abc'), 'https://my-mac.tail1234.ts.net:7443/');
  for (const bad of [
    'http://my-mac.tail1234.ts.net:7443',
    'https://my-mac.tail1234.ts.net',
    'https://my-mac.tail1234.ts.net:8443',
    'https://example.com:7443',
    'https://ts.net.example.com:7443',
    'https://user:pw@my-mac.tail1234.ts.net:7443',
    'file:///etc/passwd',
    'javascript:alert(1)',
    '',
    null,
  ]) assert.equal(remoteScreenUrl(bad), null, String(bad));
});

test('the page may lock the pointer and keys and use the clipboard, and nothing else', () => {
  for (const allowed of ['fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-read']) assert.ok(REMOTE_SCREEN_PERMISSIONS.has(allowed));
  for (const refused of ['media', 'geolocation', 'notifications', 'openExternal', 'display-capture']) assert.ok(!REMOTE_SCREEN_PERMISSIONS.has(refused));
});

test('the window takes most of the screen it opens on', () => {
  assert.deepEqual(remoteScreenSize({ width: 2560, height: 1400 }), { width: 2176, height: 1190 });
  assert.deepEqual(remoteScreenSize({ width: 600, height: 300 }), { width: 640, height: 400 });
  assert.deepEqual(remoteScreenSize(undefined), { width: 1224, height: 765 });
});

function fakeWindow(log) {
  const handlers = {};
  return {
    destroyed: false,
    minimized: false,
    on: (name, handler) => { handlers[name] = handler; },
    isDestroyed() { return this.destroyed; },
    isMinimized() { return this.minimized; },
    restore() { this.minimized = false; log.push('restore'); },
    show: () => log.push('show'),
    focus: () => log.push('focus'),
    close() { this.destroyed = true; handlers.closed?.(); },
  };
}

test('one window per computer: a second press brings the same window back', () => {
  const log = [];
  const made = [];
  const screens = new RemoteScreens({
    createWindow: (options) => { made.push(options); const window = fakeWindow(log); made.at(-1).window = window; return window; },
    workArea: () => ({ width: 2000, height: 1000 }),
  });
  const url = 'https://home-pc.tail1234.ts.net:7443';
  assert.equal(screens.open({ key: 'd3', url, title: '집 Windows — 원격' }), 'opened');
  assert.deepEqual({ url: made[0].url, title: made[0].title, width: made[0].width, height: made[0].height }, { url: `${url}/`, title: '집 Windows — 원격', width: 1700, height: 850 });

  made[0].window.minimized = true;
  assert.equal(screens.open({ key: 'd3', url }), 'focused');
  assert.deepEqual(log, ['restore', 'show', 'focus']);
  assert.equal(made.length, 1);

  // Another computer gets its own window; a closed one is opened anew.
  assert.equal(screens.open({ key: 'mac', url: 'https://my-mac.tail1234.ts.net:7443' }), 'opened');
  made[0].window.close();
  assert.equal(screens.open({ key: 'd3', url }), 'opened');
  assert.equal(made.length, 3);

  assert.throws(() => screens.open({ key: 'x', url: 'https://example.com/' }), /not a computer screen address/);
  screens.closeAll();
  assert.ok(made.every((entry) => entry.window.destroyed));
});
