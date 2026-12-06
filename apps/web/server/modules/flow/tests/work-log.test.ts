import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, getConnection, initializeDatabase, isTestProjectPath, projectsDb, sessionsDb, workLogDb } from '@/modules/database/index.js';
import {
  backfillWorkLog,
  createFlowRouter,
  dayRange,
  firstSentence,
  ingestTranscript,
  parseTurns,
  pruneWorkLog,
  sessionStatus,
} from '@/modules/flow/index.js';
import { DAY_ASK_CHARS, askLine } from '@/modules/flow/flow.routes.js';
import { commitsInOutput } from '@/modules/flow/work-log.parse.js';

// naru (M10, specs/flow.md §5.1, §11 step 1): the work log is read from the
// transcript alone — no model, nothing added to Claude's turn.

const SID = '11111111-2222-3333-4444-555555555555';
const PROJECT = path.join(os.tmpdir(), 'naru-flow-project');

let clock = Date.parse('2026-11-02T01:00:00.000Z');
const at = (minutes = 1) => {
  clock += minutes * 60_000;
  return new Date(clock).toISOString();
};
const base = { sessionId: SID, cwd: PROJECT, isSidechain: false };
const prompt = (text: string, extra: Record<string, unknown> = {}) => ({ ...base, type: 'user', timestamp: at(), message: { role: 'user', content: text }, ...extra });
const reply = (content: unknown[], extra: Record<string, unknown> = {}) => ({ ...base, type: 'assistant', timestamp: at(), message: { role: 'assistant', content }, ...extra });
const result = (id: string, content: string) => ({ ...base, type: 'user', timestamp: at(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });
const text = (value: string) => ({ type: 'text', text: value });
const tool = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input });

function jsonl(rows: unknown[]): string {
  return rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
}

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

const LONG_ANSWER = '로그인 버그를 고쳤습니다. 원인은 세션 쿠키가 만료 뒤에도 남아 있던 것이었고, 만료 시각을 서버에서 다시 확인하게 했습니다.';

function sampleTranscript() {
  return jsonl([
    { type: 'queue-operation', operation: 'enqueue', sessionId: SID },
    prompt('<system-reminder>ctx</system-reminder>로그인 버그 고쳐줘'),
    reply([text('찾아보겠습니다.'), tool('t1', 'Edit', { file_path: path.join(PROJECT, 'src', 'auth.ts'), old_string: 'a', new_string: 'b' })]),
    result('t1', 'ok'),
    { ...base, type: 'user', isMeta: true, timestamp: at(), message: { role: 'user', content: 'Base directory for this skill: ...' } },
    { ...base, isSidechain: true, type: 'user', timestamp: at(), message: { role: 'user', content: 'subagent prompt' } },
    reply([tool('t2', 'Bash', { command: "git add -A && git commit -q -m 'fix: login' && git log --oneline -1" })]),
    result('t2', 'abc1234 fix: login'),
    prompt('<task-notification>\n<task-id>x</task-id>'),
    reply([text(LONG_ANSWER)]),
    reply([text('카드도 고쳤습니다.')]),
    { type: 'ai-title', aiTitle: '로그인 버그', sessionId: SID },
    { ...base, sessionId: 'another-session', type: 'user', timestamp: at(), message: { role: 'user', content: 'not this one' } },
    prompt('이것도 해 줘'),
    reply([tool('t3', 'Bash', { command: 'sleep 100' })]),
    { ...base, type: 'user', timestamp: at(), message: { role: 'user', content: [text('[Request interrupted by user for tool use]')] } },
    prompt('사용량은?'),
    reply([text("You've hit your weekly limit")], { isApiErrorMessage: true, error: 'rate_limit' }),
    prompt('어느 쪽으로 할까?'),
    reply([text('고를 것이 있습니다.'), tool('t4', 'AskUserQuestion', { questions: [] })]),
  ]);
}

test('a transcript becomes one row per typed prompt, with the longest reply, files, commits and outcome', () => {
  const turns = parseTurns(asLines(sampleTranscript()), { sessionId: SID, projectPath: PROJECT, firstIndex: 0 });
  assert.equal(turns.length, 4, 'meta rows, task notifications, subagents and other sessions start no turn');

  const [first, second, third, fourth] = turns;
  assert.equal(first.index, 0);
  assert.equal(first.ask, '로그인 버그 고쳐줘', 'system reminders are dropped from the ask');
  assert.equal(first.answer, LONG_ANSWER, 'the longest reply, not the closing line');
  assert.equal(first.preview, '로그인 버그를 고쳤습니다.');
  assert.equal(first.toolCount, 2);
  assert.deepEqual(first.files, ['src/auth.ts'], 'paths are relative to the project, with forward slashes');
  assert.deepEqual(first.commits, [{ hash: 'abc1234', subject: 'fix: login' }]);
  assert.equal(first.outcome, 'done');

  assert.equal(second.outcome, 'stopped');
  assert.equal(third.outcome, 'limit');
  assert.equal(third.answer, '', 'an API error is not an answer');

  assert.equal(fourth.index, 3);
  assert.equal(fourth.outcome, 'running', 'the last turn is still open');
  assert.equal(fourth.waiting, 'question', 'an unanswered AskUserQuestion is a question wait');
});

test('git commit output: the bracket line wins, otherwise only the first oneline log line', () => {
  assert.deepEqual(commitsInOutput('[main (root-commit) 0a1b2c3] first\n 1 file changed'), [{ hash: '0a1b2c3', subject: 'first' }]);
  assert.deepEqual(commitsInOutput('c1a5737 fix: newest\nbaae2c8 fix: older'), [{ hash: 'c1a5737', subject: 'fix: newest' }]);
  assert.deepEqual(commitsInOutput('M  src/a.ts\nindex 6c493b8..60d8ab4 100644'), []);
});

test('the preview is the first sentence of the body, not a heading or markdown', () => {
  assert.equal(firstSentence('## 결과\n\n**두 가지**를 고쳤습니다. 하나는…'), '두 가지를 고쳤습니다.');
  assert.equal(firstSentence('| a | b |\n|---|---|\n- `npm test` 통과! 다음'), 'npm test 통과!');
  assert.equal(firstSentence('# 제목만'), '제목만');
  assert.equal(firstSentence(''), '');
});

async function withDb(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-flow-'));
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

function setUpSession(dir: string, sessionId = SID) {
  const project = path.join(dir, 'repo');
  projectsDb.registerProject(project);
  const file = path.join(dir, `${sessionId}.jsonl`);
  sessionsDb.createSession(sessionId, 'claude', project, 'Untitled', new Date().toISOString(), new Date().toISOString(), file, 'auto');
  return { project, file };
}

test('ingest reads only what is new, re-reads the open turn, and keeps the summarizer columns', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 60 * 60_000;
    const { file } = setUpSession(dir);
    await writeFile(file, jsonl([prompt('하나'), reply([text('첫 답입니다.')]), prompt('둘'), reply([tool('b1', 'Bash', { command: 'ls' })])]));

    const first = await ingestTranscript(file, SID);
    assert.equal(first?.turns, 2);
    let turns = workLogDb.listTurns(SID);
    assert.deepEqual(turns.map((turn) => [turn.turn_index, turn.outcome]), [[0, 'done'], [1, 'running']]);

    // The summarizer (step 2) writes its columns; a re-parse must not wipe them.
    getConnection().prepare("UPDATE work_log SET head = '요약', kind = 'build' WHERE session_id = ? AND turn_index = 1").run(SID);

    const same = await ingestTranscript(file, SID);
    assert.equal(same?.bytesRead, 0, 'an unchanged file is not read');

    const before = workLogDb.getFile(file);
    await appendFile(file, jsonl([result('b1', 'a.txt'), reply([text('둘째 답입니다.')]), prompt('셋'), reply([text('셋째 답.')])]));
    const second = await ingestTranscript(file, SID);
    assert.ok(before && second, 'both reads happened');
    assert.ok(second.bytesRead < (await stat(file)).size, 'the second read starts at the open turn, not at the top');
    assert.equal(second?.turns, 2, 'only the open turn and the new one are written');

    turns = workLogDb.listTurns(SID);
    assert.deepEqual(turns.map((turn) => [turn.turn_index, turn.outcome, turn.preview]), [
      [0, 'done', '첫 답입니다.'],
      [1, 'done', '둘째 답입니다.'],
      [2, 'done', '셋째 답.'],
    ]);
    assert.equal(turns[1].head, '요약');
    assert.equal(turns[1].kind, 'build');
    assert.equal(workLogDb.getFile(file)?.turn_index, 2, 'next time it starts at the last turn');
  });
});

test('a transcript that got shorter is read again from the start', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 60 * 60_000;
    const { file } = setUpSession(dir);
    await writeFile(file, jsonl([prompt('하나'), reply([text('답.')]), prompt('둘'), reply([text('답 둘.')])]));
    await ingestTranscript(file, SID);
    await writeFile(file, jsonl([prompt('새 하나'), reply([text('새 답.')])]));
    await ingestTranscript(file, SID);
    assert.deepEqual(workLogDb.listTurns(SID).map((turn) => turn.ask), ['새 하나']);
  });
});

test('archived sessions keep their work log, unregistered projects get none, deleted sessions lose theirs', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 60 * 60_000;
    const { file } = setUpSession(dir);
    await writeFile(file, jsonl([prompt('하나'), reply([text('답.')])]));

    // The idle sweep archives quiet sessions; what they did stays in the log.
    sessionsDb.updateSessionIsArchived(SID, true);
    assert.equal((await ingestTranscript(file, SID))?.turns, 1);

    const strayId = '99999999-2222-3333-4444-555555555555';
    const strayFile = path.join(dir, `${strayId}.jsonl`);
    sessionsDb.createSession(strayId, 'claude', path.join(dir, 'not-registered'), 'x', new Date().toISOString(), new Date().toISOString(), strayFile, 'auto');
    await writeFile(strayFile, jsonl([{ ...prompt('x'), sessionId: strayId }]));
    assert.equal(await ingestTranscript(strayFile, strayId), null);

    sessionsDb.deleteSessionById(SID);
    pruneWorkLog();
    assert.equal(workLogDb.listTurns(SID).length, 0);
    assert.equal(workLogDb.getFile(file), null);
  });
});

test('backfill reads recent transcripts of registered projects', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 60 * 60_000;
    const { file } = setUpSession(dir);
    await writeFile(file, jsonl([prompt('하나'), reply([text('답.')])]));
    const result = await backfillWorkLog();
    assert.equal(result.files, 1);
    assert.equal(result.turns, 1);
  });
});

test('status: live board events win for naru sessions; otherwise the transcript is read', () => {
  const now = Date.parse('2026-11-02T10:00:00.000Z');
  const row = (outcome: string, endedAt: string, waiting: string | null = null) => ({
    session_id: 's', turn_index: 0, project_path: null, started_at: '2026-11-02T09:00:00.000Z', ended_at: endedAt, ask: '', answer: '', preview: '',
    tool_count: 0, files: '[]', commits: '[]', outcome, waiting, asks_user: 0, kind: null, head: null, body: null, topic_changed: null, summarized_at: null,
  });
  assert.deepEqual(sessionStatus(row('done', '2026-11-02T09:10:00.000Z'), { state: 'approval_wait', waitingKind: 'question', lastActivityAt: '2026-11-02T09:00:00.000Z' }, now), { status: 'mine', waiting: 'question' });
  // The kanban's "to review" and "done" are not live events: the transcript decides.
  assert.deepEqual(sessionStatus(row('done', '2026-11-02T09:10:00.000Z'), { state: 'review', waitingKind: 'review', lastActivityAt: '2026-11-02T09:00:00.000Z' }, now), { status: 'idle', waiting: null });
  assert.deepEqual(sessionStatus(row('done', '2026-11-02T09:10:00.000Z'), { state: 'running', waitingKind: null, lastActivityAt: '2026-11-02T09:00:00.000Z' }, now), { status: 'running', waiting: null });
  assert.deepEqual(sessionStatus(row('running', '2026-11-02T09:55:00.000Z'), null, now), { status: 'running', waiting: null });
  assert.deepEqual(sessionStatus(row('running', '2026-11-02T09:00:00.000Z'), null, now), { status: 'idle', waiting: null }, 'a turn silent for 30 minutes is not running');
  assert.deepEqual(sessionStatus(row('running', '2026-11-02T09:00:00.000Z', 'question'), null, now), { status: 'mine', waiting: 'question' });
  assert.deepEqual(sessionStatus(row('limit', '2026-11-02T09:00:00.000Z'), null, now), { status: 'limit', waiting: null });
  // A card left from an earlier naru turn does not hide a newer terminal turn.
  assert.deepEqual(sessionStatus(row('running', '2026-11-02T09:59:00.000Z'), { state: 'idle', waitingKind: null, lastActivityAt: '2026-11-01T09:00:00.000Z' }, now), { status: 'running', waiting: null });
});

test('naru-scratch test sessions stay out of the flow and its summaries', async () => {
  assert.equal(isTestProjectPath('/Users/alex/naru-scratch'), true);
  assert.equal(isTestProjectPath('C:\\Users\\alex\\naru-scratch\\'), true, 'a Windows path, trailing separator');
  assert.equal(isTestProjectPath('/Users/alex/naru-scratch2'), true, 'the e2e scripts\' temporary second one');
  assert.equal(isTestProjectPath('/Users/alex/Documents/mainbridge'), false);
  assert.equal(isTestProjectPath('/Users/alex/my-naru-scratch-notes'), false, 'only a folder named naru-scratch…');
  assert.equal(isTestProjectPath(null), false);
  await withDb(async () => {
    const turn = (sessionId: string, projectPath: string) => ({
      session_id: sessionId, turn_index: 0, project_path: projectPath, started_at: '2026-11-02T09:00:00.000Z', ended_at: '2026-11-02T09:05:00.000Z',
      ask: '해 줘', answer: '했어요', preview: '했어요', tool_count: 0, files: '[]', commits: '[]', outcome: 'done', waiting: null, asks_user: 0,
    });
    const file = (sessionId: string) => ({ jsonl_path: `/x/${sessionId}.jsonl`, session_id: sessionId, turn_offset: 0, turn_index: 0, size: 1, updated_at: '2026-11-02T09:05:00.000Z' });
    workLogDb.saveParsedTurns([turn('work', '/Users/alex/mainbridge')], file('work'));
    workLogDb.saveParsedTurns([turn('scratch', '/Users/alex/naru-scratch')], file('scratch'));
    const from = '2026-11-02T00:00:00.000Z';
    const to = '2026-11-03T00:00:00.000Z';
    assert.deepEqual(workLogDb.listSessionsBetween(from, to).map((span) => span.session_id), ['work']);
    assert.deepEqual(workLogDb.listUnsummarizedSessions(from, to, to, 1), ['work'], 'the limit counts real sessions only');
    assert.equal(workLogDb.listTurns('scratch').length, 1, 'the turns stay in the log');
  });
});

test('askLine puts a request on one line and cuts it for a list row', () => {
  assert.equal(askLine('  흐름 탭을\n\n 고쳐 줘 '), '흐름 탭을 고쳐 줘');
  assert.equal(askLine(null), '');
  const long = '가'.repeat(DAY_ASK_CHARS + 5);
  assert.equal(askLine(long), `${'가'.repeat(DAY_ASK_CHARS)}…`);
});

test('a day runs from 04:00 to 04:00 local time', () => {
  const range = dayRange('2026-11-02');
  assert.ok(range);
  assert.equal(new Date(range.from).getHours(), 4);
  assert.equal(Date.parse(range.to) - Date.parse(range.from), 24 * 60 * 60 * 1000);
  const lateNight = new Date(2026, 10, 3, 2, 30).getTime();
  assert.equal(dayRange(undefined, lateNight)?.date, '2026-11-02', '02:30 still belongs to the day before');
  assert.equal(dayRange('2026-13-45x'), null);
  assert.equal(dayRange('2026-13-40'), null, 'a date that does not exist is refused, not rolled over');
  assert.equal(dayRange('2026-02-30'), null);
});

test('GET /day lists the day\'s sessions and GET /sessions/:id/turns their turns', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 60 * 60_000;
    const { file } = setUpSession(dir);
    await writeFile(file, jsonl([prompt('하나'), reply([text('첫 답입니다. 더.')])]));
    await ingestTranscript(file, SID);

    const app = express().use('/api/flow', createFlowRouter({ boardSnapshot: () => null }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const { port } = server.address() as AddressInfo;
      const dayDate = dayRange(undefined, clock)?.date;
      const day = await (await fetch(`http://127.0.0.1:${port}/api/flow/day?date=${dayDate}`)).json() as { sessions: Array<Record<string, unknown>> };
      assert.equal(day.sessions.length, 1);
      assert.equal(day.sessions[0].sessionId, SID);
      assert.equal(day.sessions[0].projectName, 'repo');
      assert.equal(day.sessions[0].status, 'idle');
      assert.deepEqual((day.sessions[0].latest as Record<string, unknown>).preview, '첫 답입니다.');
      assert.equal((day.sessions[0].latest as Record<string, unknown>).ask, '하나', 'the newest request rides along for a running row');

      const detail = await (await fetch(`http://127.0.0.1:${port}/api/flow/sessions/${SID}/turns`)).json() as { turns: Array<Record<string, unknown>> };
      assert.equal(detail.turns.length, 1);
      assert.deepEqual(detail.turns[0].files, []);
      assert.equal(detail.turns[0].ask, '하나');

      assert.equal((await fetch(`http://127.0.0.1:${port}/api/flow/day?date=bad`)).status, 400);
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/flow/sessions/nope/turns`)).status, 404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
