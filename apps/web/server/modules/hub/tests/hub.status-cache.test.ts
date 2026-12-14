import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { createHubAggregateMiddleware, invalidateRemoteStatusCache } from '@/modules/hub/hub.aggregate.js';
import { resetHubHealth } from '@/modules/hub/hub.health.js';
import { saveRemoteComputers } from '@/modules/hub/hub.registry.js';
import { forgetRemoteToken } from '@/modules/hub/hub.tokens.js';

function invokeAggregate(
  middleware: ReturnType<typeof createHubAggregateMiddleware>,
  reqPath: string,
  localBody: unknown,
) {
  return new Promise<unknown>((resolve, reject) => {
    const req = { method: 'GET', path: reqPath, originalUrl: `/api${reqPath}`, query: {} };
    const res = {
      statusCode: 200,
      json(body: unknown) {
        resolve(body);
        return this;
      },
    };
    try {
      middleware(req as never, res as never, () => {
        res.json(localBody);
      });
    } catch (error) {
      reject(error);
    }
  });
}

test('hub remote status cache deduplicates concurrent polls, serves within TTL, and invalidates on demand', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-hub-cache-'));
  const prevPath = process.env.DATABASE_PATH;
  try {
    closeConnection();
    process.env.DATABASE_PATH = path.join(dir, 'auth.db');
    await initializeDatabase();
    resetHubHealth();
    forgetRemoteToken('rm-pc');
    invalidateRemoteStatusCache();

    saveRemoteComputers([{ id: 'rm-pc', name: 'RM', origin: 'https://rm.example.ts.net', addedAt: new Date().toISOString() }]);
    let statusCalls = 0;
    let runningCount = 1;
    const fetchImpl = (async (url: string) => {
      const headers = new Headers({ 'content-type': 'application/json' });
      if (String(url).endsWith('/api/auth/tailscale')) {
        return { ok: true, status: 200, headers, json: async () => ({ token: 'tok-rm' }) } as Response;
      }
      if (String(url).includes('/api/computer/status')) {
        statusCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return {
          ok: true,
          status: 200,
          headers,
          json: async () => ({
            pendingApprovals: 0,
            runningSessions: runningCount,
            sessionsAwaitingApproval: [],
            sessionsRunning: Array.from({ length: runningCount }, (_, i) => `rm-s-${i}`),
            sessionsBackground: [],
            sessionsFinishedUnread: [],
          }),
        } as Response;
      }
      return { ok: false, status: 404, headers, json: async () => ({}) } as Response;
    }) as typeof fetch;

    const middleware = createHubAggregateMiddleware({ fetchImpl, statusCacheTtlMs: 4_000 });
    const local = {
      pendingApprovals: 0,
      runningSessions: 0,
      sessionsAwaitingApproval: [],
      sessionsRunning: [],
      sessionsBackground: [],
      sessionsFinishedUnread: [],
    };

    // 3 concurrent clients share 1 remote fetch (in-flight dedup).
    const [a, b, c] = await Promise.all([
      invokeAggregate(middleware, '/computer/status', local),
      invokeAggregate(middleware, '/computer/status', local),
      invokeAggregate(middleware, '/computer/status', local),
    ]);
    assert.equal(statusCalls, 1);
    assert.equal((a as { runningSessions: number }).runningSessions, 1);
    assert.equal((b as { runningSessions: number }).runningSessions, 1);
    assert.equal((c as { runningSessions: number }).runningSessions, 1);

    // Next immediate call hits TTL cache (0 extra fetches).
    const d = await invokeAggregate(middleware, '/computer/status', local);
    assert.equal(statusCalls, 1);
    assert.equal((d as { runningSessions: number }).runningSessions, 1);

    // Live WebSocket invalidation forces fresh fetch immediately.
    runningCount = 2;
    invalidateRemoteStatusCache('rm-pc');
    const e = await invokeAggregate(middleware, '/computer/status', local);
    assert.equal(statusCalls, 2);
    assert.equal((e as { runningSessions: number }).runningSessions, 2);
  } finally {
    invalidateRemoteStatusCache();
    closeConnection();
    if (prevPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
