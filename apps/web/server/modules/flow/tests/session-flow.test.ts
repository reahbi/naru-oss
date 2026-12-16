import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase, projectsDb, scheduledMessagesDb, sessionsDb, userDb, workLogDb } from '@/modules/database/index.js';
import type { ScheduledMessageRow, SessionDigestLineRow, WorkLogLineRow } from '@/modules/database/index.js';
import { buildSessionFlow, ingestTranscript, readSessionFlows, scheduleWhen, sessionStatus, setSessionFlowBoard, withSessionFlows } from '@/modules/flow/index.js';
import { createHubAggregateMiddleware } from '@/modules/hub/hub.aggregate.js';
import { resetHubHealth } from '@/modules/hub/hub.health.js';
import { saveRemoteComputers } from '@/modules/hub/hub.registry.js';

// naru (M11, docs/specs/everyday-flow.md §5.2·§5.3·§4): the list line under each session,
// "내 차례" = question/approval only, the "예약" status, and the hub passing the field through.

const NOW = Date.parse('2026-11-04T10:00:00.000Z');

const turn = (extra: Partial<WorkLogLineRow> = {}): WorkLogLineRow => ({
  session_id: 's', turn_index: 2, started_at: '2026-11-04T09:50:00.000Z', ended_at: '2026-11-04T09:55:00.000Z',
  ask: '로그인 버그 고쳐줘', preview: '고쳤습니다. 테스트 12개 통과.', outcome: 'done', waiting: null, asks_user: 0, summarized_at: null, ...extra,
});
const digest = (extra: Partial<SessionDigestLineRow> = {}): SessionDigestLineRow => ({
  session_id: 's', status_line: '로그인 버그 수정까지 끝', waiting: null, last_turn_index: 2, ...extra,
});
const schedule = (extra: Partial<ScheduledMessageRow> = {}): ScheduledMessageRow => ({
  id: 'x', user_id: 1, session_id: 's', content: 'README 첫 줄 알려 줘', options: '{}',
  scheduled_for: new Date(2026, 10, 5, 8, 0).toISOString(), status: 'pending', failure_reason: null,
  repeat_every_minutes: null, repeat_kind: null, repeat_time: null, created_by: 'user', missed_at: null, repeat_weekday: null, repeat_weekdays: null, repeat_cron: null, session_mode: 'reuse', worktree_enabled: 0, paused_at: null, max_runs: null, run_count: 0, created_at: '', updated_at: '', ...extra,
});

test('the line: 내 차례 → 하는 중 → 예약 → 정할 것 → status line → preview', () => {
  const now = new Date(2026, 10, 4, 10, 0).getTime();
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

  // 내 차례: the board's question text.
  const asking = buildSessionFlow({
    last: turn({ outcome: 'running', ended_at: at(1), started_at: at(3) }), digest: digest(),
    board: { state: 'approval_wait', waitingKind: 'question', waitingDetail: '어느 브랜치에 올릴까요?', lastActivityAt: at(1) },
    schedule: schedule(), now,
  });
  assert.deepEqual([asking.status, asking.waiting, asking.lineKind, asking.line], ['mine', 'question', 'mine', '어느 브랜치에 올릴까요?']);

  // 하는 중: the request's first 40 characters.
  const ask = '가'.repeat(50);
  const running = buildSessionFlow({ last: turn({ outcome: 'running', ask, ended_at: at(1), started_at: at(2) }), digest: digest(), board: null, schedule: schedule(), now });
  assert.equal(running.status, 'running');
  assert.equal(running.line, `하는 중: ${'가'.repeat(40)}…`);

  // 예약: idle with a pending schedule — the status too (§4).
  const planned = buildSessionFlow({ last: turn({ ended_at: at(30) }), digest: digest(), board: null, schedule: schedule(), now });
  assert.deepEqual([planned.status, planned.lineKind, planned.line], ['scheduled', 'scheduled', '예약 · 내일 08:00 · README 첫 줄 알려 줘']);
  assert.equal(planned.scheduledAt, schedule().scheduled_for);

  // 정할 것: a finished turn that asks back is not 내 차례 (§5.3).
  const decide = buildSessionFlow({
    last: turn({ waiting: 'confirm', summarized_at: at(5) }), digest: digest({ waiting: 'main 배포 진행할지' }), board: null, schedule: null, now,
  });
  assert.deepEqual([decide.status, decide.waiting, decide.lineKind, decide.line], ['idle', 'confirm', 'decide', '정할 것: main 배포 진행할지']);

  // Before the summary the text rule (asks_user) gives the same, with the turn's own preview.
  const unsummarized = buildSessionFlow({ last: turn({ asks_user: 1, preview: '고쳤습니다.', answer_tail: '고쳤습니다.\n\n**지금 재시작할까요?**\n1. 네\n2. 나중에' }), digest: null, board: null, schedule: null, now });
  assert.deepEqual([unsummarized.status, unsummarized.waiting, unsummarized.line], ['idle', 'confirm', '정할 것: 지금 재시작할까요?'], 'the ask above a closing list');

  // A digest older than the newest turn does not speak for its waiting text, but its status line still shows.
  const stale = buildSessionFlow({ last: turn({ turn_index: 3, waiting: 'confirm', summarized_at: at(5) }), digest: digest({ waiting: '옛 질문', last_turn_index: 2 }), board: null, schedule: null, now });
  assert.equal(stale.line, '로그인 버그 수정까지 끝');

  // Then the status line, then the preview, then nothing.
  assert.equal(buildSessionFlow({ last: turn(), digest: digest(), board: null, schedule: null, now }).line, '로그인 버그 수정까지 끝');
  assert.deepEqual(
    [buildSessionFlow({ last: turn(), digest: null, board: null, schedule: null, now }).lineKind, buildSessionFlow({ last: turn(), digest: null, board: null, schedule: null, now }).line],
    ['preview', '고쳤습니다. 테스트 12개 통과.'],
  );
  const empty = buildSessionFlow({ last: null, digest: null, board: null, schedule: null, now });
  assert.deepEqual([empty.status, empty.line, empty.at], ['idle', null, null]);
  // A schedule with no work log yet still says 예약.
  assert.equal(buildSessionFlow({ last: null, digest: null, board: null, schedule: schedule(), now }).status, 'scheduled');
});

test('내 차례 is a question or approval only; a confirm is idle with waiting confirm', () => {
  const done = { started_at: '2026-11-04T09:00:00.000Z', ended_at: '2026-11-04T09:05:00.000Z', outcome: 'done', summarized_at: '2026-11-04T09:06:00.000Z' };
  assert.deepEqual(sessionStatus({ ...done, waiting: 'confirm', asks_user: 0 }, null, NOW), { status: 'idle', waiting: 'confirm' });
  assert.deepEqual(sessionStatus({ ...done, waiting: null, asks_user: 1, summarized_at: null }, null, NOW), { status: 'idle', waiting: 'confirm' });
  assert.deepEqual(sessionStatus({ ...done, waiting: 'confirm', asks_user: 0 }, null, NOW, { scheduled: true }), { status: 'scheduled', waiting: 'confirm' });
  assert.deepEqual(sessionStatus({ ...done, waiting: null, asks_user: 0 }, null, NOW, { scheduled: true }), { status: 'scheduled', waiting: null });
  // A running or limited session stays so even with a schedule.
  assert.deepEqual(sessionStatus({ ...done, outcome: 'limit', waiting: null, asks_user: 0 }, null, NOW, { scheduled: true }), { status: 'limit', waiting: null });
  assert.deepEqual(sessionStatus({ ...done, outcome: 'running', waiting: 'approval', asks_user: 0 }, null, NOW, { scheduled: true }), { status: 'mine', waiting: 'approval' });
});

test('schedule times read in the computer\'s local time', () => {
  const now = new Date(2026, 10, 4, 10, 0).getTime();
  assert.equal(scheduleWhen(new Date(2026, 10, 4, 22, 0).toISOString(), null, now), '22:00');
  assert.equal(scheduleWhen(new Date(2026, 10, 5, 8, 0).toISOString(), null, now), '내일 08:00');
  assert.equal(scheduleWhen(new Date(2026, 10, 7, 8, 5).toISOString(), null, now), '11/7 08:05');
  assert.equal(scheduleWhen(new Date(2026, 10, 5, 8, 0).toISOString(), { kind: 'daily', time: '08:00' }, now), '매일 08:00');
  assert.equal(scheduleWhen(new Date(2026, 10, 5, 8, 0).toISOString(), { kind: 'weekdays', time: '08:00' }, now), '평일 08:00');
});

// --- real DB -------------------------------------------------------------------

const SID = 'aaaaaaaa-1111-4222-8333-000000000001';
const SID2 = 'aaaaaaaa-1111-4222-8333-000000000002';
const SID3 = 'aaaaaaaa-1111-4222-8333-000000000003';

async function withDb(run: (dir: string, userId: number) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-session-flow-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    const user = userDb.createUser('flow', 'hash');
    await run(dir, Number(user.id));
  } finally {
    setSessionFlowBoard(() => null);
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

let clock = Date.now() - 3 * 60 * 60 * 1000;
const tick = () => new Date((clock += 60_000)).toISOString();
const prompt = (sid: string, text: string) => ({ type: 'user', sessionId: sid, timestamp: tick(), message: { role: 'user', content: text } });
const reply = (sid: string, text: string) => ({ type: 'assistant', sessionId: sid, timestamp: tick(), message: { role: 'assistant', content: [{ type: 'text', text }] } });

async function session(dir: string, sid: string, rows: unknown[]) {
  const project = path.join(dir, 'repo');
  projectsDb.registerProject(project);
  const file = path.join(dir, `${sid}.jsonl`);
  sessionsDb.createSession(sid, 'claude', project, '첫 메시지', new Date().toISOString(), new Date().toISOString(), file, 'auto');
  await writeFile(file, rows.map((value) => JSON.stringify(value)).join('\n') + '\n');
  await ingestTranscript(file, sid);
}

test('readSessionFlows batches a list: digests, asks_user, user schedules but not naru\'s own resumes', async () => {
  await withDb(async (dir, userId) => {
    await session(dir, SID, [prompt(SID, '로그인 고쳐줘'), reply(SID, '고쳤습니다.')]);
    await session(dir, SID2, [prompt(SID2, '배포 준비'), reply(SID2, '준비했습니다.\n\nmain에 배포할까요?')]);
    await session(dir, SID3, [prompt(SID3, '한도'), reply(SID3, '한도에 걸렸습니다.')]);
    const last = workLogDb.getLastTurn(SID)!;
    workLogDb.saveSummary(SID, [{ turn_index: last.turn_index, kind: 'build', head: '로그인', body: '', topic_changed: false }], {
      session_id: SID, title: '로그인', status_line: '로그인 수정 끝, 배포 남음', next: null, waiting: null, topics: '[]', last_turn_index: last.turn_index,
      topic_change_streak: 0, summarized_at: new Date().toISOString(), attempts: 0, last_error: null, last_usage: null,
    }, null);
    // SID: a user schedule → 예약. SID3: only naru's limit resume → not 예약.
    scheduledMessagesDb.create({ userId, sessionId: SID, content: '배포해 줘', options: {}, scheduledFor: new Date(Date.now() + 3_600_000) });
    scheduledMessagesDb.create({ userId, sessionId: SID3, content: '계속', options: { naruAuto: 'rate-limit-resume' }, scheduledFor: new Date(Date.now() + 600_000) });

    const flows = readSessionFlows([SID, SID2, SID3, 'unknown-session']);
    assert.equal(flows.get(SID)?.status, 'scheduled');
    assert.equal(flows.get(SID)?.lineKind, 'scheduled');
    assert.match(flows.get(SID)?.line ?? '', /^(예약|Scheduled) · .+ · 배포해 줘$/);
    assert.deepEqual([flows.get(SID2)?.status, flows.get(SID2)?.waiting, flows.get(SID2)?.lineKind], ['idle', 'confirm', 'decide'], 'asks_user before a summary is 정할 것, not 내 차례');
    assert.match(flows.get(SID2)?.line ?? '', /^(정할 것|Needs decision): main에 배포할까요\?$/);
    assert.deepEqual([flows.get(SID3)?.status, flows.get(SID3)?.scheduledAt, flows.get(SID3)?.lineKind], ['idle', null, 'preview'], 'a server-created resume is not a plan');
    assert.deepEqual([flows.get('unknown-session')?.status, flows.get('unknown-session')?.line], ['idle', null]);

    // The status line shows once the schedule is gone.
    const pending = scheduledMessagesDb.listPendingForSessions([SID]);
    scheduledMessagesDb.cancel(userId, pending[0].id);
    assert.equal(readSessionFlows([SID]).get(SID)?.line, '로그인 수정 끝, 배포 남음');

    // The board's live question wins over everything, with its own text.
    setSessionFlowBoard((id) => (id === SID ? { state: 'approval_wait', waitingKind: 'approval', waitingDetail: 'Bash: npm publish', lastActivityAt: new Date().toISOString() } : null));
    assert.deepEqual([readSessionFlows([SID]).get(SID)?.status, readSessionFlows([SID]).get(SID)?.line], ['mine', 'Bash: npm publish']);

    // Rows keyed by another name (the recent-sessions list).
    const rows = withSessionFlows([{ sessionId: SID2, title: 'b' }, { sessionId: '', title: 'none' }], 'sessionId');
    assert.equal(rows[0].flow?.lineKind, 'decide');
    assert.equal(rows[1].flow, undefined);
  });
});

test('a list still loads when the flow tables cannot be read', () => {
  closeConnection();
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(os.tmpdir(), 'naru-no-such-dir', 'x', 'auth.db');
  try {
    assert.equal(readSessionFlows(['a']).size, 0);
    assert.deepEqual(withSessionFlows([{ id: 'a' }], 'id'), [{ id: 'a' }]);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
  }
});

// --- hub -----------------------------------------------------------------------

test('the hub passes each remote session\'s flow through, and an old computer without it still lists', async () => {
  resetHubHealth();
  const RM = { id: 'rm-1', name: 'RM', origin: 'https://rm-x.tail1.ts.net' };
  const OLD = { id: 'old-1', name: 'OLD', origin: 'https://old-x.tail1.ts.net' };
  const remoteFlow = { status: 'idle', waiting: 'confirm', line: '정할 것: 배포할지', lineKind: 'decide', lineText: '배포할지', scheduledAt: null, repeat: null, at: '2026-11-04T09:00:00.000Z' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    if (url.endsWith('/api/auth/tailscale')) return new Response(JSON.stringify({ token: 'T' }), { status: 200 });
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    const fromRm = url.startsWith(RM.origin);
    if (url.includes('/api/projects')) {
      return json([{ projectId: fromRm ? 'p-rm' : 'p-old', fullPath: fromRm ? 'C:\\rm' : '/old', sessions: [{ id: fromRm ? 'rm-s' : 'old-s', summary: 't', ...(fromRm ? { flow: remoteFlow } : {}) }] }]);
    }
    if (url.includes('/api/providers/sessions/recent')) {
      return json({ success: true, data: { conversations: [{ sessionId: fromRm ? 'rm-s' : 'old-s', lastActivity: '2026-11-04T09:00:00.000Z', ...(fromRm ? { flow: remoteFlow } : {}) }] } });
    }
    return json({});
  }) as typeof fetch;
  try {
    await withDb(async () => {
      saveRemoteComputers([RM, OLD]);
      const app = express();
      app.use('/api', createHubAggregateMiddleware());
      app.get('/api/projects', (_request, response) => response.json([{ projectId: 'p-mac', fullPath: '/mac', sessions: [{ id: 'mac-s', summary: 'm', flow: { status: 'scheduled', line: '예약 · 내일 08:00' } }] }]));
      app.get('/api/providers/sessions/recent', (_request, response) => response.json({ success: true, data: { conversations: [] } }));
      const server = app.listen(0);
      try {
        const port = (server.address() as { port: number }).port;
        type ProjectRow = { projectId: string; computerId?: string; sessions: Array<{ id: string; flow?: { line?: string } }> };
        const projects = await (await realFetch(`http://127.0.0.1:${port}/api/projects`)).json() as ProjectRow[];
        const byId = new Map(projects.map((project) => [project.projectId, project]));
        assert.equal(byId.get('p-mac')?.sessions[0].flow?.line, '예약 · 내일 08:00');
        assert.deepEqual(byId.get('p-rm')?.sessions[0].flow, remoteFlow, 'the remote flow arrives untouched');
        assert.equal(byId.get('p-rm')?.computerId, 'rm-1');
        assert.equal(byId.get('p-old')?.sessions[0].flow, undefined, 'an old computer lists without a line');

        const recent = await (await realFetch(`http://127.0.0.1:${port}/api/providers/sessions/recent`)).json() as { data: { conversations: Array<{ sessionId: string; flow?: unknown }> } };
        const rm = recent.data.conversations.find((row) => row.sessionId === 'rm-s');
        assert.deepEqual(rm?.flow, remoteFlow);
        assert.equal(recent.data.conversations.find((row) => row.sessionId === 'old-s')?.flow, undefined);
      } finally {
        server.close();
      }
    });
  } finally {
    globalThis.fetch = realFetch;
    resetHubHealth();
  }
});
