import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import http from 'node:http';

import express from 'express';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { createHubAggregateMiddleware } from '@/modules/hub/hub.aggregate.js';
import { resetHubHealth } from '@/modules/hub/hub.health.js';
import { saveRemoteComputers } from '@/modules/hub/hub.registry.js';
import { relayHttp } from '@/modules/hub/hub.relay.js';

async function withDb(run: () => Promise<void> | void) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-hub-aggregate-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  resetHubHealth();
  try {
    await run();
  } finally {
    resetHubHealth();
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Remote = { id: string; name: string; origin: string };

/** A hub with one local project and the aggregate middleware in front, on a free port. */
async function startHub(options: Parameters<typeof createHubAggregateMiddleware>[0]) {
  const app = express();
  app.use('/api', createHubAggregateMiddleware(options));
  app.get('/api/projects', (_request, response) => { response.json([{ projectId: 'local', sessions: [] }]); });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const port = (server.address() as { port: number }).port;
  return {
    get: async () => {
      const startedAt = performance.now();
      const body = await (await fetch(`http://127.0.0.1:${port}/api/projects`)).json() as Array<{ projectId: string }>;
      return { ids: body.map((project) => project.projectId), ms: performance.now() - startedAt };
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Another computer: `projectsDelayMs` per call to /api/projects, `down` refuses everything. */
function fakeRemote(state: { projectsDelayMs: number; down: boolean; calls: string[] }) {
  return async (url: string) => {
    state.calls.push(new URL(url).pathname);
    if (state.down) throw new Error('connect ETIMEDOUT');
    if (url.endsWith('/api/auth/tailscale')) return new Response(JSON.stringify({ token: 'T' }), { status: 200 });
    if (url.includes('/api/projects')) {
      await sleep(state.projectsDelayMs);
      return new Response(JSON.stringify([{ projectId: 'remote', sessions: [] }]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

test('naru §11 L1: the sidebar list does not wait for a computer slower than the deadline', async () => {
  await withDb(async () => {
    const remote: Remote = { id: 'slow-1', name: 'SLOW', origin: 'https://slow.tail1.ts.net' };
    saveRemoteComputers([remote]);
    const state = { projectsDelayMs: 600, down: false, calls: [] as string[] };
    const back: string[] = [];
    const hub = await startHub({ fetchImpl: fakeRemote(state) as never, deadlineMs: 150, returnCheckMs: 50, onComputerBack: (c) => back.push(c.id), log: () => undefined });
    try {
      const first = await hub.get();
      assert.deepEqual(first.ids, ['local'], 'goes out without the late computer');
      assert.ok(first.ms < 500, `answered in ${Math.round(first.ms)} ms`);

      // L2: once the late answer lands, screens are told to fetch again.
      await sleep(700);
      assert.deepEqual(back, ['slow-1']);

      // The limit learned that this computer takes ~0.6 s here: the refetch waits for it.
      const second = await hub.get();
      assert.deepEqual(second.ids, ['local', 'remote']);
    } finally {
      await hub.close();
    }
  });
});

test('naru §11 L2: a computer that was off is announced once it answers again', async () => {
  await withDb(async () => {
    const remote: Remote = { id: 'off-1', name: 'OFF', origin: 'https://off.tail1.ts.net' };
    saveRemoteComputers([remote]);
    const state = { projectsDelayMs: 0, down: true, calls: [] as string[] };
    const back: string[] = [];
    const hub = await startHub({ fetchImpl: fakeRemote(state) as never, deadlineMs: 150, returnCheckMs: 40, onComputerBack: (c) => back.push(c.id), log: () => undefined });
    try {
      assert.deepEqual((await hub.get()).ids, ['local']);
      await sleep(150);
      assert.deepEqual(back, [], 'nothing to announce while it is still off');

      state.down = false;
      await sleep(200);
      assert.deepEqual(back, ['off-1'], 'announced exactly once');
      assert.deepEqual((await hub.get()).ids, ['local', 'remote']);
    } finally {
      await hub.close();
    }
  });
});

test('naru P1: the hub gzips a relayed history page for a screen that accepts it', async () => {
  const page = JSON.stringify({ success: true, data: { messages: Array.from({ length: 200 }, (_, i) => ({ id: `m${i}`, content: 'hello '.repeat(20) })) } });
  const fakeFetch = async (url: string) => {
    if (url.endsWith('/api/auth/tailscale')) return new Response(JSON.stringify({ token: 'T' }), { status: 200 });
    return new Response(page, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  };
  const computer = { id: 'gz-1', name: 'GZ', origin: 'https://gz.tail1.ts.net' };
  const app = express();
  app.get(/.*/, (request, response) => void relayHttp(computer, request, response, request.originalUrl, fakeFetch as never));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const port = (server.address() as { port: number }).port;
  const raw = (pathname: string, encoding: string) => new Promise<{ headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: pathname, headers: { 'accept-encoding': encoding } }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ headers: response.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
  try {
    const history = await raw('/api/providers/sessions/abc/messages?limit=20&offset=0', 'gzip');
    assert.equal(history.headers['content-encoding'], 'gzip');
    assert.equal(gunzipSync(history.body).toString('utf8'), page);
    assert.ok(history.body.length < page.length / 5, `${history.body.length} of ${page.length} bytes`);

    const plain = await raw('/api/providers/sessions/abc/messages', 'identity');
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(plain.body.toString('utf8'), page);

    const other = await raw('/api/projects', 'gzip');
    assert.equal(other.headers['content-encoding'], undefined, 'only the history reads are compressed');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
