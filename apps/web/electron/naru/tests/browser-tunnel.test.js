// naru (2026-12-05): a sign-in's localhost return port carried to another computer.
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';

import { WebSocketServer } from 'ws';

import { loopbackRedirectPort, startPortForward } from '../browser-tunnel.js';

test('loopbackRedirectPort reads a sign-in link’s localhost return port', () => {
  assert.equal(loopbackRedirectPort('https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=http%3A%2F%2Flocalhost%3A51121%2Foauth-callback'), 51121);
  assert.equal(loopbackRedirectPort('https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback'), 1455);
  // Claude returns a code to paste; nothing to carry.
  assert.equal(loopbackRedirectPort('https://claude.ai/oauth/authorize?redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback'), null);
  assert.equal(loopbackRedirectPort('https://example.com/?redirect_uri=http%3A%2F%2Fevil.example%3A80%2F'), null);
  assert.equal(loopbackRedirectPort('not a url'), null);
});

/** A stand-in for the naru server's /side-view-tunnel: `?port=N` is answered by `backends[N]` on this machine. */
async function fakeTunnel(backends, token) {
  const seen = [];
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  wss.on('connection', (ws, request) => {
    const url = new URL(request.url, 'http://x');
    seen.push({ port: Number(url.searchParams.get('port')), token: url.searchParams.get('token') });
    const backend = backends[url.searchParams.get('port')];
    if (!backend) return ws.close(4404, 'refused');
    const socket = net.connect({ port: backend, host: '127.0.0.1' }, () => ws.send('ok'));
    socket.on('data', (data) => ws.send(data));
    socket.on('close', () => ws.close());
    ws.on('message', (data, isBinary) => { if (isBinary) socket.write(data); });
    ws.on('close', () => socket.destroy());
  });
  await new Promise((resolve) => wss.once('listening', resolve));
  return { url: `ws://127.0.0.1:${wss.address().port}/side-view-tunnel`, seen, close: () => wss.close() };
}

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

test('startPortForward carries localhost:<port> here to the same port on the tunnel’s computer', async () => {
  // "That computer": the CLI waiting for the browser's return.
  const cli = http.createServer((req, res) => res.end(`signed in: ${req.url}`)).listen(0, '127.0.0.1');
  await new Promise((resolve) => cli.once('listening', resolve));
  const returnPort = await freePort();
  const tunnel = await fakeTunnel({ [returnPort]: cli.address().port });
  const forward = await startPortForward({ port: returnPort, target: async () => ({ url: tunnel.url, token: 't0k' }) });
  try {
    const seenConnections = [];
    forward.onConnection = (client) => seenConnections.push(client);
    const body = await fetch(`http://127.0.0.1:${returnPort}/oauth-callback?code=abc`).then((r) => r.text());
    assert.equal(body, 'signed in: /oauth-callback?code=abc');
    assert.deepEqual(tunnel.seen[0], { port: returnPort, token: 't0k' });
    assert.equal(seenConnections.length, 1);
  } finally {
    forward.close();
    tunnel.close();
    cli.close();
  }
});

test('startPortForward refuses a port another program here already holds', async () => {
  const taken = net.createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => taken.once('listening', resolve));
  await assert.rejects(startPortForward({ port: taken.address().port, target: async () => null }), /EADDRINUSE/);
  taken.close();
});
