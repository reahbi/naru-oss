import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

import { WebSocket, WebSocketServer } from 'ws';

import type { BrowserAdapter, BrowserTab, CaptureResult, Shot } from '@/modules/browser-live/aside.adapter.js';
import type { ClientInput } from '@/modules/browser-live/browser-live.protocol.js';
import { decodeFrameHeader } from '@/modules/browser-live/browser-live.protocol.js';
import { ACTIVE_INTERVAL_MS, FIT_QUALITY, LiveTabs, MAX_VIEWERS_PER_TAB, SLOW_INTERVAL_MS, Viewer } from '@/modules/browser-live/browser-live.service.js';
import { handleBrowserLiveConnection, resetBrowserLiveForTest } from '@/modules/browser-live/browser-live.websocket.js';
import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { createHandoff } from '@/modules/browser-live/browser-login.service.js';

// naru (M13, docs/specs/browser-login.md §6.2, §6.5): live tabs against a fake browser.

// The socket reads this computer's name from the database: never the real one.
const previousDatabasePath = process.env.DATABASE_PATH;
before(async () => {
  closeConnection();
  process.env.DATABASE_PATH = path.join(await mkdtemp(path.join(tmpdir(), 'browser-live-')), 'auth.db');
  await initializeDatabase();
});
after(() => {
  closeConnection();
  if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previousDatabasePath;
});

class FakeBrowser implements BrowserAdapter {
  browser: 'aside' | 'chrome' = 'aside';
  captures: Array<{ shots: Shot[]; quality: number }> = [];
  inputs: ClientInput[][] = [];
  picture = 1;
  closed = false;
  tabs: BrowserTab[] = [{ id: 'TAB1', title: 'Login', url: 'https://the-internet.herokuapp.com/login', active: true }, { id: 'TAB2', title: 'Other', url: 'https://example.com/', active: false }];

  async listTabs() {
    return this.tabs;
  }

  async capture(tabId: string, shots: Shot[], quality: number, withMeta: boolean): Promise<CaptureResult> {
    this.captures.push({ shots, quality });
    const images = new Map<string, Buffer>();
    for (const shot of shots) images.set(shot.key, Buffer.from([0xff, 0xd8, this.picture, shot.clip ? 1 : 0, 0xff, 0xd9]));
    return { meta: withMeta ? { url: `https://site/${tabId}`, title: tabId, viewport: { width: 1440, height: 900 }, dpr: 2 } : null, images };
  }

  async input(_tabId: string, events: ClientInput[]) {
    this.inputs.push(events);
    this.picture += 1;
  }

  close() {
    this.closed = true;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const fakeSink = () => {
  const frames: Buffer[] = [];
  return { frames, sink: { send: (data: Buffer, done: () => void) => { frames.push(data); setImmediate(done); }, isOpen: () => true } };
};


class NoClipBrowser extends FakeBrowser {
  readonly supportsClip = false;
}

test('a browser that cannot clip in place keeps the viewer on whole frames', async () => {
  const browser = new NoClipBrowser();
  const tabs = new LiveTabs(browser, { isAgentBusy: () => false, isHandoffWaiting: () => false });
  const tab = tabs.get('TAB1');
  const { frames, sink } = fakeSink();
  const viewer = new Viewer(sink, { json: () => undefined }, null, null, 50);
  tab.join(viewer);
  await sleep(30);
  const gen = tab.setClip(viewer, { x: 10, y: 20, w: 400, h: 300 });
  assert.equal(gen, 0);
  assert.equal(viewer.clip, null);
  await sleep(30);
  for (const frame of frames) assert.equal(decodeFrameHeader(frame as Buffer).clipped, false);
  tab.leave(viewer);
});

test('a live tab captures only while it has viewers, and skips frames that did not change', async () => {
  const browser = new FakeBrowser();
  const tabs = new LiveTabs(browser, { isAgentBusy: () => false, isHandoffWaiting: () => false });
  const tab = tabs.get('TAB1');
  const { frames, sink } = fakeSink();
  const viewer = new Viewer(sink, { json: () => undefined }, null, null, 40);
  assert.equal(tab.join(viewer), true);
  await sleep(30);
  assert.equal(frames.length, 1, 'the first frame comes at once');
  assert.equal(decodeFrameHeader(frames[0]).frameNumber, 1);
  assert.equal(browser.captures[0].quality, 40);
  // Without input the next capture waits for the slow (1 s) interval.
  assert.equal(browser.captures.length, 1);
  tab.leave(viewer);
  assert.equal(tabs.size, 0, 'an empty tab is dropped');
  const before = browser.captures.length;
  await sleep(1100);
  assert.equal(browser.captures.length, before, 'no viewers, no captures');
});

test('input from the holder is applied and shown at once; from anyone else it is dropped', async () => {
  const browser = new FakeBrowser();
  const tabs = new LiveTabs(browser, { isAgentBusy: () => false, isHandoffWaiting: () => false });
  const tab = tabs.get('TAB1');
  const a = fakeSink();
  const b = fakeSink();
  const viewerA = new Viewer(a.sink, { json: () => undefined }, null, null, 50);
  const viewerB = new Viewer(b.sink, { json: () => undefined }, null, null, 50);
  tab.join(viewerA);
  tab.join(viewerB);
  await sleep(30);
  assert.equal(tab.input(viewerA, { type: 'click', x: 1, y: 1, button: 'left', clickCount: 1 }), false, 'nobody holds the tab yet');
  assert.deepEqual(tab.take(viewerA), { ok: true });
  assert.equal(tab.input(viewerA, { type: 'text', text: 'tomsmith' }), true);
  assert.equal(tab.input(viewerB, { type: 'text', text: 'nope' }), false);
  await sleep(40);
  assert.deepEqual(browser.inputs, [[{ type: 'text', text: 'tomsmith' }]]);
  assert.equal(a.frames.length, 2, 'the changed page is sent right after the input');
  assert.equal(viewerA.summary().startsWith('text×1'), true);
  assert.doesNotMatch(viewerA.summary(), /tomsmith/);
  // While input is recent the capture runs at the fast rate.
  const count = browser.captures.length;
  await sleep(400);
  assert.ok(browser.captures.length - count >= 2, `fast captures after input (${browser.captures.length - count})`);
  tab.leave(viewerA);
  tab.leave(viewerB);
});

test('a clip gets its own capture and a flagged frame; viewers are limited to three', async () => {
  const browser = new FakeBrowser();
  const tabs = new LiveTabs(browser, { isAgentBusy: () => false, isHandoffWaiting: () => false });
  const tab = tabs.get('TAB1');
  const { frames, sink } = fakeSink();
  const viewer = new Viewer(sink, { json: () => undefined }, null, null, 50);
  tab.join(viewer);
  await sleep(30);
  const gen = tab.setClip(viewer, { x: 0, y: 0, w: 400, h: 300 });
  assert.equal(gen, 1);
  await sleep(30);
  const last = frames.at(-1) as Buffer;
  assert.deepEqual(decodeFrameHeader(last), { frameNumber: 2, clipped: true, clipGen: 1 });
  assert.deepEqual(browser.captures.at(-1)?.shots, [{ key: 'c0_0_400_300', clip: { x: 0, y: 0, w: 400, h: 300 } }]);
  const others = Array.from({ length: MAX_VIEWERS_PER_TAB }, () => new Viewer(fakeSink().sink, { json: () => undefined }, null, null, 50));
  assert.equal(tab.join(others[0]), true);
  assert.equal(tab.join(others[1]), true);
  assert.equal(tab.join(others[2]), false, 'a fourth viewer is refused');
  for (const other of [viewer, ...others]) tab.leave(other);
});

test('Claude starting to work takes the tab back from a person without a waiting handoff', async () => {
  const browser = new FakeBrowser();
  let busy = false;
  const released: string[] = [];
  const tabs = new LiveTabs(browser, { isAgentBusy: () => busy, isHandoffWaiting: (id) => id === 'h1', onRelease: (v) => released.push(v.id) });
  const tab = tabs.get('TAB1');
  const messages: Array<Record<string, unknown>> = [];
  const plain = new Viewer(fakeSink().sink, { json: (m) => messages.push(m) }, 'session-1', null, 50);
  tab.join(plain);
  assert.deepEqual(tab.take(plain), { ok: true });
  busy = true;
  assert.deepEqual(tab.take(plain), { ok: false, code: 'agent_busy' }, 'a second take is refused while Claude works');
  // The next capture notices and hands the tab back.
  tab.schedule(0, true);
  await sleep(30);
  assert.equal(tab.lock.holder, null);
  assert.deepEqual(released, [plain.id]);
  assert.deepEqual(messages.filter((m) => m.type === 'control').at(-1), { type: 'control', holder: 'agent', by: null });
  const helper = new Viewer(fakeSink().sink, { json: () => undefined }, 'session-1', 'h1', 50);
  tab.join(helper);
  assert.deepEqual(tab.take(helper), { ok: true }, 'a waiting handoff lets the person in');
  tab.leave(plain);
  tab.leave(helper);
});

async function startServer(browser: FakeBrowser, busy: () => boolean) {
  resetBrowserLiveForTest();
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, request) => {
    (request as { user?: unknown }).user = { id: 1 };
    handleBrowserLiveConnection(ws, request as never, { isAgentBusy: busy, createAdapter: () => browser });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  return {
    url: `ws://127.0.0.1:${port}/browser-live?browser=aside`,
    close: async () => {
      resetBrowserLiveForTest();
      wss.close();
      server.close();
    },
  };
}

function client(url: string) {
  const ws = new WebSocket(url);
  const json: Array<Record<string, any>> = [];
  const frames: Buffer[] = [];
  ws.on('message', (data, isBinary) => {
    if (isBinary) frames.push(data as Buffer);
    else json.push(JSON.parse(String(data)));
  });
  const waitFor = async (check: () => boolean, ms = 2000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out');
      await sleep(10);
    }
  };
  return { ws, json, frames, waitFor, send: (message: unknown) => ws.send(JSON.stringify(message)) };
}

test('the socket: open → ready → frame; take; input reaches the page; bad input is refused', async () => {
  const browser = new FakeBrowser();
  const server = await startServer(browser, () => false);
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => { logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); };
  try {
    const c = client(server.url);
    await once(c.ws, 'open');
    c.send({ type: 'open', tab: 'herokuapp.com/login', quality: 45 });
    await c.waitFor(() => c.json.some((m) => m.type === 'ready') && c.frames.length > 0);
    const ready = c.json.find((m) => m.type === 'ready') as Record<string, any>;
    assert.deepEqual(ready.viewport, { width: 1440, height: 900 });
    assert.equal(ready.dpr, 2);
    assert.equal(ready.tab.id, 'TAB1');
    assert.equal(ready.tabs.length, 2);
    assert.deepEqual(ready.control, { holder: 'none', by: null });
    assert.equal(typeof ready.you, 'string');
    // (M17) The client may send `fit` to this server.
    assert.equal(ready.fit, true);
    assert.equal(c.json.indexOf(ready), 0, 'ready comes before anything else');
    assert.equal(decodeFrameHeader(c.frames[0]).frameNumber, 1);

    c.send({ type: 'text', text: 'before-take' });
    await c.waitFor(() => c.json.some((m) => m.type === 'error' && m.code === 'not_holder'));
    c.send({ type: 'take' });
    await c.waitFor(() => c.json.some((m) => m.type === 'control' && m.holder === 'user' && m.by === ready.you));
    c.send({ type: 'click', x: 100, y: 200 });
    c.send({ type: 'text', text: 'SuperSecretPassword!' });
    c.send({ type: 'key', key: 'Enter' });
    c.send({ type: 'click', x: 99999, y: 0 });
    await c.waitFor(() => browser.inputs.flat().length === 3);
    assert.deepEqual(browser.inputs.flat().map((e) => e.type), ['click', 'text', 'key']);
    assert.ok(c.json.some((m) => m.type === 'error' && m.code === 'bad_message'));

    c.send({ type: 'clip', x: 10, y: 10, w: 200, h: 100 });
    await c.waitFor(() => c.json.some((m) => m.type === 'clip' && m.gen === 1));
    c.send({ type: 'switchTab', id: 'TAB2' });
    await c.waitFor(() => c.json.filter((m) => m.type === 'ready').length === 2);
    assert.equal(c.json.filter((m) => m.type === 'ready')[1].tab.id, 'TAB2');
    c.send({ type: 'done' });
    await c.waitFor(() => c.json.some((m) => m.type === 'error' && m.code === 'no_handoff'));
    c.ws.close();
    await once(c.ws, 'close');
    await sleep(30);
  } finally {
    console.log = originalLog;
    await server.close();
  }
  const joined = logs.join('\n');
  assert.match(joined, /viewer left/);
  assert.match(joined, /text×1/);
  assert.doesNotMatch(joined, /SuperSecretPassword|before-take|herokuapp/, 'typed text and tab addresses never reach the log');
});

test('a person cannot take the tab while the session\'s Claude turn runs', async () => {
  const browser = new FakeBrowser();
  const server = await startServer(browser, () => true);
  try {
    const c = client(server.url);
    await once(c.ws, 'open');
    c.send({ type: 'open', session: 'session-1' });
    await c.waitFor(() => c.json.some((m) => m.type === 'ready'));
    assert.deepEqual(c.json[0].control, { holder: 'agent', by: null });
    c.send({ type: 'take' });
    await c.waitFor(() => c.json.some((m) => m.type === 'error' && m.code === 'agent_busy'));
    assert.match(String(c.json.find((m) => m.code === 'agent_busy')?.message), /AI가 작업 중이에요|the AI is working/);
    c.ws.close();
  } finally {
    await server.close();
  }
});

test('Aside missing or off is reported in words, and the connection ends', async () => {
  const browser = new FakeBrowser();
  const { AsideError } = await import('@/modules/browser-live/aside-mcp.client.js');
  browser.listTabs = async () => { throw new AsideError('aside_off', 'down'); };
  const server = await startServer(browser, () => false);
  try {
    const c = client(server.url);
    await once(c.ws, 'open');
    c.send({ type: 'open' });
    await once(c.ws, 'close');
    assert.equal(c.json[0].code, 'aside_off');
    assert.match(String(c.json[0].message), /Aside가 꺼져 있어요|Aside is not running/);
  } finally {
    await server.close();
  }
});

test('browser=chrome gets its own adapter and says so in ready; an unknown browser is refused', async () => {
  resetBrowserLiveForTest();
  const aside = new FakeBrowser();
  const chrome = Object.assign(new FakeBrowser(), { browser: 'chrome' as const });
  chrome.tabs = [{ id: 't0123456789ab', title: 'Login', url: 'https://the-internet.herokuapp.com/login', active: true }];
  const asked: string[] = [];
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, request) => {
    (request as { user?: unknown }).user = { id: 1 };
    handleBrowserLiveConnection(ws, request as never, {
      isAgentBusy: () => false,
      createAdapter: (browser) => {
        asked.push(browser);
        return browser === 'chrome' ? chrome as unknown as BrowserAdapter : aside;
      },
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  try {
    const c = client(`ws://127.0.0.1:${port}/browser-live?browser=chrome`);
    await once(c.ws, 'open');
    c.send({ type: 'open', tab: 't0123456789ab' });
    await c.waitFor(() => c.json.some((m) => m.type === 'ready') && c.frames.length > 0);
    const ready = c.json.find((m) => m.type === 'ready') as Record<string, any>;
    assert.equal(ready.browser, 'chrome');
    assert.equal(ready.tab.id, 't0123456789ab');
    assert.deepEqual(asked, ['chrome']);
    c.ws.close();

    const bad = client(`ws://127.0.0.1:${port}/browser-live?browser=firefox`);
    await once(bad.ws, 'close');
    assert.equal(bad.json[0].code, 'browser_unsupported');
  } finally {
    resetBrowserLiveForTest();
    wss.close();
    server.close();
  }
});

const login = (tab: string) => createHandoff({
  sessionId: 's-login', userId: 1, browser: 'aside', tab, site: 'test', why: 'two_factor',
}, { notify: () => undefined });

test('a closed login popup never becomes a GET, the active page or a same-address tab', async () => {
  const browser = new FakeBrowser();
  const server = await startServer(browser, () => false);
  try {
    const gone = login('GONE ' + browser.tabs[0].url);
    const c = client(server.url);
    await once(c.ws, 'open');
    const done = once(c.ws, 'close');
    c.send({ type: 'open', handoff: gone.id, tab: 'TAB2' });
    assert.equal((await done)[0], 1008);
    assert.equal(c.json[0].code, 'login_tab_gone');
    assert.equal(c.frames.length, 0);
    assert.equal(browser.captures.length, 0);
  } finally { await server.close(); }
});

test('a login opens only the verified tab and sends its first picture with ready', async () => {
  const browser = new FakeBrowser();
  const server = await startServer(browser, () => true);
  const c = client(server.url);
  try {
    await once(c.ws, 'open');
    c.send({ type: 'open', handoff: login('TAB2').id, tab: 'TAB1' });
    await c.waitFor(() => c.frames.length > 0);
    assert.equal(c.json[0].tab.id, 'TAB2');
    assert.equal(browser.captures[0].shots.length, 1);
    assert.equal(decodeFrameHeader(c.frames[0]).frameNumber, 1);
    c.send({ type: 'take' });
    await c.waitFor(() => c.json.some(m => m.type === 'control' && m.holder === 'user'));
  } finally { c.ws.close(); await server.close(); }
});

test('a login without a complete picture fails before ready, and a cancelled request cannot attach', async () => {
  const browser = new FakeBrowser();
  const server = await startServer(browser, () => false);
  try {
    const old = login('TAB1');
    const current = login('TAB2');
    const capture = browser.capture.bind(browser);
    browser.capture = async (...args) => {
      const result = await capture(...args);
      result.images.set('full', Buffer.from([0xff, 0xd8, 1, 2]));
      return result;
    };
    for (const [request, code] of [[old, 'handoff_closed'], [current, 'no_picture']] as const) {
      const c = client(server.url);
      await once(c.ws, 'open');
      const done = once(c.ws, 'close');
      c.send({ type: 'open', handoff: request.id });
      await done;
      assert.equal(c.json[0].code, code);
      assert.equal(c.frames.length, 0);
      assert.equal(c.json.some(m => m.type === 'ready'), false);
    }
  } finally { await server.close(); }
});

test('(M17) a viewer that says its size gets whole frames shrunk to it, captured sharper; others get them as captured', async () => {
  const browser = new FakeBrowser();
  const fits: Array<{ w: number; h: number; quality: number }> = [];
  const tabs = new LiveTabs(browser, {
    isAgentBusy: () => false,
    isHandoffWaiting: () => false,
    canFit: () => true,
    fitFrame: async (jpeg, fit, quality) => {
      fits.push({ ...fit, quality });
      return Buffer.concat([Buffer.from('FIT'), jpeg]);
    },
  });
  const tab = tabs.get('TAB1');
  const fitted = fakeSink();
  const plain = fakeSink();
  const a = new Viewer(fitted.sink, { json: () => undefined }, null, null, 45);
  tab.join(a);
  tab.setFit(a, { w: 1200, h: 760 });
  await sleep(40);
  assert.ok(fitted.frames.length >= 1);
  assert.equal(fitted.frames.at(-1)!.subarray(8, 11).toString(), 'FIT');
  assert.deepEqual(fits[0], { w: 1200, h: 760, quality: FIT_QUALITY });
  // Every whole-frame viewer is fitted: captured at the fit quality, not the 45 asked.
  assert.equal(browser.captures.at(-1)!.quality, FIT_QUALITY);
  const b = new Viewer(plain.sink, { json: () => undefined }, null, null, 45);
  tab.join(b);
  await sleep(40);
  assert.notEqual(plain.frames.at(-1)!.subarray(8, 11).toString(), 'FIT');
  // A viewer without a size: back to the quality asked.
  assert.equal(browser.captures.at(-1)!.quality, 45);
  tab.leave(a);
  tab.leave(b);
});

test('(M17) frames come every 250 ms while the picture changes or Claude works, every second when still', async () => {
  let now = 1_000_000; // long after any input
  let busy = false;
  const browser = new FakeBrowser();
  const tabs = new LiveTabs(browser, { isAgentBusy: () => busy, isHandoffWaiting: () => false, now: () => now });
  const tab = tabs.get('TAB1');
  const { frames, sink } = fakeSink();
  const viewer = new Viewer(sink, { json: () => undefined }, 's1', null, 50);
  tab.join(viewer);
  await sleep(30);
  try {
    assert.ok(frames.length >= 1);
    // The picture just changed (the first frame): quick.
    assert.equal(tab.interval(), ACTIVE_INTERVAL_MS);
    // Still for over three seconds: back to one a second.
    now += 4000;
    assert.equal(tab.interval(), SLOW_INTERVAL_MS);
    // Claude's turn runs: quick again even while the page is still.
    busy = true;
    assert.equal(tab.interval(), ACTIVE_INTERVAL_MS);
  } finally {
    tab.leave(viewer);
  }
});
