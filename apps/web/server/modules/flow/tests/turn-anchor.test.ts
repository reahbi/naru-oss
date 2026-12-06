import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, getConnection, initializeDatabase, projectsDb, sessionsDb, workLogDb } from '@/modules/database/index.js';
import {
  DEFAULT_PREVIEW_DOMAINS,
  keepPreviewLinks,
  backfillWorkLog,
  createFlowRouter,
  ingestTranscript,
  normalizeDomain,
  normalizeDomainList,
  parseTurns,
  previewLinksIn,
  pruneWorkLog,
  readSummarizerSettings,
  recordTurnStop,
  setTurnStopListener,
  writeSummarizerSettings,
} from '@/modules/flow/index.js';
import type { Summarizer } from '@/modules/flow/index.js';

// naru (M11, docs/specs/everyday-flow.md §5.7, §5.8): each work-log turn knows
// the chat message that opened it (anchor), the results it pointed at (links),
// and whether the user stopped it in naru.

const SID = '21111111-2222-3333-4444-555555555555';

let clock = Date.parse('2026-11-04T01:00:00.000Z');
const at = (seconds = 30) => {
  clock += seconds * 1000;
  return new Date(clock).toISOString();
};
const base = { sessionId: SID, isSidechain: false };
const prompt = (text: string, uuid?: string) => ({ ...base, type: 'user', uuid, timestamp: at(), message: { role: 'user', content: text } });
const reply = (content: unknown[]) => ({ ...base, type: 'assistant', uuid: `a-${clock}`, timestamp: at(), message: { role: 'assistant', content } });
const result = (id: string, content: string, isError = false) => ({ ...base, type: 'user', uuid: `r-${clock}`, timestamp: at(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });
const text = (value: string) => ({ type: 'text', text: value });
const tool = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input });
const jsonl = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';

function asLines(content: string) {
  const lines: Array<{ offset: number; text: string }> = [];
  const buffer = Buffer.from(content);
  let start = 0;
  for (let i = buffer.indexOf(10); i !== -1; i = buffer.indexOf(10, start)) {
    lines.push({ offset: start, text: buffer.toString('utf8', start, i) });
    start = i + 1;
  }
  return lines;
}

async function withDb(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-anchor-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    await run(dir);
  } finally {
    setTurnStopListener(null);
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

function setUpSession(dir: string) {
  const project = path.join(dir, 'repo');
  projectsDb.registerProject(project);
  const file = path.join(dir, `${SID}.jsonl`);
  sessionsDb.createSession(SID, 'claude', project, 'Untitled', new Date().toISOString(), new Date().toISOString(), file, 'auto');
  return file;
}

test('preview links: deploy hosts count; the tailnet, docs and lookalikes do not', () => {
  const reply = [
    '배포했습니다: https://naru-demo.pages.dev/.',
    '미리보기는 [여기](https://feature-x.naru.vercel.app/settings?tab=1) 에서,',
    '`https://app.netlify.app/` 와 http://mac.tail1234.ts.net:3001/flow',
    '참고: https://developers.cloudflare.com/pages/ https://github.com/a/b/issues/1',
    '가짜: https://pages.dev.evil.com/x https://notvercel.app/',
    '같은 것 다시: https://naru-demo.pages.dev',
  ].join('\n');
  assert.deepEqual(previewLinksIn(reply), [
    'https://naru-demo.pages.dev',
    'https://feature-x.naru.vercel.app/settings?tab=1',
    'https://app.netlify.app',
  ]);
  // The tailnet counts only when the user adds it (2026-11-04: its chips were the NAS, not previews).
  assert.ok(previewLinksIn(reply, [...DEFAULT_PREVIEW_DOMAINS, 'ts.net']).includes('http://mac.tail1234.ts.net:3001/flow'));
  assert.deepEqual(previewLinksIn('https://staging.example.com/a 와 https://example.com', ['example.com']), ['https://staging.example.com/a', 'https://example.com']);
});

test('preview domains: what the user typed is reduced to a host; defaults are not stored twice', () => {
  assert.equal(normalizeDomain('*.Example.com'), 'example.com');
  assert.equal(normalizeDomain('https://preview.example.com:8443/path'), 'preview.example.com');
  assert.equal(normalizeDomain('.fly.dev'), 'fly.dev');
  assert.equal(normalizeDomain('not a domain'), null);
  assert.equal(normalizeDomain(''), null);
  assert.deepEqual(normalizeDomainList(['fly.dev', 'FLY.dev', 'pages.dev', 'bad host', 3]), ['fly.dev']);
});

test('a turn keeps its prompt row uuid as anchor and at most 3 links, the newest winning', () => {
  const turns = parseTurns(asLines(jsonl([
    prompt('배포해 줘', 'u-first'),
    reply([text('먼저 https://one.pages.dev 와 https://two.pages.dev 로 올렸습니다.'), tool('b1', 'Bash', { command: 'wrangler deploy' })]),
    result('b1', 'Deployed https://not-from-a-reply.pages.dev'),
    reply([text('다시 올렸습니다: https://three.pages.dev, https://four.pages.dev 그리고 https://one.pages.dev')]),
    prompt('<task-notification>\n<task-id>x</task-id>', 'u-notification'),
    prompt('다음', 'u-second'),
    reply([text('문서: https://vercel.com/docs')]),
    prompt('uuid 없는 옛 행'),
    reply([text('네.')]),
  ])), { sessionId: SID, projectPath: null, firstIndex: 0 });
  assert.equal(turns.length, 3);
  assert.equal(turns[0].anchor, 'u-first');
  assert.deepEqual(turns[0].links, ['https://three.pages.dev', 'https://four.pages.dev', 'https://one.pages.dev'], 'a tool output is not a reply; the last three named win');
  assert.equal(turns[1].anchor, 'u-second', 'a task notification opens no turn, so it is never an anchor');
  assert.deepEqual(turns[1].links, []);
  assert.equal(turns[2].anchor, null);
});

test('a turn that ends on a killed command was stopped; one that went on after it was not', () => {
  const turns = parseTurns(asLines(jsonl([
    prompt('오래 걸리는 것', 'u1'),
    reply([tool('k1', 'Bash', { command: 'sleep 300' })]),
    result('k1', 'Exit code 137\n\n[killed]', true),
    prompt('다시', 'u2'),
    reply([tool('k2', 'Bash', { command: 'npm test' })]),
    result('k2', 'Exit code 137\n\n[killed]', true),
    reply([text('메모리가 모자라 죽었습니다. 나눠서 돌렸습니다.')]),
    prompt('마지막', 'u3'),
    reply([tool('k3', 'Bash', { command: 'sleep 300' })]),
    result('k3', 'Exit code 137\n\n[killed]', true),
  ])), { sessionId: SID, projectPath: null, firstIndex: 0 });
  assert.deepEqual(turns.map((turn) => turn.outcome), ['stopped', 'done', 'stopped']);
});

test('naru Stop is kept by the server: the turn reads stopped now and after every re-parse', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 30 * 60_000;
    const file = setUpSession(dir);
    const told: string[] = [];
    setTurnStopListener((sessionId) => told.push(sessionId));

    // Stopped while thinking: the transcript has nothing that says so.
    await writeFile(file, jsonl([prompt('첫 일', 'u1'), reply([text('끝났습니다.')]), prompt('둘째 일', 'u2'), reply([text('살펴보겠습니다.')])]));
    await ingestTranscript(file, SID);
    assert.equal(workLogDb.listTurns(SID)[1].outcome, 'done');

    const stoppedAt = at(5);
    assert.equal(recordTurnStop(SID, stoppedAt), true);
    assert.deepEqual(told, [SID], 'the list line and flow view are told');
    assert.deepEqual(workLogDb.listTurns(SID).map((turn) => turn.outcome), ['done', 'stopped'], 'only the turn the stop fell in');

    // The CLI still writes a row or two; the open turn is re-read and stays stopped.
    await appendFile(file, jsonl([{ ...base, type: 'attachment', timestamp: at(1) }, reply([text('그리고 한 줄 더.')])]));
    await ingestTranscript(file, SID);
    assert.equal(workLogDb.listTurns(SID)[1].outcome, 'stopped');

    // A new prompt closes it; the stop does not spill into the next turn.
    await appendFile(file, jsonl([prompt('셋째 일', 'u3'), reply([text('했습니다.')])]));
    await ingestTranscript(file, SID);
    assert.deepEqual(workLogDb.listTurns(SID).map((turn) => turn.outcome), ['done', 'stopped', 'done']);

    // Read again from the start (as after the migration): still stopped.
    getConnection().prepare('DELETE FROM work_log_files').run();
    await ingestTranscript(file, SID);
    assert.deepEqual(workLogDb.listTurns(SID).map((turn) => turn.outcome), ['done', 'stopped', 'done']);
  });
});

test('a stop recorded before the turn was ever read is applied when it is', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 30 * 60_000;
    const file = setUpSession(dir);
    const rows = [prompt('하나', 'u1'), reply([tool('b1', 'Bash', { command: 'sleep 9' })])];
    assert.equal(recordTurnStop(SID, at(2)), false, 'no row to change yet');
    await writeFile(file, jsonl(rows));
    await ingestTranscript(file, SID);
    assert.equal(workLogDb.listTurns(SID)[0].outcome, 'stopped');
    // An error or limit outcome is not hidden by a stop.
    getConnection().prepare("UPDATE work_log SET outcome = 'limit' WHERE session_id = ?").run(SID);
    recordTurnStop(SID, at(1));
    assert.equal(workLogDb.listTurns(SID)[0].outcome, 'limit');
    // Old stops go with the retention prune.
    pruneWorkLog(-1);
    assert.equal(workLogDb.listStops(SID, '0').length, 0);
  });
});

test('upgrade: a log made before anchors is re-read from the start by the backfill, summaries kept, no summary asked', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 60 * 60_000;
    const file = setUpSession(dir);
    await writeFile(file, jsonl([
      prompt('미리보기 올려 줘', 'u-a'),
      reply([text('올렸습니다: https://demo.pages.dev')]),
      prompt('고마워', 'u-b'),
      reply([text('네.')]),
    ]));
    await ingestTranscript(file, SID);
    getConnection().prepare("UPDATE work_log SET head = '미리보기 배포', kind = 'deploy', summarized_at = ? WHERE session_id = ? AND turn_index = 0").run(new Date().toISOString(), SID);

    // What a database of the previous version looks like: no anchor/links, the file fully read.
    const db = getConnection();
    db.exec('DROP INDEX IF EXISTS idx_work_log_anchor');
    db.exec('ALTER TABLE work_log DROP COLUMN anchor');
    db.exec('ALTER TABLE work_log DROP COLUMN links');
    assert.ok(workLogDb.getFile(file), 'the file counts as read');

    closeConnection();
    await initializeDatabase();
    assert.equal(workLogDb.getFile(file), null, 'the migration forgets where each transcript was read to');
    assert.equal(workLogDb.listTurns(SID)[0].anchor, null);

    const filled = await backfillWorkLog();
    assert.equal(filled.files, 1);
    const turns = workLogDb.listTurns(SID);
    assert.deepEqual(turns.map((turn) => turn.anchor), ['u-a', 'u-b']);
    assert.deepEqual(JSON.parse(turns[0].links), ['https://demo.pages.dev']);
    assert.equal(turns[0].head, '미리보기 배포', 'the summary survives the re-read');
    assert.equal(turns[0].kind, 'deploy');

    // Starting again on the new schema does not read everything once more.
    closeConnection();
    await initializeDatabase();
    assert.ok(workLogDb.getFile(file));
  });
});

test('domains added in the settings are used for the next read', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 30 * 60_000;
    const file = setUpSession(dir);
    assert.deepEqual(readSummarizerSettings().previewDomains, []);
    assert.deepEqual(writeSummarizerSettings({ previewDomains: ['*.fly.dev', 'vercel.app'] }).previewDomains, ['fly.dev']);
    assert.equal(readSummarizerSettings().enabled, true, 'the other settings stay');
    await writeFile(file, jsonl([prompt('올려', 'u1'), reply([text('https://naru.fly.dev 와 https://x.vercel.app')])]));
    await ingestTranscript(file, SID);
    assert.deepEqual(JSON.parse(workLogDb.listTurns(SID)[0].links), ['https://naru.fly.dev', 'https://x.vercel.app']);
  });
});

test('GET /sessions/:id/turns gives anchor, links and outcome; summarize=0 never asks for a summary', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 60 * 60_000;
    const file = setUpSession(dir);
    await writeFile(file, jsonl([prompt('올려 줘', 'u-1'), reply([text('여기: https://x.pages.dev')]), prompt('멈출 일', 'u-2'), reply([tool('s', 'Bash', { command: 'sleep 1000' })])]));
    await ingestTranscript(file, SID);
    recordTurnStop(SID, at(3));

    const asked: string[][] = [];
    const summarizer = { requestQuiet: (ids: string[]) => asked.push(ids) } as unknown as Summarizer;
    const app = express().use('/api/flow', createFlowRouter({ boardSnapshot: () => null, summarizer }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const { port } = server.address() as AddressInfo;
      const quiet = await (await fetch(`http://127.0.0.1:${port}/api/flow/sessions/${SID}/turns?summarize=0`)).json() as { turns: Array<Record<string, unknown>> };
      assert.deepEqual(quiet.turns.map((turn) => [turn.index, turn.anchor, turn.links, turn.outcome]), [
        [0, 'u-1', ['https://x.pages.dev'], 'done'],
        [1, 'u-2', [], 'stopped'],
      ]);
      assert.equal(asked.length, 0, 'the chat reading turn lines costs no summary');
      await fetch(`http://127.0.0.1:${port}/api/flow/sessions/${SID}/turns`);
      assert.equal(asked.length, 1, 'the flow view still asks, as before');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test('preview links already stored follow the current list (dropping the tailnet hides its old chips)', () => {
  const stored = ['https://naru-demo.pages.dev', 'http://nas.tail1234.ts.net:5000', 'not a url'];
  assert.deepEqual(keepPreviewLinks(stored), ['https://naru-demo.pages.dev']);
  assert.deepEqual(keepPreviewLinks(stored, [...DEFAULT_PREVIEW_DOMAINS, 'ts.net']), ['https://naru-demo.pages.dev', 'http://nas.tail1234.ts.net:5000']);
});
