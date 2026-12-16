import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { WebSocket, WebSocketServer } from 'ws';

import { USER_IDLE_MS, handlePaneLink, onPaneLinkChange, paneLinkFor, waitForPaneIdle } from '@/modules/side-view/side-view.pane-link.js';

// naru (M17 §15.6): the desktop app lends a conversation's browser pane; Playwright reaches
// it through a loopback endpoint, and the person's input makes Claude wait.

async function linkServer(pingMs?: number) {
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, request) => handlePaneLink(ws, request.url, undefined, pingMs));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () => {
      for (const client of wss.clients) client.terminate();
      wss.close();
      server.closeAllConnections();
      server.close();
    },
  };
}

const opened = (ws: WebSocket) => new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
const nextMessage = (ws: WebSocket) => new Promise<unknown>((resolve) => ws.once('message', (data) => resolve(JSON.parse(String(data)))));
const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i += 1) await new Promise((r) => setTimeout(r, 10));
};

test('a linked pane relays CDP between Playwright and the app, and unlinks on close', async () => {
  const server = await linkServer();
  const app = new WebSocket(`ws://127.0.0.1:${server.port}/side-view-pane?sessionId=s-1`);
  await opened(app);
  await until(() => Boolean(paneLinkFor('s-1')));
  const link = paneLinkFor('s-1');
  assert.ok(link);

  const endpoint = await link.endpoint();
  assert.match(endpoint, /^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[0-9a-f]{32}$/);
  const reset = nextMessage(app);
  const playwright = new WebSocket(endpoint);
  await opened(playwright);
  assert.deepEqual(await reset, { type: 'cdp-reset' });

  const toApp = nextMessage(app);
  playwright.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }));
  assert.deepEqual(await toApp, { type: 'cdp', data: { id: 1, method: 'Browser.getVersion' } });

  const toPlaywright = nextMessage(playwright);
  app.send(JSON.stringify({ type: 'cdp', data: { id: 1, result: { product: 'Chrome/x' } } }));
  assert.deepEqual(await toPlaywright, { id: 1, result: { product: 'Chrome/x' } });

  app.send(JSON.stringify({ type: 'state', activeTargetId: 'T9', computer: 'Windows' }));
  await until(() => link.activeTargetId === 'T9');
  assert.equal(link.computer, 'Windows');

  app.close();
  await until(() => !paneLinkFor('s-1'));
  assert.equal(paneLinkFor('s-1'), null);
  playwright.terminate();
  server.close();
});

test('two apps on one conversation both stay linked; Claude uses the one the person used last', async () => {
  const server = await linkServer();
  const connect = async (computer: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/side-view-pane?sessionId=s-2`);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'state', computer }));
    return ws;
  };
  const gone: string[] = [];
  const off = onPaneLinkChange((sessionId, link) => { if (sessionId === 's-2' && !link) gone.push(sessionId); });
  const mac = await connect('Mac');
  mac.on('close', () => gone.push('mac closed'));
  await until(() => paneLinkFor('s-2')?.computer === 'Mac');
  await new Promise((r) => setTimeout(r, 5));
  const windows = await connect('Windows');
  await until(() => paneLinkFor('s-2')?.computer === 'Windows');
  // Nobody is pushed off (that made both apps reconnect against each other for hours).
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(mac.readyState, WebSocket.OPEN);
  assert.deepEqual(gone, []);

  // The person clicks in the Mac's pane: Claude works there.
  mac.send(JSON.stringify({ type: 'input', at: Date.now() }));
  await until(() => paneLinkFor('s-2')?.computer === 'Mac');
  assert.equal(paneLinkFor('s-2')?.computer, 'Mac');

  // The unused one leaves: nothing ends. The used one leaves: Claude's session there ends.
  windows.close();
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(gone, []);
  mac.removeAllListeners('close');
  mac.close();
  await until(() => gone.length > 0);
  assert.deepEqual(gone, ['s-2']);
  assert.equal(paneLinkFor('s-2'), null);
  off();
  server.close();
});

test('an app that reconnects by itself does not take Claude from the computer the person is at', async () => {
  const server = await linkServer();
  const url = `ws://127.0.0.1:${server.port}/side-view-pane?sessionId=s-4`;
  const here = new WebSocket(url);
  await opened(here);
  here.send(JSON.stringify({ type: 'state', computer: 'here', openedAgoMs: 1_000 }));
  await until(() => paneLinkFor('s-4')?.computer === 'here');
  const away = new WebSocket(url);
  await opened(away);
  away.send(JSON.stringify({ type: 'state', computer: 'away', openedAgoMs: 3_600_000 }));
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(paneLinkFor('s-4')?.computer, 'here');
  here.close();
  await until(() => paneLinkFor('s-4')?.computer === 'away');
  assert.equal(paneLinkFor('s-4')?.computer, 'away');
  away.close();
  server.close();
});

test('a link whose computer went silent is dropped', async () => {
  const server = await linkServer(30);
  const app = new WebSocket(`ws://127.0.0.1:${server.port}/side-view-pane?sessionId=s-5`, { autoPong: false });
  await opened(app);
  await until(() => Boolean(paneLinkFor('s-5')));
  await until(() => !paneLinkFor('s-5'));
  assert.equal(paneLinkFor('s-5'), null);
  server.close();
});

test('Claude waits while the person is using the pane, then goes', async () => {
  const server = await linkServer();
  const app = new WebSocket(`ws://127.0.0.1:${server.port}/side-view-pane?sessionId=s-3`);
  await opened(app);
  await until(() => Boolean(paneLinkFor('s-3')));
  const link = paneLinkFor('s-3')!;

  let clock = 10_000;
  link.lastUserInputAt = clock - 500; // the person clicked half a second ago
  const slept: number[] = [];
  const waited = await waitForPaneIdle('s-3', () => clock, async (ms) => { slept.push(ms); clock += ms; });
  assert.equal(waited, USER_IDLE_MS - 500);
  assert.ok(slept.length >= 1);

  link.lastUserInputAt = clock - USER_IDLE_MS - 1;
  assert.equal(await waitForPaneIdle('s-3', () => clock, async () => { throw new Error('should not wait'); }), 0);
  assert.equal(await waitForPaneIdle('no-such-pane'), 0);
  app.close();
  server.close();
});

test('a link without a conversation id is refused', async () => {
  const server = await linkServer();
  const app = new WebSocket(`ws://127.0.0.1:${server.port}/side-view-pane`);
  const code = await new Promise<number>((resolve) => app.on('close', (closeCode) => resolve(closeCode)));
  assert.equal(code, 4400);
  server.close();
});
