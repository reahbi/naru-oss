import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type RequestHandler } from 'express';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { createHubAggregateMiddleware } from '@/modules/hub/hub.aggregate.js';
import { ownerOf } from '@/modules/hub/hub.index.js';
import { saveRemoteComputers } from '@/modules/hub/hub.registry.js';
import { createHubSearchMiddleware } from '@/modules/hub/hub.search.js';
import { rememberRemoteToken } from '@/modules/hub/hub.tokens.js';

async function withHubTestEnv(run: (tmpDir: string) => Promise<void>): Promise<void> {
  const prevDb = process.env.DATABASE_PATH;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-hub-search-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tmpDir, 'auth.db');
  await initializeDatabase();
  try {
    await run(tmpDir);
  } finally {
    saveRemoteComputers([]);
    closeConnection();
    if (prevDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDb;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

test('hub aggregates archived projects and archived sessions from remote computers and indexes their owners', async () => {
  await withHubTestEnv(async () => {
    const remoteComputer = { id: 'pc-win', name: 'WinDesktop', origin: 'https://win.tail.ts.net', addedAt: '2026-12-10T00:00:00.000Z' };
    saveRemoteComputers([remoteComputer]);
    rememberRemoteToken(remoteComputer.id, 'remote-jwt');

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/projects/archived')) {
        return new Response(JSON.stringify({
          success: true,
          data: {
            projects: [{
              projectId: '11111111-1111-4111-8111-111111111111',
              displayName: 'Remote Archived',
              fullPath: 'C:\\work\\remote-arch',
              isArchived: true,
              sessions: [{ id: '22222222-2222-4222-8222-222222222222' }],
            }],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.endsWith('/api/providers/sessions/archived')) {
        return new Response(JSON.stringify({
          success: true,
          data: {
            sessions: [{
              sessionId: '33333333-3333-4333-8333-333333333333',
              provider: 'claude',
              projectId: '44444444-4444-4444-8444-444444444444',
              projectPath: 'C:\\work\\active',
              projectDisplayName: 'WinProj',
              sessionTitle: 'Remote archived chat',
              lastActivity: '2026-12-10T15:00:00.000Z',
              isProjectArchived: false,
            }],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('not found', { status: 404 });
    };

    const app = express();
    app.use('/api', createHubAggregateMiddleware({ fetchImpl: fakeFetch, log: () => {} }));
    app.get('/api/projects/archived', (_req, res) => {
      res.json({ success: true, data: { projects: [{ projectId: 'local-arch-proj', displayName: 'Local Archived', fullPath: '/local/arch', isArchived: true, sessions: [] }] } });
    });
    app.get('/api/providers/sessions/archived', (_req, res) => {
      res.json({ success: true, data: { sessions: [{ sessionId: 'local-arch-sess', provider: 'claude', projectId: null, projectPath: '/local', projectDisplayName: 'Local', sessionTitle: 'Local archived', lastActivity: '2026-12-09T10:00:00.000Z', isProjectArchived: false }] } });
    });

    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const projectsRes = await (await fetch(`${base}/api/projects/archived`)).json() as any;
      assert.equal(projectsRes.data.projects.length, 2);
      const remoteProj = projectsRes.data.projects.find((p: any) => p.computerId === 'pc-win');
      assert.equal(remoteProj.computerName, 'WinDesktop');
      assert.equal(ownerOf('11111111-1111-4111-8111-111111111111'), 'pc-win');
      assert.equal(ownerOf('22222222-2222-4222-8222-222222222222'), 'pc-win');

      const sessionsRes = await (await fetch(`${base}/api/providers/sessions/archived`)).json() as any;
      assert.equal(sessionsRes.data.sessions.length, 2);
      // Sorted newest first: remote session (12-10) precedes local (12-09)
      assert.equal(sessionsRes.data.sessions[0].sessionId, '33333333-3333-4333-8333-333333333333');
      assert.equal(sessionsRes.data.sessions[0].computerName, 'WinDesktop');
      assert.equal(ownerOf('33333333-3333-4333-8333-333333333333'), 'pc-win');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});

test('hub search middleware enforces auth, merges local and remote SSE streams, and passes through scoped projectId queries', async () => {
  await withHubTestEnv(async (tmpDir) => {
    const localDir = path.join(tmpDir, 'local-proj');
    await fs.mkdir(localDir, { recursive: true });
    projectsDb.registerProject(localDir, 'MacProj');
    const localLog = path.join(tmpDir, 'local.jsonl');
    await fs.writeFile(localLog, `${JSON.stringify({
      type: 'user',
      sessionId: 'local-prov-1',
      timestamp: '2026-12-10T10:00:00.000Z',
      message: { role: 'user', content: '허브검색테스트 로컬 대화 내용' },
    })}\n`);
    sessionsDb.createSession('local-prov-1', 'claude', localDir, '허브검색테스트 로컬 제목', '2026-12-10T10:00:00.000Z', '2026-12-10T10:00:00.000Z', localLog);

    const remoteComputer = { id: 'pc-win', name: 'WinDesktop', origin: 'https://win.tail.ts.net', addedAt: '2026-12-10T00:00:00.000Z' };
    saveRemoteComputers([remoteComputer]);
    rememberRemoteToken(remoteComputer.id, 'remote-jwt');

    let remoteCalls = 0;
    const fakeFetch: typeof fetch = async () => {
      remoteCalls += 1;
      const ssePayload = [
        `event: title-results\ndata: ${JSON.stringify({ titleResults: [{ sessionId: '55555555-5555-4555-8555-555555555555', provider: 'codex', projectId: '66666666-6666-4666-8666-666666666666', projectDisplayName: 'WinProj', sessionTitle: '허브검색테스트 원격 제목', lastActivity: '2026-12-10T12:00:00.000Z' }] })}\n\n`,
        `event: result\ndata: ${JSON.stringify({ projectResult: { projectId: '66666666-6666-4666-8666-666666666666', projectName: 'C:\\win\\proj', projectDisplayName: 'WinProj', sessions: [{ sessionId: '55555555-5555-4555-8555-555555555555', provider: 'codex', sessionSummary: 'WinChat', matches: [{ role: 'user', snippet: '허브검색테스트 원격 본문', highlights: [{ start: 0, end: 7 }], timestamp: '2026-12-10T12:00:00.000Z', provider: 'codex' }] }] }, totalMatches: 1, scannedProjects: 1, totalProjects: 1 })}\n\n`,
        'event: done\ndata: {}\n\n',
      ].join('');
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(ssePayload));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    const requireAuth: RequestHandler = (req, res, next) => {
      if (req.query.token === 'valid') return next();
      res.status(401).json({ error: 'unauthorized' });
    };

    let passthroughCount = 0;
    const app = express();
    app.use('/api', createHubSearchMiddleware(requireAuth, { fetchImpl: fakeFetch }));
    app.get('/api/providers/search/sessions', (_req, res) => {
      passthroughCount += 1;
      res.status(200).json({ passthrough: true });
    });

    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      // 1. Unauthenticated request is rejected before hitting remotes
      const unauth = await fetch(`${base}/api/providers/search/sessions?q=${encodeURIComponent('허브검색테스트')}`);
      assert.equal(unauth.status, 401);
      assert.equal(remoteCalls, 0);

      // 2. Scoped projectId query bypasses fan-out
      const scoped = await fetch(`${base}/api/providers/search/sessions?q=${encodeURIComponent('허브검색테스트')}&projectId=abc&token=valid`);
      assert.equal(scoped.status, 200);
      assert.equal(passthroughCount, 1);
      assert.equal(remoteCalls, 0);

      // 3. Authenticated unscoped search merges local + remote results
      const mergedRes = await fetch(`${base}/api/providers/search/sessions?q=${encodeURIComponent('허브검색테스트')}&token=valid`);
      assert.equal(mergedRes.status, 200);
      const text = await mergedRes.text();
      assert.ok(text.includes('허브검색테스트 로컬 제목'));
      assert.ok(text.includes('허브검색테스트 원격 제목'));
      assert.ok(text.includes('허브검색테스트 로컬 대화 내용'));
      assert.ok(text.includes('허브검색테스트 원격 본문'));
      assert.ok(text.includes('"computerName":"WinDesktop"'));
      assert.ok(text.includes('event: done'));
      assert.equal(ownerOf('55555555-5555-4555-8555-555555555555'), 'pc-win');
      assert.equal(ownerOf('66666666-6666-4666-8666-666666666666'), 'pc-win');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});
