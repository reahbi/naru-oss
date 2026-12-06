import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express from 'express';

import { createNaruUpdateRouter, type NaruUpdateRouteDependencies } from '../naru-update.routes.js';

// Settings > Update on a computer on its own (a fresh open-source install, no hub) must fetch its own
// clone's origin, like the hub does; a computer under a hub must not (it gets bundles from the hub).
async function statusWith(deps: Partial<NaruUpdateRouteDependencies>, query = '?fetch=1') {
  const fetches: boolean[] = [];
  const commit = { commit: 'a'.repeat(40), date: '2026-11-27T00:00:00Z', subject: 'x' };
  const update = {
    target: async ({ fetch = false } = {}) => { fetches.push(fetch); return { target: commit, fetchError: null }; },
    version: async () => ({ ...commit, runningCommit: commit.commit, restartNeeded: false, dirty: false, update: null }),
    compare: async () => ({ behind: 0, ahead: 0 }),
  } as unknown as NaruUpdateRouteDependencies['update'];
  const app = express();
  app.use(express.json());
  app.use('/u', createNaruUpdateRouter({
    update,
    localComputer: () => ({ id: 'me', name: 'me' }),
    remoteComputers: () => [],
    remoteJson: async () => { throw new Error('unused'); },
    remoteRequest: async () => { throw new Error('unused'); },
    issueToken: () => 't',
    ...deps,
  }));
  const server = http.createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    const body = await (await fetch(`http://127.0.0.1:${port}/u/status${query}`)).json() as { isHub: boolean; checksOrigin: boolean };
    return { body, fetches };
  } finally {
    server.close();
  }
}

test('a computer on its own fetches its origin on "Check" and says so', async () => {
  const { body, fetches } = await statusWith({ checksOrigin: () => true });
  assert.equal(body.isHub, false);
  assert.equal(body.checksOrigin, true);
  assert.deepEqual(fetches, [true]);
});

test('a computer under a hub does not fetch (the hub sends its commits)', async () => {
  const { body, fetches } = await statusWith({ checksOrigin: () => false });
  assert.equal(body.checksOrigin, false);
  assert.deepEqual(fetches, [false]);
});

test('without the check, only the hub fetches (older wiring)', async () => {
  const { body, fetches } = await statusWith({});
  assert.equal(body.checksOrigin, false);
  assert.deepEqual(fetches, [false]);
});

test('no fetch unless asked, even on a computer on its own', async () => {
  const { fetches } = await statusWith({ checksOrigin: () => true }, '');
  assert.deepEqual(fetches, [false]);
});

test('scope=local returns the local computer immediately and marks remotes pending without calling them', async () => {
  const commit = { commit: 'a'.repeat(40), date: '2026-12-03T00:00:00Z', subject: 'latest' };
  const remoteCalls: Array<{ id: string; timeoutMs?: number }> = [];
  const update = {
    target: async () => ({ target: commit, fetchError: null }),
    version: async () => ({ ...commit, runningCommit: commit.commit, restartNeeded: false, dirty: false, update: null }),
    compare: async (c: string) => ({ behind: c === commit.commit ? 0 : 2, ahead: 0 }),
  } as unknown as NaruUpdateRouteDependencies['update'];
  const remotes = [
    { id: 'rm', name: 'RM', origin: 'https://rm.tail1.ts.net' },
    { id: 'air', name: 'MacBookAir', origin: 'https://air.tail1.ts.net' },
  ];
  const app = express();
  app.use(express.json());
  app.use('/u', createNaruUpdateRouter({
    update,
    localComputer: () => ({ id: 'hub', name: 'Mac Studio' }),
    remoteComputers: () => remotes,
    remoteJson: async (computer, _path, timeoutMs) => {
      remoteCalls.push({ id: computer.id, timeoutMs });
      if (computer.id === 'air') throw new Error('The operation was aborted due to timeout');
      return { commit: 'b'.repeat(40), date: '2026-12-02T00:00:00Z', subject: 'old', runningCommit: 'b'.repeat(40), restartNeeded: false, dirty: false, update: null } as never;
    },
    remoteRequest: async () => { throw new Error('unused'); },
    issueToken: () => 't',
  }));
  const server = http.createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}/u`;

    const fast = await (await fetch(`${base}/status?scope=local`)).json() as {
      isHub: boolean;
      computers: Array<{ id: string; isLocal: boolean; pending?: boolean; reachable: boolean }>;
    };
    assert.equal(fast.isHub, true);
    assert.equal(remoteCalls.length, 0, 'scope=local must not block on remote computers');
    assert.deepEqual(
      fast.computers.map((c) => ({ id: c.id, isLocal: c.isLocal, pending: Boolean(c.pending), reachable: c.reachable })),
      [
        { id: 'hub', isLocal: true, pending: false, reachable: true },
        { id: 'rm', isLocal: false, pending: true, reachable: false },
        { id: 'air', isLocal: false, pending: true, reachable: false },
      ],
    );

    const rmRow = await (await fetch(`${base}/computer/rm`)).json() as { id: string; reachable: boolean; behind: number | null; pending?: boolean };
    assert.equal(rmRow.id, 'rm');
    assert.equal(rmRow.reachable, true);
    assert.equal(rmRow.behind, 2);
    assert.equal(rmRow.pending, undefined);
    assert.equal(remoteCalls.length, 1);
    assert.equal(remoteCalls[0].id, 'rm');
    assert.ok((remoteCalls[0].timeoutMs ?? 0) > 0 && (remoteCalls[0].timeoutMs ?? 99_999) <= 6_000);

    const airRow = await (await fetch(`${base}/computer/air`)).json() as { id: string; reachable: boolean; supported: boolean; error?: string };
    assert.equal(airRow.id, 'air');
    assert.equal(airRow.reachable, false);
    assert.equal(airRow.supported, true);
    assert.match(airRow.error ?? '', /timeout/i);

    const hubRow = await (await fetch(`${base}/computer/hub`)).json() as { id: string; isLocal: boolean; reachable: boolean };
    assert.equal(hubRow.id, 'hub');
    assert.equal(hubRow.isLocal, true);
    assert.equal(hubRow.reachable, true);

    const missing = await fetch(`${base}/computer/unknown`);
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});
