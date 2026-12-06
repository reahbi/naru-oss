import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { indexRemoteProjects, ownerOf, ownerOfPath } from '@/modules/hub/hub.index.js';
import { listRemoteComputers, listUpdateComputers, listUpdateOnlyComputers, normalizeRemoteOrigin, refreshRemoteNames, saveRemoteComputers, saveUpdateOnlyComputers, setRemoteComputersListener } from '@/modules/hub/hub.registry.js';
import { relayHttp } from '@/modules/hub/hub.relay.js';
import { remoteTargetFor, withoutHubToken } from '@/modules/hub/hub.routing.js';

async function withDb(run: () => Promise<void> | void) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-hub-'));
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

const WIN = { id: 'win-1', name: 'DESKTOP', origin: 'https://desktop-x.tail1.ts.net' };
const PROJECT = '11111111-2222-4333-8444-555555555555';
const SESSION = '66666666-7777-4888-9999-aaaaaaaaaaaa';

test('the hub only relays to https tailnet names', () => {
  assert.equal(normalizeRemoteOrigin('desktop-x.tail1.ts.net'), 'https://desktop-x.tail1.ts.net');
  assert.equal(normalizeRemoteOrigin('https://Desktop-X.tail1.ts.net/'), 'https://desktop-x.tail1.ts.net');
  assert.equal(normalizeRemoteOrigin('http://desktop-x.tail1.ts.net'), null);
  assert.equal(normalizeRemoteOrigin('https://evil.example.com'), null);
  assert.equal(normalizeRemoteOrigin('https://desktop-x.tail1.ts.net/path'), null);
  assert.equal(normalizeRemoteOrigin('https://user@desktop-x.tail1.ts.net'), null);
});

test('an update-only computer gets Settings > Update but stays out of the relayed list', async () => {
  await withDb(async () => {
    const LAPTOP = { id: 'mac-2', name: 'MacBookAir', origin: 'https://macbook-x.tail1.ts.net' };
    saveRemoteComputers([WIN]);
    saveUpdateOnlyComputers([LAPTOP, { ...WIN, name: 'duplicate' }]);
    assert.deepEqual(listRemoteComputers().map((c) => c.id), ['win-1']);
    assert.deepEqual(listUpdateComputers().map((c) => c.name), ['DESKTOP', 'MacBookAir']);
  });
});

test('ids and folders of another computer route there; local and unknown ones stay', async () => {
  await withDb(async () => {
    saveRemoteComputers([WIN]);
    indexRemoteProjects(WIN, [{ projectId: PROJECT, fullPath: 'C:\\Users\\alex\\naru-scratch', sessions: [{ id: SESSION }] }]);
    assert.equal(ownerOf(SESSION), 'win-1');
    assert.equal(ownerOfPath('C:\\Users\\alex\\naru-scratch\\src\\a.ts'), 'win-1');
    assert.equal(ownerOfPath('C:\\Users\\alex\\naru-scratch-other'), null);
    const req = (p: string, query: Record<string, unknown> = {}, body?: unknown) => ({ path: p, query, body }) as unknown as express.Request;
    assert.equal((await remoteTargetFor(req(`/providers/sessions/${SESSION}/messages`)))?.id, 'win-1');
    assert.equal((await remoteTargetFor(req('/git/status', { project: PROJECT })))?.id, 'win-1');
    assert.equal((await remoteTargetFor(req('/git/commit', {}, { project: PROJECT, message: 'x' })))?.id, 'win-1');
    assert.equal((await remoteTargetFor(req('/providers/sessions', {}, { projectPath: 'C:\\Users\\alex\\naru-scratch', provider: 'claude' })))?.id, 'win-1');
    assert.equal(await remoteTargetFor(req('/projects')), null);
    assert.equal(withoutHubToken('/api/x?token=MAC&a=1'), '/api/x?a=1');
  });
});

test('a relayed request carries the hub token for that computer, never the browser token, and keeps refreshed tokens', async () => {
  const calls: Array<{ url: string; auth: string | null }> = [];
  const fakeFetch = async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url, auth: headers.get('authorization') });
    if (url.endsWith('/api/auth/tailscale')) return new Response(JSON.stringify({ token: 'WIN-JWT' }), { status: 200 });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json', 'x-refreshed-token': 'WIN-JWT-2' } });
  };
  const app = express();
  app.use(express.json());
  app.get('/api/thing', (request, response) => void relayHttp({ ...WIN, id: 'win-relay' }, request, response, '/api/thing?x=1', fakeFetch as never));
  const server = app.listen(0);
  const port = (server.address() as { port: number }).port;
  const reply = await fetch(`http://127.0.0.1:${port}/api/thing`, { headers: { Authorization: 'Bearer MAC-JWT' } });
  server.close();
  assert.equal(reply.status, 200);
  assert.equal(reply.headers.get('x-refreshed-token'), null, 'the other computer\'s token is not handed to the browser');
  assert.equal(reply.headers.get('x-naru-computer'), 'win-relay');
  assert.deepEqual(calls.map((c) => c.url), ['https://desktop-x.tail1.ts.net/api/auth/tailscale', 'https://desktop-x.tail1.ts.net/api/thing?x=1']);
  assert.equal(calls[1].auth, 'Bearer WIN-JWT');
  assert.ok(!calls.some((c) => c.auth?.includes('MAC')));
});

test('adding or removing a computer tells the listener (the screens refresh without a reload)', async () => {
  await withDb(async () => {
    const told: string[][] = [];
    setRemoteComputersListener(({ added }) => { told.push(added.map((c) => c.id)); });
    try {
      saveRemoteComputers([WIN]);
      // Saving again with one more names only the new one.
      const RM = { id: 'rm-1', name: 'RM', origin: 'https://rm.tail1.ts.net' };
      saveRemoteComputers([WIN, RM]);
      // A removal is told too, with nothing added.
      saveRemoteComputers([RM]);
      saveUpdateOnlyComputers([]);
      assert.deepEqual(told, [['win-1'], ['rm-1'], [], []]);
      // A listener that throws does not break saving.
      setRemoteComputersListener(() => { throw new Error('boom'); });
      saveRemoteComputers([]);
      assert.deepEqual(listRemoteComputers(), []);
    } finally {
      setRemoteComputersListener(null);
    }
  });
});

test('one-list: a computer renamed on its own is renamed on the hub; off ones and other ids keep their names', async () => {
  await withDb(async () => {
    const RM = { id: 'rm-1', name: 'RM', origin: 'https://rm.tail1.ts.net' };
    const AIR = { id: 'air-1', name: 'old-MacBookAir', origin: 'https://air.tail1.ts.net' };
    const OFF = { id: 'off-1', name: 'Off', origin: 'https://off.tail1.ts.net' };
    saveRemoteComputers([WIN, RM, OFF]);
    saveUpdateOnlyComputers([AIR]);
    const changes: unknown[] = [];
    setRemoteComputersListener((change) => changes.push(change));
    const fetchImpl = (async (url: string) => {
      if (url.startsWith(WIN.origin)) return Response.json({ id: WIN.id, name: '집 Windows' });
      if (url.startsWith(RM.origin)) return Response.json({ id: 'someone-else', name: 'Impostor' });
      if (url.startsWith(AIR.origin)) return Response.json({ id: AIR.id, name: 'Air' });
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    try {
      assert.equal(await refreshRemoteNames(fetchImpl), 2);
      assert.deepEqual(listRemoteComputers().map((c) => c.name), ['집 Windows', 'RM', 'Off']);
      assert.deepEqual(listUpdateOnlyComputers().map((c) => c.name), ['Air']);
      assert.equal(changes.length, 2);
      // Nothing new: nothing saved, nobody told.
      assert.equal(await refreshRemoteNames(fetchImpl), 0);
      assert.equal(changes.length, 2);
    } finally {
      setRemoteComputersListener(null);
    }
  });
});
