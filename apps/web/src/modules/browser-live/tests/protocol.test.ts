import assert from 'node:assert/strict';

import { test, vi } from 'vitest';

import { browserLiveUrl, browserName, controlLabel, decideKey, mapToPage, parseFrame, WheelCoalescer, wheelPixels, MOD_CTRL, MOD_META, MOD_SHIFT } from '@/modules/browser-live/protocol';

vi.mock('@/shared/authToken', () => ({ getStoredAuthToken: () => 'jwt-token' }));

// naru (M13, docs/specs/browser-login.md §6.6): the desktop viewer's input rules.

const key = (over: Partial<KeyboardEvent>) => ({ key: 'a', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, keyCode: 65, ...over }) as KeyboardEvent;

test('the socket URL names only the browser, and goes through the hub for another computer', () => {
  const location = { protocol: 'https:', host: 'hub.ts.net' };
  assert.equal(browserLiveUrl(null, location), 'wss://hub.ts.net/browser-live?browser=aside&token=jwt-token');
  assert.equal(browserLiveUrl('local', location), 'wss://hub.ts.net/browser-live?browser=aside&token=jwt-token');
  assert.equal(browserLiveUrl('d7a35084', { protocol: 'http:', host: 'localhost:3001' }), 'ws://localhost:3001/c/d7a35084/browser-live?browser=aside&token=jwt-token');
  // naru Chrome: only the browser name changes in the query.
  assert.equal(browserLiveUrl(null, location, 'chrome'), 'wss://hub.ts.net/browser-live?browser=chrome&token=jwt-token');
  assert.equal(browserLiveUrl('d7a35084', { protocol: 'http:', host: 'localhost:3001' }, 'chrome'), 'ws://localhost:3001/c/d7a35084/browser-live?browser=chrome&token=jwt-token');
  assert.equal(browserName('chrome'), 'Chrome');
  assert.equal(browserName('aside'), 'Aside');
  assert.equal(browserName(null), 'Aside');
});

test('a frame is an 8-byte header and the JPEG behind it', () => {
  const bytes = new Uint8Array([0, 0, 0, 9, 1, 3, 0, 0, 0xff, 0xd8, 0xff, 0xd9]);
  const frame = parseFrame(bytes.buffer);
  assert.deepEqual({ ...frame, jpeg: [...new Uint8Array(frame!.jpeg)] }, { frameNumber: 9, clipped: true, clipGen: 3, jpeg: [0xff, 0xd8, 0xff, 0xd9] });
  assert.equal(parseFrame(new Uint8Array(8).buffer), null);
});

test('a click on the shown image lands on the same spot of the page', () => {
  const viewport = { width: 1440, height: 900 };
  // 2880×1800 image (dpr 2) shown at 720×450: the middle of the image is the middle of the page.
  assert.deepEqual(mapToPage({ offsetX: 360, offsetY: 225, shownWidth: 720, shownHeight: 450, naturalWidth: 2880, naturalHeight: 1800, dpr: 2, clip: null, viewport }), { x: 720, y: 450 });
  // Outside the image is clamped inside the page.
  assert.deepEqual(mapToPage({ offsetX: 900, offsetY: -5, shownWidth: 720, shownHeight: 450, naturalWidth: 2880, naturalHeight: 1800, dpr: 2, clip: null, viewport }), { x: 1439, y: 0 });
  // A zoomed region (clip 400×300 at 100,50 → an 800×600 image) shown at 400×300.
  assert.deepEqual(mapToPage({ offsetX: 200, offsetY: 150, shownWidth: 400, shownHeight: 300, naturalWidth: 800, naturalHeight: 600, dpr: 2, clip: { x: 100, y: 50, w: 400, h: 300 }, viewport }), { x: 300, y: 200 });
  // (M17) A frame the computer shrank to this viewer (720×450 instead of 2880×1800) lands on the same spot.
  assert.deepEqual(mapToPage({ offsetX: 360, offsetY: 225, shownWidth: 720, shownHeight: 450, naturalWidth: 720, naturalHeight: 450, dpr: 2, clip: null, viewport }), { x: 720, y: 450 });
  // No page size known yet: image pixels ÷ dpr, as before.
  assert.deepEqual(mapToPage({ offsetX: 360, offsetY: 225, shownWidth: 720, shownHeight: 450, naturalWidth: 2880, naturalHeight: 1800, dpr: 2, clip: null, viewport: null }), { x: 720, y: 450 });
});

test('the wheel is counted in pixels and sent once per 40 ms, within ±5000', () => {
  assert.deepEqual(wheelPixels({ deltaX: 0, deltaY: 3, deltaMode: 1 }, 900), { dx: 0, dy: 48 });
  assert.deepEqual(wheelPixels({ deltaX: 0, deltaY: 1, deltaMode: 2 }, 900), { dx: 0, dy: 900 });
  const sent: unknown[] = [];
  let flush: (() => void) | null = null;
  const wheel = new WheelCoalescer((message) => sent.push(message), ((fn: () => void) => { flush = fn; return 0; }) as never);
  wheel.add({ x: 10, y: 20 }, { dx: 0, dy: 100 });
  wheel.add({ x: 11, y: 21 }, { dx: 5, dy: 4950 });
  assert.equal(sent.length, 0);
  flush!();
  assert.deepEqual(sent, [{ type: 'wheel', x: 11, y: 21, dx: 5, dy: 5000 }]);
});

test('keys: IME composition sends nothing; named keys and shortcuts go as keys; characters go as text', () => {
  assert.deepEqual(decideKey(key({ key: 'Process', keyCode: 229 })), { kind: 'ignore' });
  assert.deepEqual(decideKey(key({ key: 'ㅎ', isComposing: true })), { kind: 'ignore' });
  assert.deepEqual(decideKey(key({ key: 'Enter', isComposing: true })), { kind: 'ignore' }, 'Enter that ends a composition is the IME\'s');
  assert.deepEqual(decideKey(key({ key: 'a' })), { kind: 'text' });
  assert.deepEqual(decideKey(key({ key: 'A', shiftKey: true })), { kind: 'text' });
  assert.deepEqual(decideKey(key({ key: 'Enter' })), { kind: 'key', message: { type: 'key', key: 'Enter', mods: 0 } });
  assert.deepEqual(decideKey(key({ key: 'Tab', shiftKey: true })), { kind: 'key', message: { type: 'key', key: 'Tab', mods: MOD_SHIFT } }, 'Shift+Tab keeps Shift');
  assert.deepEqual(decideKey(key({ key: 'a', metaKey: true })), { kind: 'key', message: { type: 'key', key: 'a', mods: MOD_META } });
  assert.deepEqual(decideKey(key({ key: 'a', ctrlKey: true })), { kind: 'key', message: { type: 'key', key: 'a', mods: MOD_CTRL } });
  assert.deepEqual(decideKey(key({ key: 'v', metaKey: true })), { kind: 'paste' });
  assert.deepEqual(decideKey(key({ key: 'V', ctrlKey: true, shiftKey: true })), { kind: 'paste' });
  assert.deepEqual(decideKey(key({ key: 'Shift', shiftKey: true })), { kind: 'ignore' });
  assert.deepEqual(decideKey(key({ key: 'HangulMode' })), { kind: 'ignore' });
});

test('the control line', () => {
  assert.deepEqual(controlLabel({ holder: 'user', by: 'me' }, 'me'), { key: 'mine', text: 'You are in control', mine: true });
  assert.deepEqual(controlLabel({ holder: 'user', by: 'other' }, 'me'), { key: 'other', text: 'Open on another device — viewing only here', mine: false });
  assert.deepEqual(controlLabel({ holder: 'agent', by: null }, 'me'), { key: 'agent', text: 'Viewing only — Claude is working', mine: false });
  assert.equal(controlLabel({ holder: 'none', by: null }, 'me').mine, false);
});

test('the login card never folds into the turn line', async () => {
  const { isFoldableItem } = await import('@/modules/chat/utils/turnLine');
  const row = (toolName: string) => ({ type: 'assistant', isToolUse: true, toolName, content: '', timestamp: new Date().toISOString() }) as never;
  assert.equal(isFoldableItem(row('mcp__naru__request_browser_login')), false);
  assert.equal(isFoldableItem(row('Read')), true);
});
