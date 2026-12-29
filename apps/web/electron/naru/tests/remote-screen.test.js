import assert from 'node:assert/strict';
import test from 'node:test';

import {
  REMOTE_HANGUL_DISPATCH_JS,
  REMOTE_SCREEN_PERMISSIONS,
  RemoteScreens,
  buildRemoteFrameState,
  clampRemoteBounds,
  defaultHangulRelayForLanguage,
  matchRemoteHangulKey,
  matchRemoteShortcut,
  remoteScreenAllowsPermission,
  remoteScreenLayout,
  remoteScreenSize,
  remoteScreenUrl,
} from '../remote-screen.js';

// naru (docs/specs/computer-screen.md §12, §14): the [원격] screen's own window, top bar,
// shortcut interception, Key Lock mode, and guide panel.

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

test('the page may lock the pointer and keys and use the clipboard, and keyboardLock requires Key Lock ON', () => {
  for (const allowed of ['fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-read']) assert.ok(REMOTE_SCREEN_PERMISSIONS.has(allowed));
  for (const refused of ['media', 'geolocation', 'notifications', 'openExternal', 'display-capture']) assert.ok(!REMOTE_SCREEN_PERMISSIONS.has(refused));

  assert.equal(remoteScreenAllowsPermission('fullscreen', { captureMode: false }), true);
  assert.equal(remoteScreenAllowsPermission('clipboard-read', { captureMode: false }), true);
  assert.equal(remoteScreenAllowsPermission('keyboardLock', { captureMode: false }), false);
  assert.equal(remoteScreenAllowsPermission('keyboardLock', { captureMode: true }), true);
  assert.equal(remoteScreenAllowsPermission('notifications', { captureMode: true }), false);
});

test('the window takes most of the screen it opens on, and saved bounds are only restored when visible', () => {
  assert.deepEqual(remoteScreenSize({ width: 2560, height: 1400 }), { width: 2176, height: 1190 });
  assert.deepEqual(remoteScreenSize({ width: 600, height: 300 }), { width: 640, height: 400 });
  assert.deepEqual(remoteScreenSize(undefined), { width: 1224, height: 765 });

  const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }];
  assert.deepEqual(clampRemoteBounds({ x: 100, y: 80, width: 1200, height: 800 }, displays), { x: 100, y: 80, width: 1200, height: 800 });
  // Disconnected secondary monitor bounds are dropped safely.
  assert.equal(clampRemoteBounds({ x: 2500, y: 80, width: 1200, height: 800 }, displays), null);
  assert.equal(clampRemoteBounds({ x: 100, y: 80, width: 300, height: 200 }, displays), null);
});

test('matches reserved Ctrl+Alt shortcuts even under CJK IME and ignores repeats or extra modifiers', () => {
  assert.equal(matchRemoteShortcut({ type: 'keyDown', control: true, alt: true, code: 'KeyN', key: 'ㅜ' }), 'return-naru');
  assert.equal(matchRemoteShortcut({ type: 'keyDown', control: true, alt: true, code: 'KeyK', key: 'ㅏ' }), 'toggle-capture');
  assert.equal(matchRemoteShortcut({ type: 'keyDown', control: true, alt: true, code: 'KeyH', key: 'ㅗ' }), 'toggle-guide');
  assert.equal(matchRemoteShortcut({ type: 'keyDown', control: true, alt: true, code: 'Slash', key: '/' }), 'toggle-guide');
  assert.equal(matchRemoteShortcut({ type: 'keyDown', control: true, alt: true, code: 'Space', key: ' ' }), 'toggle-hangul');

  assert.equal(matchRemoteShortcut({ type: 'keyUp', control: true, alt: true, code: 'KeyN', key: 'n' }), null);
  assert.equal(matchRemoteShortcut({ type: 'keyDown', control: true, alt: true, shift: true, code: 'KeyN', key: 'N' }), null);
  assert.equal(matchRemoteShortcut({ type: 'keyDown', control: true, alt: true, meta: true, code: 'KeyK', key: 'k' }), null);
  assert.equal(matchRemoteShortcut({ type: 'keyDown', control: true, alt: true, isAutoRepeat: true, code: 'KeyK', key: 'k' }), null);
  assert.equal(matchRemoteShortcut({ type: 'keyDown', alt: true, code: 'Space', key: ' ' }), null);
});

test('matches dedicated Hangul keys always and Right Alt/Option when hangulRelay is enabled', () => {
  assert.equal(defaultHangulRelayForLanguage('ko'), true);
  assert.equal(defaultHangulRelayForLanguage('ko-KR'), true);
  assert.equal(defaultHangulRelayForLanguage('en'), false);

  // Dedicated Hangul keys always relay (even if Right Alt relay is off).
  assert.equal(matchRemoteHangulKey({ type: 'keyDown', key: 'HangulMode', code: '' }, { hangulRelay: false }), 'trigger');
  assert.equal(matchRemoteHangulKey({ type: 'keyUp', key: 'HangulMode', code: '' }, { hangulRelay: false }), 'swallow');
  assert.equal(matchRemoteHangulKey({ type: 'keyDown', key: 'Unidentified', code: 'Lang1' }, { hangulRelay: false }), 'trigger');
  assert.equal(matchRemoteHangulKey({ type: 'keyUp', key: 'Unidentified', code: 'Lang1' }, { hangulRelay: false }), 'swallow');

  // Right Alt / Right Option relays when hangulRelay is on, and passes through when off.
  assert.equal(matchRemoteHangulKey({ type: 'keyDown', key: 'Alt', code: 'AltRight', alt: true }, { hangulRelay: true }), 'trigger');
  assert.equal(matchRemoteHangulKey({ type: 'keyUp', key: 'Alt', code: 'AltRight', alt: false }, { hangulRelay: true }), 'swallow');
  assert.equal(matchRemoteHangulKey({ type: 'keyDown', key: 'Alt', code: 'AltRight', alt: true }, { hangulRelay: false }), null);

  // Left Alt, repeats, and chorded combinations (Ctrl/Meta/Shift) never trigger.
  assert.equal(matchRemoteHangulKey({ type: 'keyDown', key: 'Alt', code: 'AltLeft', alt: true }, { hangulRelay: true }), null);
  assert.equal(matchRemoteHangulKey({ type: 'keyDown', key: 'Alt', code: 'AltRight', alt: true, isAutoRepeat: true }, { hangulRelay: true }), null);
  assert.equal(matchRemoteHangulKey({ type: 'keyDown', key: 'Alt', code: 'AltRight', alt: true, control: true }, { hangulRelay: true }), null);
  assert.equal(matchRemoteHangulKey({ type: 'keyDown', key: 'Alt', code: 'AltRight', alt: true, meta: true }, { hangulRelay: true }), null);
  assert.equal(matchRemoteHangulKey({ type: 'keyDown', key: 'Alt', code: 'AltRight', alt: true, shift: true }, { hangulRelay: true }), null);

  // Dispatch payload targets TailRemote's #stage and emits HangulMode/Lang1.
  assert.ok(REMOTE_HANGUL_DISPATCH_JS.includes("getElementById('stage')"));
  assert.ok(REMOTE_HANGUL_DISPATCH_JS.includes("key: 'HangulMode'"));
  assert.ok(REMOTE_HANGUL_DISPATCH_JS.includes("code: 'Lang1'"));
});

test('computes viewer bounds cleanly for bar, banner, guide panel, and fullscreen', () => {
  assert.deepEqual(remoteScreenLayout({ width: 1400, height: 900, fullscreen: false, barRevealed: true, bannerVisible: false, guideOpen: false }), {
    x: 2, y: 36, width: 1396, height: 862,
  });
  assert.deepEqual(remoteScreenLayout({ width: 1400, height: 900, fullscreen: false, barRevealed: true, bannerVisible: true, guideOpen: true }), {
    x: 2, y: 66, width: 1056, height: 832,
  });
  assert.deepEqual(remoteScreenLayout({ width: 1400, height: 900, fullscreen: true, barRevealed: false, bannerVisible: false, guideOpen: false }), {
    x: 0, y: 6, width: 1400, height: 894,
  });
  assert.deepEqual(remoteScreenLayout({ width: 1400, height: 900, fullscreen: true, barRevealed: true, bannerVisible: false, guideOpen: true }), {
    x: 0, y: 36, width: 1060, height: 864,
  });
});

test('builds OS-tailored localized guide state for Mac and Windows pairs', () => {
  const ko = buildRemoteFrameState({
    name: '집 Windows',
    platform: 'win32',
    captureMode: true,
    fullscreen: false,
    barRevealed: true,
    bannerVisible: true,
    bannerKind: 'capture-on',
    guideOpen: true,
    language: 'ko',
    localPlatform: 'darwin',
  });
  assert.equal(ko.remoteOsLabel, 'Windows');
  assert.equal(ko.shortcuts.returnNaru, '⌃⌥N');
  assert.equal(ko.shortcuts.capture, '⌃⌥K');
  assert.equal(ko.shortcuts.hangul, '⌃⌥Space');
  assert.equal(ko.shortcutItems.length, 4);
  assert.equal(ko.strings.hangulBtn, '한/영');
  assert.ok(ko.typingTips[0].includes('오른쪽 Option'));
  assert.ok(ko.limitNote.includes('Cmd+Tab'));

  const en = buildRemoteFrameState({
    name: 'Office Mac',
    platform: 'darwin',
    captureMode: false,
    hangulRelay: false,
    fullscreen: false,
    barRevealed: true,
    bannerVisible: true,
    bannerKind: 'normal',
    guideOpen: false,
    language: 'en',
    localPlatform: 'win32',
  });
  assert.equal(en.remoteOsLabel, 'Mac');
  assert.equal(en.shortcuts.returnNaru, 'Ctrl+Alt+N');
  assert.equal(en.shortcuts.hangul, 'Ctrl+Alt+Space');
  assert.equal(en.hangulRelay, false);
  assert.equal(en.strings.hangulBtn, 'IME');
  assert.ok(en.typingTips[0].includes('Hangul key'));
  assert.ok(en.limitNote.includes('Ctrl+Alt+Del'));
});

function fakeWindow(log) {
  const handlers = {};
  return {
    destroyed: false,
    minimized: false,
    focused: false,
    on: (name, handler) => { (handlers[name] ??= []).push(handler); },
    emit: (name) => { for (const fn of handlers[name] || []) fn(); },
    isDestroyed() { return this.destroyed; },
    isMinimized() { return this.minimized; },
    isFocused() { return this.focused; },
    restore() { this.minimized = false; log.push('restore'); },
    show: () => log.push('show'),
    focus() { this.focused = true; log.push('focus'); this.emit('focus'); },
    close() { this.destroyed = true; this.focused = false; this.emit('closed'); },
  };
}

test('one window per computer, tracks list/focusLast/close, and notifies state changes', () => {
  const log = [];
  const made = [];
  const changes = [];
  const screens = new RemoteScreens({
    createWindow: (options) => { made.push(options); const window = fakeWindow(log); made.at(-1).window = window; return window; },
    workArea: () => ({ width: 2000, height: 1000 }),
    onChange: (snap) => changes.push(snap.open.map((item) => item.key)),
  });
  const url = 'https://home-pc.tail1234.ts.net:7443';
  assert.equal(screens.open({ key: 'd3', url, title: '집 Windows — 원격', name: '집 Windows', platform: 'win32' }), 'opened');
  assert.deepEqual({ url: made[0].url, title: made[0].title, name: made[0].name, platform: made[0].platform, width: made[0].width, height: made[0].height }, {
    url: `${url}/`, title: '집 Windows — 원격', name: '집 Windows', platform: 'win32', width: 1700, height: 850,
  });

  made[0].window.minimized = true;
  assert.equal(screens.open({ key: 'd3', url }), 'focused');
  assert.deepEqual(log, ['restore', 'show', 'focus']);
  assert.equal(made.length, 1);

  // Another computer gets its own window; focusLast returns to the most recently used one.
  assert.equal(screens.open({ key: 'mac', url: 'https://my-mac.tail1234.ts.net:7443', title: 'Mac — 원격' }), 'opened');
  assert.deepEqual(screens.list().map((item) => item.key), ['d3', 'mac']);
  assert.equal(screens.focusLast(), true);
  assert.equal(made[1].window.focused, true);

  assert.equal(screens.close('d3'), true);
  assert.equal(screens.close('missing'), false);
  assert.deepEqual(screens.list().map((item) => item.key), ['mac']);

  assert.equal(screens.open({ key: 'd3', url }), 'opened');
  assert.equal(made.length, 3);
  assert.ok(changes.length >= 4);

  assert.throws(() => screens.open({ key: 'x', url: 'https://example.com/' }), /not a computer screen address/);
  screens.closeAll();
  assert.ok(made.every((entry) => entry.window.destroyed));
  assert.deepEqual(screens.list(), []);
});
