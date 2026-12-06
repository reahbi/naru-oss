import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { appConfigDb, briefingDb, closeConnection, getConnection, initializeDatabase, projectsDb, sessionsDb, userDb, workLogDb } from '@/modules/database/index.js';
import {
  composeBriefing,
  createBriefingRouter,
  createMorningBriefing,
  forEar,
  isBriefingDue,
  normalizeBriefingSettings,
  writeBriefingSettings,
} from '@/modules/flow/index.js';
import type { BriefingEvent, BriefingInput } from '@/modules/flow/index.js';
import { clipForEar, countWord, SHORT_SCRIPT_MAX_CHARS, spokenDate, spokenTime } from '@/modules/flow/briefing.compose.js';

// naru (M11, specs/everyday-flow.md §5.9): the morning briefing is put together from what the flow wrote — no model.

const at = (hour: number, minute = 0, day = 4) => new Date(2026, 10, day, hour, minute, 0, 0).getTime();
const iso = (hour: number, minute = 0, day = 4) => new Date(at(hour, minute, day)).toISOString();

/** Nothing a voice should read out: paths, links, hashes, ids, markdown. */
function assertForEar(script: string) {
  assert.doesNotMatch(script, /https?:|\/Users\/|[A-Za-z]:\\|~\//, 'no paths or links');
  assert.doesNotMatch(script, /\b[0-9a-f]{7,40}\b/i, 'no hashes');
  assert.doesNotMatch(script, /[`*#|]/, 'no markdown');
  assert.doesNotMatch(script, /\//, 'no slashes');
}

const fullInput = (): BriefingInput => ({
  date: '2026-11-04',
  yesterdaySentences: ['어제는 `apps/web/server/index.ts`에서 흐름 화면을 고치고 커밋 a1b2c3d4e5 로 올렸다. 자세한 건 https://example.pages.dev 에.'],
  projects: [
    { name: 'mainbridge', computerName: null, line: '흐름 보기 전환을 더하고 /Users/alex/x.md 를 정리했다', activity: 30 },
    { name: 'naru-android', computerName: null, line: '서랍 목록 줄 추가', activity: 12 },
    { name: 'naru-scratch', computerName: 'RM', line: 'Windows 경로 C:\\Users\\alex\\naru 시험', activity: 8 },
    { name: 'claude-drive', computerName: null, line: '읽기만 함', activity: 2 },
  ],
  offline: ['DESKTOP'],
  mine: [
    { title: '배포 확인', kind: 'question', computerName: null },
    { title: '권한 요청', kind: 'approval', computerName: 'RM' },
  ],
  finishedOvernight: 3,
  schedules: [{ at: iso(10, 30), content: '회의록 첫 줄 알려 줘', computerName: null }],
});

test('compose: the short script is for the ear, under a minute, top three projects; the long one has all', () => {
  const { script, longScript } = composeBriefing(fullInput());
  assertForEar(script);
  assertForEar(longScript);
  assert.ok(script.length <= SHORT_SCRIPT_MAX_CHARS, `short script fits a minute (${script.length})`);
  assert.match(script, /^좋은 아침이에요\. 십일월 사일 아침 정리예요\./);
  assert.match(script, /먼저 어제 한 일이에요\. 어제는 .*흐름 화면을 고치고/);
  assert.match(script, /mainbridge에서는 흐름 보기 전환을 더하고/);
  assert.match(script, /RM의 naru-scratch에서는/, 'another computer is named');
  assert.doesNotMatch(script, /claude-drive에서는/, 'the fourth project waits for 더 자세히');
  assert.match(script, /그 밖에 프로젝트 한 곳에서도 일했어요\./);
  assert.match(longScript, /claude-drive에서는 읽기만 함\./);
  assert.match(script, /DESKTOP 컴퓨터는 꺼져 있어서 빠졌어요\./);
  assert.match(script, /지금 내 차례가 두 개 있어요\. 배포 확인에서 질문에 답을 기다리고 있어요\. RM의 권한 요청에서 승인을 기다리고 있어요\./);
  assert.match(script, /밤사이 끝난 일이 세 개 있어요\./);
  assert.match(script, /오늘 예약은 한 개예요\. 오전 열 시 삼십 분에 회의록 첫 줄 알려 줘\./);
  assert.match(script, /더 자세히라고 말해 주세요\.$/);
  assert.doesNotMatch(longScript, /더 자세히라고/);
  assert.ok(script.indexOf('어제 한 일') < script.indexOf('mainbridge') && script.indexOf('mainbridge') < script.indexOf('내 차례') && script.indexOf('내 차례') < script.indexOf('밤사이') && script.indexOf('밤사이') < script.indexOf('오늘 예약'), 'order of §5.9');
});

test('compose: an empty day says so and nothing else is made up', () => {
  const { script, longScript } = composeBriefing({ date: '2026-11-04', yesterdaySentences: [], projects: [], offline: [], mine: [], finishedOvernight: 0, schedules: [] });
  assert.equal(script, '좋은 아침이에요. 십일월 사일 아침 정리예요. 어제는 기록된 작업이 없었어요. 지금 기다리는 질문이나 승인은 없어요. 더 들으려면 더 자세히라고 말해 주세요.');
  assert.doesNotMatch(longScript, /밤사이|예약|꺼져/);
});

test('compose: english locale produces natural English briefing within budget', () => {
  const { script, longScript } = composeBriefing({
    date: '2026-11-04',
    yesterdaySentences: ['Today we wrapped up the sidebar refactor (https://example.com).'],
    projects: [
      { name: 'naru', computerName: null, line: 'Finished the `src/main.tsx` update and commit a1b2c3d.', activity: 6 },
      { name: 'deck', computerName: 'Studio', line: 'Added English labels for every button.', activity: 3 },
    ],
    offline: ['MacBook Air', 'RM'],
    mine: [{ title: 'Deploy review', kind: 'approval', computerName: null }],
    finishedOvernight: 2,
    schedules: [{ at: iso(9, 30), content: 'Send weekly summary', computerName: null }],
    keepNames: ['Studio', 'MacBook Air', 'RM'],
    language: 'en',
  });
  assert.doesNotMatch(script, /[가-힣]/);
  assert.match(script, /^Good morning\. Here is your morning briefing for November 4\./);
  assert.match(script, /MacBook Air and RM were offline, so they were skipped\./);
  assert.match(script, /There is 1 item waiting for your input\./);
  assert.match(script, /2 tasks finished overnight\./);
  assert.match(script, /At 9:30 AM, Send weekly summary\./);
  assert.match(script, /Say read more if you want the full briefing\./);
  assert.ok(script.length <= 900);
  assert.doesNotMatch(longScript, /Say read more/);
});

test('compose: computers that did not answer are named (no particle guessed after a Latin name)', () => {
  const base = { date: '2026-11-04', yesterdaySentences: ['한 일.'], projects: [], mine: [], finishedOvernight: 0, schedules: [] };
  assert.match(composeBriefing({ ...base, offline: ['RM'] }).script, /RM 컴퓨터는 꺼져 있어서 빠졌어요\./);
  assert.match(composeBriefing({ ...base, offline: ['맥북 에어', 'RM'] }).script, /맥북 에어하고 RM 컴퓨터는 꺼져 있어서 빠졌어요\./);
});

test('compose: a long day still fits the minute', () => {
  const long = '아주 긴 줄입니다 '.repeat(40);
  const input: BriefingInput = {
    ...fullInput(),
    yesterdaySentences: [long],
    projects: Array.from({ length: 8 }, (_, index) => ({ name: `project${index}`, computerName: index % 2 ? 'RM' : null, line: long, activity: 10 - index })),
    mine: Array.from({ length: 6 }, (_, index) => ({ title: `세션 ${index}`, kind: 'question' as const, computerName: null })),
    schedules: Array.from({ length: 5 }, (_, index) => ({ at: iso(10 + index), content: long, computerName: null })),
  };
  const { script, longScript } = composeBriefing(input);
  assert.ok(script.length <= SHORT_SCRIPT_MAX_CHARS, `${script.length}`);
  assert.match(script, /project0에서는/, 'the most active project is kept');
  assert.ok(longScript.length > script.length);
  assert.match(longScript, /project7에서는/);
});

test('forEar: paths, links, hashes and ids come out', () => {
  assert.equal(forEar('커밋 a1b2c3d 로 올림 (https://x.vercel.app)'), '커밋 올림');
  assert.equal(forEar('어제는 `apps/web/server` 에서 고침'), '어제는 고침', 'a folder goes with its particle');
  assert.doesNotMatch(forEar('apps/web/src/main.tsx 를 고침'), /apps|\/| 를/, 'a file keeps only its name, read by kind, with its particle joined');
  assert.equal(forEar('세션 33333333-4444-5555-6666-777777777777 끝'), '세션 끝');
  assert.equal(forEar('C:\\Users\\alex\\naru 에서 시험'), '시험');
  assert.equal(forEar('Mac/Windows 둘 다'), 'Mac, Windows 둘 다');
  assert.equal(forEar('Alex-MacStudio에서는 고침', { keep: ['Alex-MacStudio'] }), 'Alex-MacStudio에서는 고침', 'a computer name is read as written');
  assert.equal(forEar('**굵게** 쓴 # 제목'), '굵게 쓴 제목');
});

test('words: counts, times, dates and particles', () => {
  assert.deepEqual([1, 2, 3, 4, 10, 12, 15].map(countWord), ['한', '두', '세', '네', '열', '열두', '15']);
  assert.equal(spokenTime(new Date(at(8))), '오전 여덟 시');
  assert.equal(spokenTime(new Date(at(14, 30))), '오후 두 시 삼십 분');
  assert.equal(spokenTime(new Date(at(12, 5))), '낮 열두 시 오 분');
  assert.equal(spokenTime(new Date(at(21))), '저녁 아홉 시');
  assert.equal(spokenDate('2026-06-10'), '유월 십일');
  assert.equal(spokenDate('2026-10-21'), '시월 이십일일');
  assert.equal(clipForEar('첫 문장이에요. 둘째 문장은 아주 길어요', 20), '첫 문장이에요.');
});

test('timing: due from the set time, once a day, not hours late, never when off', () => {
  const settings = normalizeBriefingSettings({ enabled: true, time: '08:00' });
  assert.equal(isBriefingDue(settings, at(7, 59), false), false, 'before the time');
  assert.equal(isBriefingDue(settings, at(8, 0), false), true, 'at the time');
  assert.equal(isBriefingDue(settings, at(8, 1), true), false, 'already made today');
  assert.equal(isBriefingDue(settings, at(12, 30), false), true, 'a hub that was off catches up the same morning');
  assert.equal(isBriefingDue(settings, at(13, 30), false), false, 'not five hours late');
  assert.equal(isBriefingDue({ ...settings, enabled: false }, at(8, 1), false), false, 'off');
  assert.equal(isBriefingDue(normalizeBriefingSettings({ time: '09:15' }), at(9, 14), false), false);
  assert.equal(isBriefingDue(normalizeBriefingSettings({ time: '09:15' }), at(9, 15), false), true);
});

test('settings: on at 08:00 by default; a time before the day closes or a broken one falls back', () => {
  assert.deepEqual(normalizeBriefingSettings(null), { enabled: true, time: '08:00' });
  assert.deepEqual(normalizeBriefingSettings({ time: '03:00' }), { enabled: true, time: '08:00' });
  assert.deepEqual(normalizeBriefingSettings({ time: '25:00' }), { enabled: true, time: '08:00' });
  assert.deepEqual(normalizeBriefingSettings({ time: '8:00' }), { enabled: true, time: '08:00' });
  assert.deepEqual(normalizeBriefingSettings({ enabled: false, time: '07:30' }), { enabled: false, time: '07:30' });
});

// ---------------------------------------------------------------------------
// The service on a real database
// ---------------------------------------------------------------------------

const SID_A = '11111111-2222-3333-4444-555555555555';
const SID_B = '11111111-2222-3333-4444-666666666666';
const SID_NIGHT = '11111111-2222-3333-4444-777777777777';

async function withDb(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-briefing-'));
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

function turn(sessionId: string, projectPath: string, index: number, startedAt: string, endedAt: string, outcome = 'done', waiting: string | null = null) {
  return { session_id: sessionId, turn_index: index, project_path: projectPath, started_at: startedAt, ended_at: endedAt, ask: '해 줘', answer: '했어요', preview: '했어요', tool_count: 1, files: '[]', commits: '[]', outcome, waiting, asks_user: 0 };
}

function seed(dir: string) {
  const project = path.join(dir, 'mainbridge');
  const other = path.join(dir, 'scratch');
  projectsDb.registerProject(project);
  projectsDb.registerProject(other);
  for (const [sessionId, projectPath, name] of [[SID_A, project, '흐름 화면'], [SID_B, other, '시험'], [SID_NIGHT, project, '밤 작업']] as const) {
    sessionsDb.createSession(sessionId, 'claude', projectPath, name, iso(9, 0, 3), iso(9, 0, 3), path.join(dir, `${sessionId}.jsonl`), 'auto');
  }
  const file = (sessionId: string) => ({ jsonl_path: path.join(dir, `${sessionId}.jsonl`), session_id: sessionId, turn_offset: 0, turn_index: 0, size: 0, updated_at: iso(9, 0, 3) });
  workLogDb.saveParsedTurns([0, 1, 2, 3].map((index) => turn(SID_A, project, index, iso(14, index * 5, 3), iso(14, index * 5 + 2, 3))), file(SID_A));
  // Still waiting on a question (an open tool call in the transcript).
  workLogDb.saveParsedTurns([turn(SID_B, other, 0, iso(15, 0, 3), iso(15, 1, 3)), turn(SID_B, other, 1, iso(7, 50), iso(7, 55), 'running', 'question')], file(SID_B));
  // Ended in the night.
  workLogDb.saveParsedTurns([turn(SID_NIGHT, project, 0, iso(1, 0), iso(1, 30))], file(SID_NIGHT));
  workLogDb.saveDayDigest({ scope: 'computer', date: '2026-11-03', data: JSON.stringify({ sentence: '어제는 흐름 화면을 손봤다.', projects: [{ projectPath: project, line: '보기 전환을 더함', waiting: [] }] }), input_marker: 'x', made_at: iso(4, 15), usage: null });
  const { id: userId } = userDb.createUser('alex', 'x') as unknown as { id: number };
  const insert = getConnection().prepare(`INSERT INTO scheduled_messages (id, user_id, session_id, content, options, scheduled_for, status) VALUES (?, ${Number(userId) || 1}, ?, ?, ?, ?, 'pending')`);
  insert.run('s1', SID_A, '오늘 회의 정리해 줘', '{}', iso(11, 0));
  insert.run('s2', SID_A, '한도 끝나면 이어서', JSON.stringify({ naruAuto: 'rate-limit-resume' }), iso(9, 0));
  insert.run('s3', SID_A, '내일 일', '{}', iso(9, 0, 5));
  return { project, other };
}

const RM = { id: 'rm', name: 'RM' };
const OFF = { id: 'air', name: '맥북 에어' };

function remoteJson(calls: string[]) {
  return async (computer: { id: string }, remotePath: string) => {
    calls.push(`${computer.id} ${remotePath}`);
    if (computer.id === OFF.id) throw new Error('fetch failed');
    if (remotePath.startsWith('/api/flow/digest')) return { digest: { sentence: '윈도 경로를 고쳤다.', projects: [{ projectPath: 'C:\\Users\\alex\\naru-scratch', line: '경로 시험', waiting: [] }] } };
    if (remotePath.startsWith('/api/flow/day?date=2026-11-03')) return { sessions: [{ sessionId: 'r1', title: 'RM 세션', projectPath: 'C:\\Users\\alex\\naru-scratch', projectName: 'naru-scratch', turnCount: 2, status: 'idle', latest: { outcome: 'done', endedAt: iso(2, 0) } }] };
    if (remotePath.startsWith('/api/flow/day')) return { sessions: [{ sessionId: 'r2', title: 'RM 승인', projectPath: 'C:\\x', projectName: 'x', turnCount: 1, status: 'mine', waiting: 'approval', latest: { outcome: 'running', endedAt: iso(7, 0) } }] };
    if (remotePath.startsWith('/api/computer/status')) return { sessionsAwaitingApproval: ['r2'] };
    if (remotePath.startsWith('/api/scheduled-messages')) return { success: true, data: [{ status: 'pending', scheduledFor: iso(15, 0), content: 'RM 예약', options: {} }, { status: 'pending', scheduledFor: iso(16, 0), content: '자동 재개', options: { naruAuto: 'turn-recovery' } }] };
    throw new Error(`unexpected ${remotePath}`);
  };
}

function makeService(dir: string, clock: { now: number }, options: { hub?: boolean; synthesize?: ((script: string) => Promise<Buffer>) | null } = {}) {
  const events: BriefingEvent[] = [];
  const calls: string[] = [];
  const spoken: string[] = [];
  const service = createMorningBriefing({
    now: () => clock.now,
    isHub: () => options.hub ?? true,
    remoteComputers: () => [RM, OFF],
    remoteJson: remoteJson(calls),
    boardSnapshot: () => null,
    awaitingIds: () => [],
    synthesize: options.synthesize === undefined ? async (script) => { spoken.push(script); return Buffer.from(`mp3:${script.length}`); } : options.synthesize,
    assetsDir: path.join(dir, 'assets'),
    broadcast: (event) => events.push(event),
    log: () => {},
  });
  return { service, events, calls, spoken };
}

test('service: gathers this computer and the others, skips the one that is off, reads without model calls', async () => {
  await withDb(async (dir) => {
    seed(dir);
    const { service, calls } = makeService(dir, { now: at(8, 0, 4) });
    const input = await service.gather(at(8, 0, 4));
    assert.deepEqual(input.yesterdaySentences, ['어제는 흐름 화면을 손봤다.', 'On RM: 윈도 경로를 고쳤다.']);
    assert.deepEqual(input.projects.map((project) => [project.name, project.computerName, project.line, project.activity]), [
      ['mainbridge', null, '보기 전환을 더함', 5],
      ['scratch', null, '시험', 1],
      ['naru-scratch', 'RM', '경로 시험', 2],
    ]);
    assert.deepEqual(input.offline, ['맥북 에어']);
    assert.deepEqual(input.mine.map((item) => [item.title, item.kind, item.computerName]), [['시험', 'question', null], ['RM 승인', 'approval', 'RM']]);
    assert.equal(input.finishedOvernight, 2, 'this computer and RM, each once');
    assert.deepEqual(input.schedules.map((item) => item.content), ['오늘 회의 정리해 줘', 'RM 예약'], "server-made rows and tomorrow's are left out");
    assert.ok(calls.filter((call) => call.startsWith('rm /api/flow/digest')).every((call) => call.includes('build=0')), 'never starts a digest over there');
    assert.ok(calls.filter((call) => call.startsWith('rm /api/flow/day')).every((call) => call.includes('summarize=0')), 'never starts summaries over there');
  });
});

test('job: nothing before the time; at the time one row, two mp3s and a signal; not again that day', async () => {
  await withDb(async (dir) => {
    seed(dir);
    writeBriefingSettings({ enabled: true, time: '08:00' });
    const clock = { now: at(7, 59, 4) };
    const { service, events, spoken } = makeService(dir, clock);
    assert.equal(await service.tick(), null);
    assert.equal(briefingDb.get('2026-11-04'), null);

    clock.now = at(8, 1, 4);
    const row = await service.tick();
    assert.ok(row);
    assert.equal(row.date, '2026-11-04');
    assert.equal(row.asset, 'naru-briefing-2026-11-04.mp3');
    assert.equal(row.long_asset, 'naru-briefing-2026-11-04-long.mp3');
    assert.equal(row.audio_error, null);
    assert.equal(await readFile(path.join(dir, 'assets', row.asset!), 'utf8'), `mp3:${row.script.length}`);
    assert.deepEqual(spoken, [row.script, row.long_script], 'short then long, with the scripts as stored');
    assert.match(row.script, /맥북 에어 was offline|맥북 에어 컴퓨터는 꺼져 있어서 빠졌어요/);
    assertForEar(row.script);
    assert.equal(row.made_at, new Date(clock.now).toISOString());
    assert.deepEqual(events.map((event) => [event.kind, event.date, event.asset]), [['briefing_ready', '2026-11-04', 'naru-briefing-2026-11-04.mp3']]);

    clock.now = at(8, 2, 4);
    assert.equal(await service.tick(), null, 'once a day');
    assert.equal(events.length, 1);
  });
});

test('job: only the hub makes it; off means off; a failed voice is kept as text and retried', async () => {
  await withDb(async (dir) => {
    seed(dir);
    const clock = { now: at(8, 5, 4) };
    const notHub = makeService(dir, clock, { hub: false });
    assert.equal(await notHub.service.tick(), null);
    assert.equal(briefingDb.get('2026-11-04'), null, 'a computer that is not the hub skips the job');

    writeBriefingSettings({ enabled: false });
    const off = makeService(dir, clock);
    assert.equal(await off.service.tick(), null);
    assert.equal(briefingDb.get('2026-11-04'), null);

    writeBriefingSettings({ enabled: true });
    let fail = true;
    const flaky = makeService(dir, clock, { synthesize: async () => { if (fail) throw new Error('TTS backend answered 503'); return Buffer.from('ok'); } });
    const made = await flaky.service.tick();
    assert.equal(made?.asset, null);
    assert.match(made?.audio_error ?? '', /503/);
    assert.ok(made?.script.length, 'the script is kept');
    fail = false;
    clock.now = at(8, 6, 4);
    const retried = await flaky.service.tick();
    assert.equal(retried?.asset, 'naru-briefing-2026-11-04.mp3');
    assert.equal(retried?.audio_attempts, 2);
    assert.equal(flaky.events.length, 2, 'told again once the voice is there');
  });
});

test('API: 404 before, the script and audio after; settings round-trip', async () => {
  await withDb(async (dir) => {
    seed(dir);
    const clock = { now: at(8, 0, 4) };
    const { service } = makeService(dir, clock);
    const app = express().use('/api/flow/briefing', createBriefingRouter(service, () => clock.now));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/flow/briefing`;
      assert.equal((await fetch(`${base}?date=2026-11-04`)).status, 404);
      assert.equal((await fetch(`${base}?date=nope`)).status, 400);
      const rebuilt = await fetch(`${base}/rebuild`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.equal(rebuilt.status, 200);
      const body = await (await fetch(`${base}?date=2026-11-04`)).json() as Record<string, string | null>;
      assert.match(body.script!, /^(좋은 아침이에요|Good morning\.)/);
      assert.match(body.longScript!, /(scratch에서는 시험\.|In scratch, 시험\.)/);
      assert.equal(body.audioUrl, '/api/assets/files/naru-briefing-2026-11-04.mp3');
      assert.equal(body.longAudioUrl, '/api/assets/files/naru-briefing-2026-11-04-long.mp3');
      assert.match(body.audioLink!, /^\/api\/assets\/d\/naru-briefing-2026-11-04\.mp3\?exp=\d+&sig=/);
      assert.equal(body.madeAt, new Date(clock.now).toISOString());
      assert.equal((await (await fetch(base)).json() as { date: string }).date, '2026-11-04', 'today when no date');

      const settings = await (await fetch(`${base}/settings`)).json() as Record<string, unknown>;
      assert.deepEqual([settings.enabled, settings.time, settings.isHub], [true, '08:00', true]);
      const saved = await (await fetch(`${base}/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false, time: '07:30' }) })).json() as Record<string, unknown>;
      assert.deepEqual([saved.enabled, saved.time], [false, '07:30']);
      assert.equal(appConfigDb.get('flow.briefing'), JSON.stringify({ enabled: false, time: '07:30' }));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test('API /view: the flow tab reads yesterday before the briefing is made, saves nothing, then carries the audio', async () => {
  await withDb(async (dir) => {
    seed(dir);
    const clock = { now: at(7, 0, 4) };
    const { service, calls } = makeService(dir, clock);
    const app = express().use('/api/flow/briefing', createBriefingRouter(service, () => clock.now));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/flow/briefing`;
      const early = await (await fetch(`${base}/view`)).json() as Record<string, any>;
      assert.equal(early.date, '2026-11-04');
      assert.equal(early.yesterday, '2026-11-03');
      assert.deepEqual(early.yesterdaySentences, ['어제는 흐름 화면을 손봤다.', 'On RM: 윈도 경로를 고쳤다.']);
      assert.deepEqual(early.projects.map((project: { name: string }) => project.name), ['mainbridge', 'naru-scratch', 'scratch'], 'most work first');
      assert.deepEqual(early.offline, ['맥북 에어']);
      assert.equal(early.briefing, null, 'no briefing yet at 07:00');
      assert.equal(briefingDb.get('2026-11-04'), null, 'reading does not make the day\'s briefing (the 08:00 job still does)');

      const asked = calls.length;
      await fetch(`${base}/view`);
      assert.equal(calls.length, asked, 'read again within a minute: the other computers are not asked again');

      clock.now = at(8, 1, 4);
      await service.build();
      const beforeRead = calls.length;
      const later = await (await fetch(`${base}/view`)).json() as Record<string, any>;
      assert.equal(later.briefing.audioUrl, '/api/assets/files/naru-briefing-2026-11-04.mp3', 'the made briefing comes with it, though the last read is under a minute old');
      assert.equal(calls.length, beforeRead, 'once made, it answers from what the briefing was made of (no computer asked)');
      assert.equal(later.readAt, new Date(at(8, 1, 4)).toISOString());
      assert.deepEqual(later.offline, ['맥북 에어']);
      assert.deepEqual(later.schedules.map((item: { content: string }) => item.content), ['오늘 회의 정리해 줘', 'RM 예약']);
      clock.now = at(12, 0, 4);
      const noon = await (await fetch(`${base}/view`)).json() as Record<string, any>;
      assert.deepEqual(noon.schedules.map((item: { content: string }) => item.content), ['RM 예약'], 'the 11:00 one has gone by');
      await fetch(`${base}/view?fresh=1`);
      assert.ok(calls.length > beforeRead, 'fresh=1 reads again now');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test('compose: real digest text — asides in brackets, "오늘" of the digest day, long counts, cuts at a clause', () => {
  const { script } = composeBriefing({
    date: '2026-11-04',
    yesterdaySentences: ['오늘 sample-app 흐름 탭(M10)을 완성해 푸시하고 STEERING 문제를 고쳤으며, web-shop의 Cloudflare 이전 4단계 대부분과 결제 환불 수정을 커밋했고, docs의 비교 정리와 성능 조사를 했다. (기다리는 것: 검수 4건($88.6'],
    projects: [], offline: [], mine: [], finishedOvernight: 14, schedules: [],
  });
  assert.match(script, /먼저 어제 한 일이에요\. sample-app 흐름 탭을 완성해/, '"오늘" of the digest day and the bracket aside go');
  assert.doesNotMatch(script, /[()]|M10|88/);
  assert.match(script, /성능 조사를 했다\. 지금 기다리는/, 'the unclosed aside is gone up to its end');
  assert.equal(clipForEar('흐름 탭을 완성해 푸시하고 문제를 고쳤으며, 환불 수정을 커밋했고, 비교와 조사를 했다', 40), '흐름 탭을 완성해 푸시하고 문제를 고쳤으며, 환불 수정을 커밋했고', 'cut at a clause break');
  assert.match(script, /밤사이 끝난 일이 14개 있어요\./);
});

test('briefing: the settings page names the next making time — today while ahead, else tomorrow', async () => {
  const { nextScheduledAt } = await import('@/modules/flow/briefing.compose.js');
  const settings = { enabled: true, time: '08:00' };
  const morning = new Date(2026, 10, 4, 7, 30).getTime();
  const afternoon = new Date(2026, 10, 4, 15, 0).getTime();
  assert.equal(nextScheduledAt(settings, morning), new Date(2026, 10, 4, 8, 0).getTime());
  assert.equal(nextScheduledAt(settings, afternoon), new Date(2026, 10, 5, 8, 0).getTime());
  assert.equal(nextScheduledAt(settings, new Date(2026, 10, 30, 9, 0).getTime()), new Date(2026, 11, 1, 8, 0).getTime(), 'month end');
});
