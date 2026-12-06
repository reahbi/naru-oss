import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';

import {
  createAccessGuardMiddleware,
  createAccessPolicy,
  guardWebSocketVerifyClient,
  normalizeTsHost,
} from '@/modules/access-guard/index.js';

const TS_HOST = 'my-mac.tail1234.ts.net';
const policy = createAccessPolicy({ serverPort: 3001, vitePort: 5173, tsHost: TS_HOST });

test('allows loopback Host on the server and Vite ports without Origin', () => {
  for (const host of ['localhost:3001', '127.0.0.1:3001', 'localhost:5173', '127.0.0.1:5173', 'LOCALHOST:3001']) {
    assert.deepEqual(policy.check({ host }), { allowed: true }, host);
  }
});

test('allows this machine ts.net Host with its own https Origin', () => {
  assert.deepEqual(policy.check({ host: TS_HOST }), { allowed: true });
  assert.deepEqual(policy.check({ host: TS_HOST, origin: `https://${TS_HOST}` }), { allowed: true });
});

test('rejects rebinding hosts, other ports, and a missing Host', () => {
  for (const host of ['evil.example.com', 'evil.example.com:3001', 'localhost:8080', 'localhost', '0.0.0.0:3001', `other.tail1234.ts.net`, `${TS_HOST}.evil.com`]) {
    assert.equal(policy.check({ host }).allowed, false, host);
  }
  assert.equal(policy.check({}).allowed, false);
});

test('rejects foreign and null origins', () => {
  assert.equal(policy.check({ host: 'localhost:3001', origin: 'https://evil.example.com' }).allowed, false);
  assert.equal(policy.check({ host: TS_HOST, origin: 'https://evil.example.com' }).allowed, false);
  assert.equal(policy.check({ host: 'localhost:3001', origin: 'null' }).allowed, false);
  assert.equal(policy.check({ host: TS_HOST, origin: 'null' }).allowed, false);
  // http (not https) is not our ts.net origin.
  assert.equal(policy.check({ host: TS_HOST, origin: `http://${TS_HOST}` }).allowed, false);
});

test('localhost Origin is accepted only with a localhost Host', () => {
  assert.equal(policy.check({ host: 'localhost:3001', origin: 'http://localhost:5173' }).allowed, true);
  assert.equal(policy.check({ host: '127.0.0.1:3001', origin: 'http://localhost:3001' }).allowed, true);
  assert.equal(policy.check({ host: TS_HOST, origin: 'http://localhost:3001' }).allowed, false);
  // A ts.net page cannot talk to the loopback Host either.
  assert.equal(policy.check({ host: 'localhost:3001', origin: `https://${TS_HOST}` }).allowed, false);
  // Other localhost ports are other local apps.
  assert.equal(policy.check({ host: 'localhost:3001', origin: 'http://localhost:8080' }).allowed, false);
});

test('without NARU_TS_HOST only loopback is allowed', () => {
  const localOnly = createAccessPolicy({ serverPort: 3001, vitePort: 5173, tsHost: undefined });
  assert.equal(localOnly.check({ host: TS_HOST }).allowed, false);
  assert.equal(localOnly.check({ host: 'localhost:3001' }).allowed, true);
  assert.deepEqual(localOnly.allowedOrigins.includes(`https://${TS_HOST}`), false);
});

test('normalizes the configured ts.net name', () => {
  assert.equal(normalizeTsHost(' https://My-Mac.tail1234.ts.net./ '), 'my-mac.tail1234.ts.net');
  assert.equal(normalizeTsHost(''), null);
  assert.equal(normalizeTsHost(undefined), null);
  assert.ok(policy.allowedOrigins.includes(`https://${TS_HOST}`));
  assert.ok(policy.allowedOrigins.includes('http://localhost:3001'));
});

async function startGuardedServer() {
  const app = express();
  app.use(createAccessGuardMiddleware(policy));
  app.get('/health', (_request, response) => {
    response.json({ status: 'ok' });
  });
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    verifyClient: guardWebSocketVerifyClient(policy, () => true),
  });
  wss.on('connection', (ws) => ws.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    port,
    async close() {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function httpStatus(port: number, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: '/health', headers }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    request.on('error', reject);
    request.end();
  });
}

function wsStatus(port: number, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    socket.on('unexpected-response', (_request, response) => {
      resolve(response.statusCode ?? 0);
      socket.terminate();
    });
    socket.on('open', () => {
      resolve(101);
      socket.terminate();
    });
    socket.on('error', () => undefined);
  });
}

test('HTTP and WebSocket requests with a foreign Host or Origin get 403', async () => {
  const guarded = await startGuardedServer();
  try {
    // The test server listens on a random port, so the policy's port 3001 is
    // presented through the Host header the way a browser would send it.
    assert.equal(await httpStatus(guarded.port, { host: 'localhost:3001' }), 200);
    assert.equal(await httpStatus(guarded.port, { host: TS_HOST, origin: `https://${TS_HOST}` }), 200);
    assert.equal(await httpStatus(guarded.port, { host: 'rebind.example.com:3001' }), 403);
    assert.equal(await httpStatus(guarded.port, { host: TS_HOST, origin: 'https://evil.example.com' }), 403);
    assert.equal(await httpStatus(guarded.port, { host: 'localhost:3001', origin: 'null' }), 403);

    assert.equal(await wsStatus(guarded.port, { host: 'localhost:3001' }), 101);
    assert.equal(await wsStatus(guarded.port, { host: 'rebind.example.com:3001' }), 403);
    assert.equal(await wsStatus(guarded.port, { host: TS_HOST, origin: 'https://evil.example.com' }), 403);
    assert.equal(await wsStatus(guarded.port, { host: 'localhost:3001', origin: 'null' }), 403);
  } finally {
    await guarded.close();
  }
});

test('WebSocket auth failure after the guard still returns 401', async () => {
  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, verifyClient: guardWebSocketVerifyClient(policy, () => false) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    assert.equal(await wsStatus(port, { host: 'localhost:3001' }), 401);
  } finally {
    wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
