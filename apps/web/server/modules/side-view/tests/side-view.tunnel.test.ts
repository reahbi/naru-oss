import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';

import { WebSocket, WebSocketServer } from 'ws';

import { handleSideViewTunnel, parseTunnelPort, TUNNEL_CLOSE, TUNNEL_READY } from '@/modules/side-view/side-view.tunnel.js';

// naru (M17 §15.5): the desktop browser pane reaches this computer's localhost through
// one WebSocket per TCP connection; naru's own port is never reachable that way.

async function listen(server: net.Server | http.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as net.AddressInfo).port;
}

async function tunnelServer(blockedPorts: number[] = []) {
  const httpServer = http.createServer();
  const wss = new WebSocketServer({ server: httpServer });
  wss.on('connection', (ws, request) => handleSideViewTunnel(ws, request.url, { blockedPorts }));
  const port = await listen(httpServer);
  return {
    port,
    close: () => {
      for (const client of wss.clients) client.terminate();
      wss.close();
      httpServer.closeAllConnections();
      httpServer.close();
    },
  };
}

function open(port: number, target: number | string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/side-view-tunnel?port=${target}`);
  ws.binaryType = 'nodebuffer';
  return ws;
}

test('parseTunnelPort accepts a plain port and refuses blocked or odd ones', () => {
  assert.equal(parseTunnelPort('/side-view-tunnel?port=3107', [3001]), 3107);
  assert.equal(parseTunnelPort('/side-view-tunnel?port=3001', [3001]), null);
  assert.equal(parseTunnelPort('/side-view-tunnel?port=0', []), null);
  assert.equal(parseTunnelPort('/side-view-tunnel?port=70000', []), null);
  assert.equal(parseTunnelPort('/side-view-tunnel?port=80abc', []), null);
  assert.equal(parseTunnelPort('/side-view-tunnel', []), null);
});

test('an HTTP request goes through the tunnel and back', async () => {
  const app = http.createServer((_req, res) => res.end('hello from localhost'));
  const appPort = await listen(app);
  const tunnel = await tunnelServer();
  const ws = open(tunnel.port, appPort);
  const chunks: Buffer[] = [];
  const done = new Promise<string>((resolve) => {
    ws.on('message', (data, isBinary) => {
      if (!isBinary) {
        assert.equal(String(data), TUNNEL_READY);
        return;
      }
      chunks.push(data as Buffer);
      if (Buffer.concat(chunks).toString().includes('hello from localhost')) resolve(Buffer.concat(chunks).toString());
    });
  });
  // Sent before the local connection is up: held, then written in order.
  ws.on('open', () => ws.send(Buffer.from('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n')));
  const text = await done;
  assert.match(text, /^HTTP\/1\.1 200/);
  ws.close();
  tunnel.close();
  app.closeAllConnections();
  app.close();
});

test('a port nobody listens on closes with "refused"', async () => {
  const probe = net.createServer();
  const free = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  const tunnel = await tunnelServer();
  const ws = open(tunnel.port, free);
  const code = await new Promise<number>((resolve) => ws.on('close', (closeCode) => resolve(closeCode)));
  assert.equal(code, TUNNEL_CLOSE.refused);
  tunnel.close();
});

test("naru's own port is refused", async () => {
  const tunnel = await tunnelServer([4321]);
  const ws = open(tunnel.port, 4321);
  const code = await new Promise<number>((resolve) => ws.on('close', (closeCode) => resolve(closeCode)));
  assert.equal(code, TUNNEL_CLOSE.badPort);
  tunnel.close();
});
