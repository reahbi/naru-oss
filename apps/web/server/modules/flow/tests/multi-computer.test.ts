import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { createDayDigests, createSummarizer, dayRange, ingestTranscript } from '@/modules/flow/index.js';
import type { SummaryModel } from '@/modules/flow/index.js';
import { createHubAggregateMiddleware } from '@/modules/hub/hub.aggregate.js';
import { resetHubHealth } from '@/modules/hub/hub.health.js';
import { saveRemoteComputers } from '@/modules/hub/hub.registry.js';

// naru (M10 step 5, specs/flow.md §9): each computer keeps its own work log; the hub lays the days side by side.

const SID = '44444444-5555-6666-7777-888888888888';
const realFetch = globalThis.fetch;

async function withDb(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-flow-hub-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    await run(dir);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test('the hub merges another computer\'s day into the map, tagged with that computer', async () => {
  resetHubHealth();
  const RM = { id: 'rm-1', name: 'RM', origin: 'https://rm-x.tail1.ts.net' };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    if (url.endsWith('/api/auth/tailscale')) return new Response(JSON.stringify({ token: 'T' }), { status: 200 });
    if (url.includes('/api/flow/day')) {
      return new Response(JSON.stringify({ date: '2026-11-02', sessions: [{ sessionId: 'remote-session', projectPath: 'C:\\macro', status: 'running', lastEndedAt: '2026-11-02T10:00:00.000Z' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    await withDb(async () => {
      saveRemoteComputers([RM]);
      const app = express();
      app.use('/api', createHubAggregateMiddleware());
      app.get('/api/flow/day', (_request, response) => response.json({ date: '2026-11-02', sessions: [{ sessionId: 'local-session', projectPath: '/repo', status: 'idle', lastEndedAt: '2026-11-02T09:00:00.000Z' }] }));
      const server = app.listen(0);
      try {
        const port = (server.address() as { port: number }).port;
        const day = await (await realFetch(`http://127.0.0.1:${port}/api/flow/day?date=2026-11-02`)).json() as { sessions: Array<{ sessionId: string; computerId?: string; computerName?: string }> };
        assert.deepEqual(day.sessions.map((row) => [row.sessionId, row.computerName ?? null]), [['remote-session', 'RM'], ['local-session', null]], 'newest first, the remote one labelled');
      } finally {
        server.close();
      }
    });
  } finally {
    globalThis.fetch = realFetch;
    resetHubHealth();
  }
});

function model(handler: (system: string) => unknown): SummaryModel & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (_prompt: string, _route: string, job?: { system: string }) => {
    calls.push(job?.system?.slice(0, 6) ?? 'turns');
    return { output: handler(job?.system ?? ''), usage: { ms: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 0, route: 'subscription' as const } };
  }) as unknown as SummaryModel & { calls: string[] };
  fn.calls = calls;
  return fn;
}

const answers = (system: string) => {
  if (system.startsWith('여러 컴퓨터')) return { sentence: 'Mac은 로그인, RM은 매크로.' };
  if (system.startsWith('한 컴퓨터')) return { sentence: 'Mac은 로그인 수정.', projects: [] };
  if (system.startsWith('한 프로젝트')) return { sentence: 'p', waiting: [], sessions: [], decisions: [], outputs: [] };
  return { turns: [], title: 't', topicChanged: false, status: 's', next: '', waiting: '' };
};

async function seed(dir: string) {
  const project = path.join(dir, 'repo');
  projectsDb.registerProject(project);
  const file = path.join(dir, `${SID}.jsonl`);
  sessionsDb.createSession(SID, 'claude', project, 'x', new Date().toISOString(), new Date().toISOString(), file, 'auto');
  const at = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  await writeFile(file, [
    { type: 'user', sessionId: SID, timestamp: at, message: { role: 'user', content: '하나' } },
    { type: 'assistant', sessionId: SID, timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: '했습니다.' }] } },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n');
  await ingestTranscript(file, SID);
}

test('one computer: the whole day is this computer\'s day, with no extra call', async () => {
  await withDb(async (dir) => {
    await seed(dir);
    const fake = model(answers);
    const settings = () => ({ enabled: true, quietMinutes: 5, route: 'subscription' as const });
    await createSummarizer({ model: fake, settings }).summarize(SID);
    const today = dayRange(undefined)!;
    const digests = createDayDigests({ language: () => 'ko', model: fake, settings, today: () => today, localName: () => 'Mac' });
    await digests.rebuild({ kind: 'overall' }, today);
    const view = digests.get<{ sentence: string; computers: Array<{ name: string }> }>({ kind: 'overall' }, today, { autoBuild: false });
    assert.equal(view.digest?.sentence, 'Mac은 로그인 수정.');
    assert.deepEqual(view.digest?.computers.map((item) => item.name), ['Mac']);
    assert.equal(fake.calls.filter((call) => call.startsWith('여러')).length, 0, 'no overall call for one computer');
  });
});

test('several computers: the hub writes one sentence over their own days', async () => {
  await withDb(async (dir) => {
    await seed(dir);
    const fake = model(answers);
    const settings = () => ({ enabled: true, quietMinutes: 5, route: 'subscription' as const });
    await createSummarizer({ model: fake, settings }).summarize(SID);
    const today = dayRange(undefined)!;
    const digests = createDayDigests({
      language: () => 'ko',
      model: fake, settings, today: () => today, localName: () => 'Mac',
      remoteDays: async () => [
        { computerId: 'rm-1', name: 'RM', digest: { sentence: 'RM은 매크로.', projects: [{ projectPath: 'C:\\macro', line: '매크로 구현', waiting: ['검토'] }] }, madeAt: new Date().toISOString() },
        { computerId: 'off-1', name: 'Off', digest: null, madeAt: null },
      ],
    });
    await digests.rebuild({ kind: 'overall' }, today);
    const view = digests.get<{ sentence: string; computers: Array<{ name: string; digest: unknown }> }>({ kind: 'overall' }, today, { autoBuild: false });
    assert.equal(view.digest?.sentence, 'Mac은 로그인, RM은 매크로.');
    assert.deepEqual(view.digest?.computers.map((item) => item.name), ['Mac', 'RM'], 'a computer without a day is left out');
    assert.equal(fake.calls.filter((call) => call.startsWith('여러')).length, 1);
  });
});
