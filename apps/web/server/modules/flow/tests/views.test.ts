import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb, workLogDb } from '@/modules/database/index.js';
import { createDayDigests, createFlowRouter, dayRange, ingestTranscript, parseTopics } from '@/modules/flow/index.js';
import type { SummaryModel } from '@/modules/flow/index.js';

// naru (2026-11-03): "완료·숨기기" in the flow view, and the day's sessions grouped by topic.

const A = '55555555-6666-7777-8888-999999999999';
const B = '66666666-7777-8888-9999-aaaaaaaaaaaa';

async function withDb(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-flow-views-'));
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

const rows = (id: string, at: string, text: string) => [
  { type: 'user', sessionId: id, timestamp: at, message: { role: 'user', content: text } },
  { type: 'assistant', sessionId: id, timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: `${text} 했습니다.` }] } },
].map((row) => JSON.stringify(row)).join('\n') + '\n';

async function seed(dir: string, id: string) {
  const project = path.join(dir, 'repo');
  projectsDb.registerProject(project);
  const file = path.join(dir, `${id}.jsonl`);
  sessionsDb.createSession(id, 'claude', project, `세션 ${id.slice(0, 2)}`, new Date().toISOString(), new Date().toISOString(), file, 'auto');
  await writeFile(file, rows(id, new Date(Date.now() - 60 * 60 * 1000).toISOString(), '배포'));
  await ingestTranscript(file, id);
  return file;
}

test('a session marked done leaves the flow until a newer turn comes', async () => {
  await withDb(async (dir) => {
    const file = await seed(dir, A);
    const app = express().use('/api/flow', createFlowRouter({ boardSnapshot: () => null }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/flow`;
      const day = async () => ((await (await fetch(`${base}/day`)).json()) as { sessions: Array<{ sessionId: string; done: boolean }> }).sessions[0];
      assert.equal((await day()).done, false);
      const post = (done: boolean) => fetch(`${base}/sessions/${A}/done`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ done }) });
      assert.equal((await post(true)).status, 200);
      assert.equal((await day()).done, true);
      assert.equal(((await (await fetch(`${base}/sessions/${A}/turns`)).json()) as { done: boolean }).done, true);
      assert.equal((await post(false)).status, 200);
      assert.equal((await day()).done, false, 'undo');
      await post(true);
      await appendFile(file, rows(A, new Date(Date.now() + 60_000).toISOString(), '다시'));
      await ingestTranscript(file, A);
      assert.equal((await day()).done, false, 'a newer turn brings it back');
      assert.equal((await fetch(`${base}/sessions/nope/done`, { method: 'POST' })).status, 404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test('topics: unknown sessions dropped, a session in one topic only, empty topics gone', () => {
  const digest = parseTopics({ topics: [
    { name: '배포', line: '앱 배포', sessionIds: [A, 'unknown'] },
    { name: '중복', line: 'x', sessionIds: [A] },
    { name: '음성', line: '음성 수정', sessionIds: [B] },
  ] }, [A, B]);
  assert.deepEqual(digest?.topics.map((topic) => [topic.name, topic.sessionIds]), [['배포', [A]], ['음성', [B]]]);
  assert.equal(parseTopics({ topics: [] }, [A]), null);
});

test('topics are made once, then not regrouped within 10 minutes; other computers\' sessions are included', async () => {
  await withDb(async (dir) => {
    await seed(dir, A);
    const calls: string[] = [];
    const model = (async (prompt: string) => {
      calls.push(prompt);
      return { output: { topics: [{ name: '배포', line: '배포', sessionIds: [A, 'rm-1'] }] }, usage: { ms: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 0, route: 'subscription' as const } };
    }) as unknown as SummaryModel;
    const today = dayRange(undefined)!;
    const digests = createDayDigests({
      model, settings: () => ({ enabled: true, quietMinutes: 5, route: 'subscription' }), today: () => today,
      remoteTopicRows: async () => [{ sessionId: 'rm-1', title: '매크로', projectName: 'macro', computerName: 'RM', line: '배포 준비' }],
    });
    const first = digests.get<{ topics: Array<{ sessionIds: string[] }> }>({ kind: 'topics' }, today);
    assert.equal(first.building, true);
    await digests.rebuild({ kind: 'topics' }, today);
    assert.match(calls[0], /RM · macro · 매크로/);
    const made = digests.get<{ topics: Array<{ sessionIds: string[] }> }>({ kind: 'topics' }, today);
    assert.deepEqual(made.digest?.topics[0].sessionIds, [A, 'rm-1']);
    assert.equal(made.building, false, 'not again within 10 minutes');
    assert.equal(calls.length, 1);
    assert.ok(workLogDb.getDayDigest('topics', today.date));
  });
});
