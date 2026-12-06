import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { createHubAggregateMiddleware } from '@/modules/hub/hub.aggregate.js';
import { DOWN_MS, PROBE_GAP_MS, answering, isDown, markDown, resetHubHealth } from '@/modules/hub/hub.health.js';
import { saveRemoteComputers } from '@/modules/hub/hub.registry.js';
import { remoteJson } from '@/modules/hub/hub.relay.js';

/**
 * naru (2026-11-01): one switched-off computer made every gathered list wait out
 * the 10 s timeout — the phone took about a minute to refresh. A computer that
 * did not answer is now skipped and probed in the background.
 */

const UP = { id: 'up-1', name: 'DESKTOP', origin: 'https://desktop-x.tail1.ts.net' };
const DOWN = { id: 'down-1', name: 'MacBookAir', origin: 'https://air-x.tail1.ts.net' };

async function withDb(run: () => Promise<void> | void) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-hub-health-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    await run();
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a computer that did not answer is skipped and probed once, and comes back when it answers', async () => {
  resetHubHealth();
  const probes: string[] = [];
  let alive = false;
  const fakeFetch = async (url: string) => {
    probes.push(url);
    if (!alive) throw new TypeError('fetch failed');
    return new Response('{}', { status: 200 });
  };
  const now = Date.now();
  markDown(DOWN.id, now);
  assert.deepEqual(answering([UP, DOWN], fakeFetch as never, now).map((c) => c.id), ['up-1']);
  assert.deepEqual(answering([UP, DOWN], fakeFetch as never, now).map((c) => c.id), ['up-1']);
  await tick();
  assert.deepEqual(probes, ['https://air-x.tail1.ts.net/api/auth/status'], 'one probe, not one per request');
  assert.ok(isDown(DOWN.id), 'a failed probe keeps it down');

  alive = true;
  const later = now + PROBE_GAP_MS;
  answering([UP, DOWN], fakeFetch as never, later);
  await tick();
  assert.equal(probes.length, 2);
  assert.ok(!isDown(DOWN.id, later), 'an answer brings it back');
  assert.deepEqual(answering([UP, DOWN], fakeFetch as never, later).map((c) => c.id), ['up-1', 'down-1']);
});

test('being skipped ends by itself after DOWN_MS', () => {
  resetHubHealth();
  const now = Date.now();
  markDown(DOWN.id, now);
  assert.ok(isDown(DOWN.id, now + DOWN_MS - 1));
  assert.ok(!isDown(DOWN.id, now + DOWN_MS));
});

test('no answer marks the computer down; an HTTP error does not', async () => {
  resetHubHealth();
  const silent = async (url: string) => {
    if (url.endsWith('/api/auth/tailscale')) return new Response(JSON.stringify({ token: 'T' }), { status: 200 });
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  await assert.rejects(remoteJson({ ...DOWN, id: 'silent' }, '/api/projects', silent as never));
  assert.ok(isDown('silent'));

  const refusing = async (url: string) => {
    if (url.endsWith('/api/auth/tailscale')) return new Response(JSON.stringify({ token: 'T' }), { status: 200 });
    return new Response('nope', { status: 500 });
  };
  await assert.rejects(remoteJson({ ...UP, id: 'refusing' }, '/api/projects', refusing as never));
  assert.ok(!isDown('refusing'), 'it answered — it is there');
});

test('remoteJson timeout also bounds the initial tailscale token exchange', async () => {
  resetHubHealth();
  const keepAlive = setTimeout(() => undefined, 2_000);
  const hangingToken = async (_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')), { once: true });
  });
  const startedAt = Date.now();
  try {
    await assert.rejects(remoteJson({ ...DOWN, id: 'hanging-token' }, '/api/naru-update/version', hangingToken as never, 80));
  } finally {
    clearTimeout(keepAlive);
  }
  assert.ok(Date.now() - startedAt < 1000, 'token exchange must respect the caller timeout');
  assert.ok(isDown('hanging-token'));
});

test('a gathered list stops asking a computer that did not answer', async () => {
  resetHubHealth();
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    if (url.startsWith(DOWN.origin)) {
      asked.push(url);
      throw new TypeError('fetch failed');
    }
    if (url.endsWith('/api/auth/tailscale')) return new Response(JSON.stringify({ token: 'T' }), { status: 200 });
    return new Response(JSON.stringify([{ name: 'remote-project' }]), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    await withDb(async () => {
      saveRemoteComputers([UP, DOWN]);
      const app = express();
      app.use('/api', createHubAggregateMiddleware());
      app.get('/api/projects', (_request, response) => response.json([{ name: 'local-project' }]));
      const server = app.listen(0);
      const port = (server.address() as { port: number }).port;
      try {
        const first = await (await realFetch(`http://127.0.0.1:${port}/api/projects`)).json() as Array<{ name: string }>;
        assert.deepEqual(first.map((p) => p.name), ['local-project', 'remote-project']);
        const askedFirst = asked.length;
        assert.ok(askedFirst >= 1, 'the first gather tried the computer');

        const second = await (await realFetch(`http://127.0.0.1:${port}/api/projects`)).json() as Array<{ name: string }>;
        assert.deepEqual(second.map((p) => p.name), ['local-project', 'remote-project']);
        await tick();
        // The second gather does not ask it; at most the background probe does.
        assert.ok(asked.slice(askedFirst).every((url) => url.endsWith('/api/auth/status')), asked.join(', '));
        assert.ok(asked.length - askedFirst <= 1);
      } finally {
        server.close();
      }
    });
  } finally {
    globalThis.fetch = realFetch;
    resetHubHealth();
  }
});
