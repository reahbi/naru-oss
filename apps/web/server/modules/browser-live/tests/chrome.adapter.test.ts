import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { BrowserLiveError, TabGoneError } from '@/modules/browser-live/aside.adapter.js';
import { ChromeAdapter, frameMismatch, RESTART_AFTER_MS, type NaruChromeAccess } from '@/modules/browser-live/chrome.adapter.js';
import { LiveTabs, Viewer } from '@/modules/browser-live/browser-live.service.js';
import { decodeFrameHeader } from '@/modules/browser-live/browser-live.protocol.js';

// naru (M13, docs/specs/browser-login.md §6.2, §6.3): the naru Chrome adapter against a fake page and CDP session.

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class FakeCdp extends EventEmitter {
  sent: Array<{ method: string; params: any }> = [];
  detached = false;
  failStart = false;
  async send(method: string, params: any = {}) {
    this.sent.push({ method, params });
    if (method === 'Page.startScreencast' && this.failStart) throw new Error('Protocol error: boom');
    return {};
  }
  async detach() {
    this.detached = true;
  }
  frame(data: string, metadata = { deviceWidth: 1440, deviceHeight: 900 }, sessionId = this.sent.length) {
    this.emit('Page.screencastFrame', { data: Buffer.from(data).toString('base64'), sessionId, metadata });
    return sessionId;
  }
  count(method: string) {
    return this.sent.filter((call) => call.method === method).length;
  }
}

class FakePage extends EventEmitter {
  cdp = new FakeCdp();
  viewport = { width: 1440, height: 900 };
  viewportCalls: Array<{ width: number; height: number }> = [];
  calls: string[] = [];
  address = 'https://the-internet.herokuapp.com/login';
  readonly mainFrameRef = {};
  readonly mouse = {
    click: async (x: number, y: number, options: any) => { this.calls.push(`click ${x},${y} ${options.button} ${options.clickCount}`); },
    move: async (x: number, y: number) => { this.calls.push(`move ${x},${y}`); },
    wheel: async (dx: number, dy: number) => { this.calls.push(`wheel ${dx},${dy}`); },
  };
  readonly keyboard = {
    type: async (text: string) => { this.calls.push(`type ${text}`); },
    insertText: async (text: string) => { this.calls.push(`insert ${text}`); },
    press: async (chord: string) => { this.calls.push(`press ${chord}`); },
  };
  context() {
    return { newCDPSession: async () => this.cdp };
  }
  viewportSize() {
    return this.viewport;
  }
  async setViewportSize(size: { width: number; height: number }) {
    this.viewportCalls.push(size);
  }
  url() { return this.address; }
  async title() { return 'The Internet'; }
  mainFrame() { return this.mainFrameRef; }
  async screenshot(options: any) {
    this.calls.push(`screenshot ${options.clip ? 'clip' : 'full'} ${options.scale}`);
    return Buffer.from('first');
  }
}

function access(page: FakePage | null, overrides: Partial<NaruChromeAccess> = {}) {
  const state = { holds: 0, locked: 0 };
  const chrome: NaruChromeAccess = {
    isEnabled: () => true,
    isChromeRunning: () => true,
    chromeTabs: async () => [{ id: 'tA', title: 'The Internet', url: 'https://the-internet.herokuapp.com/login', active: true }],
    chromePage: (id: string) => (id === 'tA' ? page : null),
    withChromeTab: (async (id: string, action: (p: any) => Promise<unknown>) => {
      state.locked += 1;
      if (id !== 'tA' || !page) throw new Error('tab_gone');
      return action(page);
    }) as NaruChromeAccess['withChromeTab'],
    holdChrome: () => {
      state.holds += 1;
      return () => { state.holds -= 1; };
    },
    ...overrides,
  };
  return { chrome, state };
}

test('the stream starts with a screenshot, then screencasts at CSS size and acks every frame, sent or dropped', async () => {
  const page = new FakePage();
  const { chrome, state } = access(page);
  const adapter = new ChromeAdapter(chrome, 'darwin');
  const frames: string[] = [];
  const stream = await adapter.stream('tA', 55, { onFrame: (jpeg) => frames.push(jpeg.toString()), onMeta: () => undefined, onEnd: () => undefined });
  assert.deepEqual(frames, ['first']);
  assert.equal(page.calls[0], 'screenshot full css');
  const start = page.cdp.sent.find((call) => call.method === 'Page.startScreencast');
  assert.deepEqual(start?.params, { format: 'jpeg', quality: 55, maxWidth: 1440, maxHeight: 900, everyNthFrame: 1 });
  assert.equal(state.holds, 1, 'naru Chrome stays open while someone watches');

  const okId = page.cdp.frame('frame-2');
  // A frame painted at the window's size (window restored from minimized) is dropped, acked, and the viewport set again.
  const badId = page.cdp.frame('clipped', { deviceWidth: 1442, deviceHeight: 817 });
  await sleep(10);
  assert.deepEqual(frames, ['first', 'frame-2']);
  const acked = page.cdp.sent.filter((call) => call.method === 'Page.screencastFrameAck').map((call) => call.params.sessionId);
  assert.deepEqual(acked, [okId, badId]);
  assert.deepEqual(page.viewportCalls, [{ width: 1440, height: 901 }, { width: 1440, height: 900 }]);

  stream.stop();
  await sleep(10);
  assert.equal(page.cdp.detached, true, 'the CDP session is detached');
  assert.ok(page.cdp.count('Page.stopScreencast') >= 1);
  assert.equal(state.holds, 0);
  page.cdp.frame('late');
  await sleep(5);
  assert.equal(frames.length, 2, 'nothing after stop');
});

test('after input, no frame within 150 ms restarts the screencast; a frame in time does not', async () => {
  const page = new FakePage();
  const { chrome } = access(page);
  const adapter = new ChromeAdapter(chrome, 'darwin');
  const stream = await adapter.stream('tA', 50, { onFrame: () => undefined, onMeta: () => undefined, onEnd: () => undefined });
  const starts = () => page.cdp.count('Page.startScreencast');
  assert.equal(starts(), 1);
  stream.poke();
  await sleep(RESTART_AFTER_MS + 60);
  assert.equal(starts(), 2, 'a still page is made to send its picture');
  assert.equal(page.cdp.count('Page.stopScreencast'), 1);
  stream.poke();
  await sleep(20);
  page.cdp.frame('changed');
  await sleep(RESTART_AFTER_MS + 40);
  assert.equal(starts(), 2, 'the page repainted by itself');
  stream.stop();
});

test('a failed start detaches CDP and lets go of the browser; a closed tab ends the stream as tab_gone', async () => {
  const page = new FakePage();
  page.cdp.failStart = true;
  const { chrome, state } = access(page);
  const adapter = new ChromeAdapter(chrome, 'win32');
  await assert.rejects(adapter.stream('tA', 50, { onFrame: () => undefined, onMeta: () => undefined, onEnd: () => undefined }), BrowserLiveError);
  await sleep(10);
  assert.equal(page.cdp.detached, true);
  assert.equal(state.holds, 0);

  const other = new FakePage();
  const second = access(other);
  const ended: unknown[] = [];
  await new ChromeAdapter(second.chrome).stream('tA', 50, { onFrame: () => undefined, onMeta: () => undefined, onEnd: (error) => ended.push(error) });
  other.emit('close');
  assert.ok(ended[0] instanceof TabGoneError);
  await sleep(10);
  assert.equal(other.cdp.detached, true);
  await assert.rejects(new ChromeAdapter(second.chrome).stream('nope', 50, { onFrame: () => undefined, onMeta: () => undefined, onEnd: () => undefined }), TabGoneError);
});

test('input runs under the tab lock: text is typed, Cmd/Ctrl become Meta on a Mac and Control on Windows, Shift stays', async () => {
  const page = new FakePage();
  const { chrome, state } = access(page);
  await new ChromeAdapter(chrome, 'darwin').input('tA', [
    { type: 'click', x: 10, y: 20, button: 'left', clickCount: 2 },
    { type: 'wheel', x: 5, y: 6, dx: 0, dy: 300 },
    { type: 'text', text: '한글 tomsmith' },
    { type: 'paste', text: 'pasted' },
    { type: 'key', key: 'a', mods: 2 },
    { type: 'key', key: 'Tab', mods: 8 },
  ]);
  await new ChromeAdapter(chrome, 'win32').input('tA', [{ type: 'key', key: 'c', mods: 4 }]);
  assert.deepEqual(page.calls, [
    'click 10,20 left 2', 'move 5,6', 'wheel 0,300', 'type 한글 tomsmith', 'insert pasted', 'press Meta+a', 'press Shift+Tab', 'press Control+c',
  ]);
  assert.equal(state.locked, 2, 'each batch takes the session lock once');
  await assert.rejects(new ChromeAdapter(chrome).input('gone', [{ type: 'text', text: 'x' }]), TabGoneError);
});

test('switched off or not running is reported by code before anything else', async () => {
  const off = access(new FakePage(), { isEnabled: () => false });
  await assert.rejects(new ChromeAdapter(off.chrome).listTabs(), (error: BrowserLiveError) => error.code === 'chrome_disabled');
  const down = access(new FakePage(), { isChromeRunning: () => false });
  await assert.rejects(new ChromeAdapter(down.chrome).listTabs(), (error: BrowserLiveError) => error.code === 'chrome_off');
  const capture = await new ChromeAdapter(access(new FakePage()).chrome).capture('tA', [{ key: 'c0_0_400_300', clip: { x: 0, y: 0, w: 400, h: 300 } }], 50, true);
  assert.deepEqual(capture.meta, { url: 'https://the-internet.herokuapp.com/login', title: 'The Internet', viewport: { width: 1440, height: 900 }, dpr: 1 });
  assert.equal(capture.images.size, 1);
});

test('frameMismatch: only a real size difference counts', () => {
  assert.equal(frameMismatch({ deviceWidth: 1440, deviceHeight: 900 }, { width: 1440, height: 900 }), false);
  assert.equal(frameMismatch({ deviceWidth: 1441, deviceHeight: 899 }, { width: 1440, height: 900 }), false);
  assert.equal(frameMismatch({ deviceWidth: 1442, deviceHeight: 817 }, { width: 1440, height: 900 }), true);
  assert.equal(frameMismatch(undefined, { width: 1440, height: 900 }), false);
});

test('a live tab on a pushing browser forwards pushed frames, polls only zoomed viewers, and pokes after input', async () => {
  const page = new FakePage();
  const { chrome } = access(page);
  const adapter = new ChromeAdapter(chrome, 'darwin');
  const captures: number[] = [];
  const realCapture = adapter.capture.bind(adapter);
  adapter.capture = async (...args) => {
    captures.push(args[1].length);
    return realCapture(...args);
  };
  const tabs = new LiveTabs(adapter, { isAgentBusy: () => false, isHandoffWaiting: () => false });
  const tab = tabs.get('tA');
  const frames: Buffer[] = [];
  const viewer = new Viewer({ send: (data, done) => { frames.push(data); setImmediate(done); }, isOpen: () => true }, { json: () => undefined }, null, null, 50);
  tab.join(viewer);
  await sleep(30);
  assert.equal(frames.length, 1, 'the first screenshot');
  assert.deepEqual(captures, [], 'a whole-page viewer is never polled');
  page.cdp.frame('pushed');
  page.cdp.frame('pushed');
  await sleep(10);
  assert.equal(frames.length, 2, 'a repeated picture is not sent twice');
  assert.equal(frames[1].subarray(8).toString(), 'pushed');
  assert.equal(decodeFrameHeader(frames[1]).frameNumber, 2);

  tab.setClip(viewer, { x: 0, y: 0, w: 400, h: 300 });
  await sleep(30);
  assert.deepEqual(captures, [1], 'a zoomed viewer gets a polled clip');
  assert.equal(decodeFrameHeader(frames.at(-1) as Buffer).clipped, true);
  tab.setClip(viewer, null);
  await sleep(10);
  assert.equal(frames.at(-1)?.subarray(8).toString(), 'pushed', 'back to the whole page: the last pushed frame at once');

  tab.take(viewer);
  const startsBefore = page.cdp.count('Page.startScreencast');
  tab.input(viewer, { type: 'text', text: 'x' });
  await sleep(RESTART_AFTER_MS + 80);
  assert.equal(page.cdp.count('Page.startScreencast'), startsBefore + 1, 'input without a repaint restarts the screencast');
  tab.leave(viewer);
  await sleep(10);
  assert.equal(page.cdp.detached, true, 'the last viewer leaving stops the stream');
});
