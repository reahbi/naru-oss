import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decodeFrameHeader,
  describeInputCounts,
  encodeFrame,
  parseClientMessage,
  toPlaywrightChord,
  MOD_ALT,
  MOD_CTRL,
  MOD_META,
  MOD_SHIFT,
} from '@/modules/browser-live/browser-live.protocol.js';
import { ControlLock } from '@/modules/browser-live/control-lock.js';
import { LatestFrameSender } from '@/modules/browser-live/latest-frame-sender.js';
import { readMarkers } from '@/modules/browser-live/aside.adapter.js';
import { chooseTab, hintUrl } from '@/modules/browser-live/browser-live.service.js';
import { createLatestBinarySender } from '@/modules/hub/index.js';

// naru (M13, docs/specs/browser-login.md §6.5): the live view's protocol, lock and backpressure.

const viewport = { width: 1440, height: 900 };
const parse = (value: unknown) => parseClientMessage(JSON.stringify(value), viewport);

test('the allow-list accepts the documented kinds and fills defaults', () => {
  assert.deepEqual(parse({ type: 'open', tab: 'ABC', quality: 99 }), { ok: true, message: { type: 'open', tab: 'ABC', handoff: null, session: null, quality: 80, side: false } });
  // M17: only a literal true marks the side view.
  assert.equal((parse({ type: 'open', side: true }) as { message: { side: boolean } }).message.side, true);
  assert.equal((parse({ type: 'open', side: 'yes' }) as { message: { side: boolean } }).message.side, false);
  assert.deepEqual(parse({ type: 'click', x: 10, y: 20 }), { ok: true, message: { type: 'click', x: 10, y: 20, button: 'left', clickCount: 1 } });
  assert.deepEqual(parse({ type: 'click', x: 1440, y: 900, button: 'right', clickCount: 2 }), { ok: true, message: { type: 'click', x: 1440, y: 900, button: 'right', clickCount: 2 } });
  assert.deepEqual(parse({ type: 'wheel', x: 1, y: 1, dx: 0, dy: -5000 }), { ok: true, message: { type: 'wheel', x: 1, y: 1, dx: 0, dy: -5000 } });
  assert.deepEqual(parse({ type: 'text', text: '한글 ab', extra: 'dropped' }), { ok: true, message: { type: 'text', text: '한글 ab' } });
  assert.deepEqual(parse({ type: 'key', key: 'Tab', mods: MOD_SHIFT }), { ok: true, message: { type: 'key', key: 'Tab', mods: 8 } });
  assert.deepEqual(parse({ type: 'key', key: 'a', mods: MOD_CTRL }), { ok: true, message: { type: 'key', key: 'a', mods: 2 } });
  assert.deepEqual(parse({ type: 'paste', text: 'x' }), { ok: true, message: { type: 'paste', text: 'x' } });
  assert.deepEqual(parse({ type: 'clip', x: 0, y: 0, w: 400, h: 300 }), { ok: true, message: { type: 'clip', clip: { x: 0, y: 0, w: 400, h: 300 } } });
  assert.deepEqual(parse({ type: 'clip', clip: null }), { ok: true, message: { type: 'clip', clip: null } });
  assert.deepEqual(parse({ type: 'switchTab', id: '6B791E9D975FAB69' }), { ok: true, message: { type: 'switchTab', id: '6B791E9D975FAB69' } });
  for (const type of ['take', 'cede', 'done', 'fail']) assert.deepEqual(parse({ type }), { ok: true, message: { type } });
});

test('the allow-list refuses everything else', () => {
  const refused = [
    { type: 'eval', code: '1' },
    { type: 'click', x: -1, y: 0 },
    { type: 'click', x: 1441, y: 0 },
    { type: 'click', x: 'a', y: 0 },
    { type: 'click', x: 1, y: 1, clickCount: 4 },
    { type: 'click', x: 1, y: 1, button: 'back' },
    { type: 'wheel', x: 1, y: 1, dx: 5001, dy: 0 },
    { type: 'wheel', x: 1, y: 1, dx: Number.NaN, dy: 0 },
    { type: 'text', text: '' },
    { type: 'text', text: 'a'.repeat(2001) },
    { type: 'key', key: 'a'.repeat(33) },
    { type: 'key', key: 'Ctrl+Alt+Delete' },
    { type: 'key', key: 'a', mods: 16 },
    { type: 'key', key: 'a', mods: -1 },
    { type: 'key', key: 'a', mods: 1.5 },
    { type: 'clip', x: 0, y: 0, w: 2, h: 300 },
    { type: 'clip', x: 1000, y: 0, w: 500, h: 300 },
    { type: 'switchTab', id: '../../etc' },
    { type: 'open', handoff: 'x y' },
  ];
  for (const message of refused) assert.equal(parse(message).ok, false, JSON.stringify(message).slice(0, 60));
  assert.equal(parseClientMessage('not json', viewport).ok, false);
  assert.equal(parseClientMessage(JSON.stringify([1]), viewport).ok, false);
  assert.equal(parseClientMessage('x'.repeat(17 * 1024), viewport).ok, false);
  // 2000 Korean syllables are 2000 characters, not 2000 bytes.
  assert.equal(parse({ type: 'text', text: '가'.repeat(2000) }).ok, true);
});

test('frames carry an 8-byte header: frame number, clip flag, clip generation', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const full = encodeFrame(258, jpeg, null);
  assert.equal(full.length, 15);
  assert.deepEqual([...full.subarray(0, 8)], [0, 0, 1, 2, 0, 0, 0, 0]);
  assert.deepEqual(decodeFrameHeader(full), { frameNumber: 258, clipped: false, clipGen: 0 });
  assert.deepEqual([...full.subarray(8)], [...jpeg]);
  const clipped = encodeFrame(7, jpeg, 300);
  assert.deepEqual(decodeFrameHeader(clipped), { frameNumber: 7, clipped: true, clipGen: 300 & 0xff });
});

test('Ctrl and Cmd both become the target computer\'s shortcut key; Shift and Alt stay', () => {
  assert.equal(toPlaywrightChord('a', MOD_CTRL, 'darwin'), 'Meta+a');
  assert.equal(toPlaywrightChord('a', MOD_META, 'darwin'), 'Meta+a');
  assert.equal(toPlaywrightChord('a', MOD_META, 'win32'), 'Control+a');
  assert.equal(toPlaywrightChord('V', MOD_CTRL | MOD_SHIFT, 'win32'), 'Control+Shift+v');
  assert.equal(toPlaywrightChord('Tab', MOD_SHIFT, 'darwin'), 'Shift+Tab');
  assert.equal(toPlaywrightChord('ArrowLeft', MOD_ALT, 'darwin'), 'Alt+ArrowLeft');
  assert.equal(toPlaywrightChord('Enter', 0, 'win32'), 'Enter');
  assert.equal(toPlaywrightChord(' ', 0, 'win32'), 'Space');
  assert.equal(toPlaywrightChord('+', 0, 'win32'), 'Shift+Equal');
});

test('the log line names kinds and counts only', () => {
  const counts = new Map([['text', 3], ['click', 5]]);
  assert.equal(describeInputCounts(counts), 'text×3, click×5');
  assert.equal(describeInputCounts(new Map()), 'no input');
});

test('control: one holder, a newer device takes over, no take while Claude works unless a handoff waits', () => {
  const lock = new ControlLock();
  const idle = { agentBusy: false, handoffWaiting: false };
  assert.deepEqual(lock.state(false), { holder: 'none', by: null });
  assert.deepEqual(lock.state(true), { holder: 'agent', by: null });
  assert.deepEqual(lock.take('a', idle), { ok: true, previous: null });
  assert.equal(lock.canInput('a', idle), true);
  assert.equal(lock.canInput('b', idle), false);
  assert.deepEqual(lock.take('b', idle), { ok: true, previous: 'a' });
  assert.equal(lock.canInput('a', idle), false);
  assert.deepEqual(lock.state(false), { holder: 'user', by: 'b' });
  assert.equal(lock.cede('a'), false);
  assert.equal(lock.release('b'), true);
  assert.deepEqual(lock.take('a', { agentBusy: true, handoffWaiting: false }), { ok: false, code: 'agent_busy' });
  assert.deepEqual(lock.take('a', { agentBusy: true, handoffWaiting: true }), { ok: true, previous: null });
  assert.equal(lock.canInput('a', { agentBusy: true, handoffWaiting: true }), true);
  assert.equal(lock.canInput('a', { agentBusy: true, handoffWaiting: false }), false);
});

test('backpressure: one frame in flight, the newest waits, older waiting frames are dropped', () => {
  const written: Buffer[] = [];
  const callbacks: Array<() => void> = [];
  let open = true;
  const sender = new LatestFrameSender({ send: (data, done) => { written.push(data); callbacks.push(() => done()); }, isOpen: () => open });
  const f = (n: number) => Buffer.from([n]);
  assert.equal(sender.push(f(1)), true);
  assert.equal(sender.busy, true);
  assert.equal(sender.push(f(2)), true);
  assert.equal(sender.push(f(3)), false, 'frame 2 never went out');
  assert.equal(sender.dropped, 1);
  assert.deepEqual(written.map((b) => b[0]), [1]);
  callbacks.shift()?.();
  assert.deepEqual(written.map((b) => b[0]), [1, 3], 'the newest one goes next');
  callbacks.shift()?.();
  assert.equal(sender.busy, false);
  assert.equal(sender.hasWaiting, false);
  sender.push(f(4));
  open = false;
  sender.push(f(5));
  callbacks.shift()?.();
  assert.deepEqual(written.map((b) => b[0]), [1, 3, 4], 'nothing is written to a closed socket');
  assert.equal(sender.sent, 3);
});

test('the hub relay keeps only the newest binary frame for a slow client', () => {
  const sent: Array<{ data: unknown; binary: boolean }> = [];
  const callbacks: Array<() => void> = [];
  const client = {
    readyState: 1,
    send: (data: unknown, options: { binary: boolean }, done: () => void) => { sent.push({ data, binary: options.binary }); callbacks.push(done); },
  };
  const relay = createLatestBinarySender(client as never);
  relay.push(Buffer.from('a'));
  relay.push(Buffer.from('b'));
  relay.push(Buffer.from('c'));
  assert.equal(sent.length, 1);
  callbacks.shift()?.();
  assert.deepEqual(sent.map((item) => String(item.data)), ['a', 'c']);
  assert.ok(sent.every((item) => item.binary));
  assert.equal(relay.stats.dropped, 1);
});

test('Aside output is read by marker lines, whatever Aside prints around them', () => {
  const markers = readMarkers('✔︎ attached\nNARU_META:{"w":1440}\nNARU_DATA:full:QUJD\nNARU_DATA:c0_0_400_300:REVG\nNARU_POSTED:big-1:90\nNARU_PARTS:big-2:400\n[system] note\nNARU_OK');
  assert.equal(markers.meta, '{"w":1440}');
  assert.equal(markers.shots.get('full'), 'QUJD');
  assert.equal(markers.shots.get('c0_0_400_300'), 'REVG');
  assert.equal(markers.ok, true);
  assert.equal(readMarkers('NARU_ERR:tab_gone').error, 'tab_gone');
});

test('a tab is chosen by targetId, then by a piece of its address, then the active one', () => {
  const tabs = [
    { id: 'A1', title: 'one', url: 'https://example.com/', active: false },
    { id: 'B2', title: 'two', url: 'https://the-internet.herokuapp.com/login', active: true },
  ];
  assert.equal(chooseTab(tabs, 'A1')?.id, 'A1');
  assert.equal(chooseTab(tabs, 'tab:A1')?.id, 'A1');
  assert.equal(chooseTab(tabs, 'herokuapp.com/login')?.id, 'B2');
  assert.equal(chooseTab(tabs, null)?.id, 'B2');
  assert.equal(chooseTab([], null), null);
  // A login request's hint carries the tab id and the page address.
  assert.equal(chooseTab(tabs, 'A1 https://example.com/')?.id, 'A1');
  assert.equal(chooseTab(tabs, 'GONE https://example.com/')?.id, 'A1');
  // A hint that matches nothing never falls back to another (private) tab.
  assert.equal(chooseTab(tabs, 'GONE'), null);
  assert.equal(chooseTab(tabs, 'GONE https://closed.example/login'), null);
  assert.equal(hintUrl('GONE https://closed.example/login'), 'https://closed.example/login');
  assert.equal(hintUrl('GONE'), null);
});

test('M17: move needs a point inside the page; resize needs a size in range', () => {
  const viewport = { width: 1440, height: 900 };
  assert.deepEqual(parseClientMessage(JSON.stringify({ type: 'move', x: 10, y: 20 }), viewport), { ok: true, message: { type: 'move', x: 10, y: 20 } });
  assert.equal(parseClientMessage(JSON.stringify({ type: 'move', x: 5000, y: 20 }), viewport).ok, false);
  assert.deepEqual(parseClientMessage(JSON.stringify({ type: 'resize', width: 640, height: 720 }), viewport), { ok: true, message: { type: 'resize', width: 640, height: 720 } });
  assert.equal(parseClientMessage(JSON.stringify({ type: 'resize', width: 100, height: 720 }), viewport).ok, false);
  assert.equal(parseClientMessage(JSON.stringify({ type: 'resize', width: 640.5, height: 720 }), viewport).ok, false);
});

test('(M17) fit: the shown size in device pixels, 64–8192, whole numbers', () => {
  assert.deepEqual(parseClientMessage(JSON.stringify({ type: 'fit', w: 1200, h: 760, extra: 1 }), null), { ok: true, message: { type: 'fit', w: 1200, h: 760 } });
  assert.equal(parseClientMessage(JSON.stringify({ type: 'fit', w: 1200.5, h: 760 }), null).ok, false);
  assert.equal(parseClientMessage(JSON.stringify({ type: 'fit', w: 10, h: 760 }), null).ok, false);
  assert.equal(parseClientMessage(JSON.stringify({ type: 'fit', w: 9000, h: 760 }), null).ok, false);
});
