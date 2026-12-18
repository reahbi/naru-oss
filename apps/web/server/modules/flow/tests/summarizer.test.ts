import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb, workLogDb } from '@/modules/database/index.js';
import type { WorkLogRow } from '@/modules/database/index.js';
import {
  buildSummaryInput,
  createFlowRouter,
  createSummarizer,
  decideTitle,
  endsAsking,
  ingestTranscript,
  parseSummaryOutput,
  sessionStatus,
  summarySystemPrompt,
} from '@/modules/flow/index.js';
import type { SummaryModel } from '@/modules/flow/index.js';
import { GATEWAY_ROUTE } from '@/modules/providers/list/claude/claude-gateway.js';

// naru (M10, specs/flow.md §6): the summarizer's rules, with a fake model.

const SID = '22222222-3333-4444-5555-666666666666';

test('a reply hands the turn back only when its last paragraph asks', () => {
  assert.equal(endsAsking('고쳤습니다.\n\n지금 재시작할까요?'), true);
  assert.equal(endsAsking('두 가지 중 골라 주세요.\n1. A\n2. B\n\n어느 쪽으로 할지 정해 주세요.'), true);
  assert.equal(endsAsking('왜 안 됐을까요? 원인은 캐시였습니다.\n\n고쳐서 테스트 10개가 통과했습니다.'), false, 'a question in the middle is not a hand-back');
  assert.equal(endsAsking('Should I push it?'), true);
  assert.equal(endsAsking('커밋했습니다.'), false);
  assert.equal(endsAsking('정해지지 않았습니다. 세 가지 중에 골라 주세요.\n1. 막는다\n2. 허용한다\n3. 끈다'), true, 'an ask before a closing list of choices');
  assert.equal(endsAsking('**업데이트는 어떻게 할까요?**\n1. 지켜보다 한다\n2. 직접 누른다'), true);
  assert.equal(endsAsking('이 문구로 괜찮다고 하시면 심사에 제출하겠습니다.'), true);
  assert.equal(endsAsking('체중을 알려주시면 더 정확히 맞춰 드릴게요.'), false, 'an offer is not a hand-back');
  assert.equal(endsAsking(''), false);
});

test('the title moves on the first summary, then only after two topic changes in a row', () => {
  const digest = (title: string | null, streak = 0) => ({
    session_id: 's', title, status_line: null, next: null, waiting: null, topics: '[]', last_turn_index: 3,
    topic_change_streak: streak, summarized_at: null, attempts: 0, last_error: null, last_usage: null,
  });
  assert.deepEqual(decideTitle({ previous: null, proposed: '로그인 버그', topicChanged: false, force: false }), { title: '로그인 버그', changed: true, streak: 0 });
  assert.deepEqual(decideTitle({ previous: digest('로그인 버그'), proposed: '배포', topicChanged: true, force: false }), { title: '로그인 버그', changed: false, streak: 1 }, 'one side question keeps the name');
  assert.deepEqual(decideTitle({ previous: digest('로그인 버그', 1), proposed: '배포', topicChanged: true, force: false }), { title: '배포', changed: true, streak: 0 });
  assert.deepEqual(decideTitle({ previous: digest('로그인 버그', 1), proposed: '로그인', topicChanged: false, force: false }), { title: '로그인 버그', changed: false, streak: 0 }, 'a streak breaks');
  assert.deepEqual(decideTitle({ previous: digest('로그인 버그'), proposed: '새 이름', topicChanged: false, force: true }), { title: '새 이름', changed: true, streak: 0 }, '[제목 다시 짓기]');
});

const row = (index: number, extra: Partial<WorkLogRow> = {}): WorkLogRow => ({
  session_id: SID, turn_index: index, project_path: null, started_at: `2026-11-02T10:0${index}:00.000Z`, ended_at: `2026-11-02T10:0${index}:30.000Z`,
  ask: `요청 ${index} ` + 'ㄱ'.repeat(200), answer: `답 ${index} ` + 'ㄴ'.repeat(580), preview: `미리보기 ${index}`, tool_count: 1, files: '["src/a.ts"]',
  commits: '[{"hash":"abc1234","subject":"fix: a"}]', outcome: 'done', waiting: null, asks_user: 0, kind: null, head: null, body: null,
  topic_changed: null, summarized_at: null, anchor: null, links: '[]', ...extra,
});

test('the input stays under 6,000 characters by cutting the oldest turns to their preview', () => {
  const turns = Array.from({ length: 9 }, (_, index) => row(index));
  const text = buildSummaryInput({ title: '제목', topic: null, turns }, 'ko');
  assert.ok(text.length <= 6000, `${text.length}`);
  assert.match(text, /답: 미리보기 0/, 'the oldest turn is its preview');
  assert.match(text, /답: 답 8 ㄴ/, 'the newest turn keeps its answer');
  assert.match(text, /커밋: fix: a/);
  assert.match(text, /바뀐 파일: a\.ts/);
});

test('model output is checked: unknown turns dropped, unknown kinds become build', () => {
  const output = parseSummaryOutput({ turns: [{ index: 1, kind: 'weird', head: ' 로그인  수정 ', body: 'x' }, { index: 99, kind: 'build', head: 'no', body: '' }], title: '로그인', topicChanged: false, status: 's', next: '', waiting: '' }, [1, 2], 'ko');
  assert.deepEqual(output?.turns, [{ index: 1, kind: 'build', head: '로그인 수정', body: 'x' }]);
  assert.equal(parseSummaryOutput('not json', [1], 'ko'), null);
  assert.equal(parseSummaryOutput({ turns: [], title: 't', waiting: '""', next: '없음', status: 's' }, [1], 'ko')?.waiting, '', 'a quoted empty string is empty');
  assert.equal(parseSummaryOutput({ turns: [], title: '' }, [1], 'ko'), null);
});

async function withDb(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-summary-'));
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

const jsonl = (rows: unknown[]) => rows.map((value) => JSON.stringify(value)).join('\n') + '\n';
let clock = Date.now() - 3 * 60 * 60 * 1000;
const at = () => new Date((clock += 60_000)).toISOString();
const prompt = (text: string) => ({ type: 'user', sessionId: SID, timestamp: at(), message: { role: 'user', content: text } });
const reply = (text: string) => ({ type: 'assistant', sessionId: SID, timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text }] } });

async function setUp(dir: string, rows: unknown[]) {
  const project = path.join(dir, 'repo');
  projectsDb.registerProject(project);
  const file = path.join(dir, `${SID}.jsonl`);
  sessionsDb.createSession(SID, 'claude', project, '첫 메시지', new Date().toISOString(), new Date().toISOString(), file, 'auto');
  await writeFile(file, jsonl(rows));
  await ingestTranscript(file, SID);
  return file;
}

function fakeModel(outputs: unknown[]): SummaryModel & { calls: string[] } {
  const calls: string[] = [];
  const model = (async (prompt: string) => {
    calls.push(prompt);
    const next = outputs.shift();
    if (next instanceof Error) throw next;
    return { output: next, usage: { ms: 1, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, costUsd: 0.001, route: 'subscription' as const } };
  }) as unknown as SummaryModel & { calls: string[] };
  model.calls = calls;
  return model;
}

const settings = () => ({ enabled: true, quietMinutes: 5, route: 'subscription' as const });

test('a summary writes each turn\'s lines, the digest and the session title; a name the user set stays', async () => {
  await withDb(async (dir) => {
    await setUp(dir, [prompt('로그인 고쳐줘'), reply('로그인 버그를 고쳤습니다.'), prompt('배포는?'), reply('배포했습니다.\n\n다음으로 iOS도 할까요?')]);
    const model = fakeModel([{
      turns: [{ index: 0, kind: 'build', head: '로그인 버그 수정', body: '세션 쿠키 만료 확인' }, { index: 1, kind: 'deploy', head: '배포', body: '1.2.0 배포' }],
      title: '로그인 버그와 배포', topicChanged: false, status: '배포까지 끝', next: 'iOS 배포', waiting: 'iOS도 할지 정하기',
    }]);
    const titled: string[] = [];
    const summarizer = createSummarizer({ model, settings, onTitleChanged: (id) => titled.push(id) });
    const result = await summarizer.summarize(SID);
    assert.equal(result.done, true);
    assert.equal(model.calls.length, 1);
    const turns = workLogDb.listTurns(SID);
    assert.deepEqual(turns.map((turn) => [turn.kind, turn.head, turn.waiting]), [['build', '로그인 버그 수정', null], ['deploy', '배포', 'confirm']]);
    const digest = workLogDb.getDigest(SID);
    assert.equal(digest?.title, '로그인 버그와 배포');
    assert.equal(digest?.next, 'iOS 배포');
    assert.equal(digest?.last_turn_index, 1);
    assert.equal(JSON.parse(digest?.topics ?? '[]').length, 1);
    assert.equal(sessionsDb.getSessionById(SID)?.custom_name, '로그인 버그와 배포');
    assert.deepEqual(titled, [SID]);
    // M11 (everyday-flow §5.3): a finished turn that asks back is not 내 차례 — it is the line's "정할 것".
    assert.deepEqual(sessionStatus(turns[1], null), { status: 'idle', waiting: 'confirm' });
    assert.deepEqual(sessionStatus(turns[1], { state: 'idle', waitingKind: null, lastActivityAt: turns[1].started_at, readAt: new Date().toISOString() }), { status: 'idle', waiting: 'confirm' }, 'opening the session keeps the decision on the line');

    assert.deepEqual(await summarizer.summarize(SID), { done: false, reason: 'nothing new' }, 'nothing new, no call');

    sessionsDb.updateSessionCustomName(SID, '내가 지은 이름', 'manual');
    const retitle = createSummarizer({ model: fakeModel([{ turns: [], title: '다른 제목', topicChanged: true, status: '', next: '', waiting: '' }]), settings });
    await retitle.summarizeNow(SID);
    assert.equal(sessionsDb.getSessionById(SID)?.custom_name, '내가 지은 이름', 'a manual name always wins');
  });
});

test('a failed call keeps the free preview, records the error and is not fatal', async () => {
  await withDb(async (dir) => {
    await setUp(dir, [prompt('하나'), reply('첫 답입니다.')]);
    const summarizer = createSummarizer({ model: fakeModel([new Error('network down')]), settings });
    const result = await summarizer.summarize(SID);
    assert.equal(result.done, false);
    const [turn] = workLogDb.listTurns(SID);
    assert.equal(turn.preview, '첫 답입니다.');
    assert.equal(turn.head, null);
    assert.equal(workLogDb.getDigest(SID)?.attempts, 1);
    assert.match(workLogDb.getDigest(SID)?.last_error ?? '', /network down/);
    summarizer.stop();
  });
});

test('a hand-back is summarized at once; an ordinary finished turn waits for the quiet period', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 60_000;
    await setUp(dir, [prompt('하나'), reply('했습니다.')]);
    const model = fakeModel([{ turns: [{ index: 0, kind: 'build', head: 'h', body: 'b' }], title: 't', topicChanged: false, status: '', next: '', waiting: '' }]);
    const summarizer = createSummarizer({ model, settings });
    summarizer.noteActivity(SID);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(model.calls.length, 0, 'waits 5 quiet minutes');
    summarizer.stop();
  });
  await withDb(async (dir) => {
    clock = Date.now() - 60_000;
    await setUp(dir, [prompt('하나'), reply('두 가지가 있습니다.\n\n어느 쪽으로 할까요?')]);
    assert.equal(workLogDb.getLastTurn(SID)?.asks_user, 1);
    const model = fakeModel([{ turns: [{ index: 0, kind: 'answer', head: 'h', body: 'b' }], title: 't', topicChanged: false, status: '', next: '', waiting: '방향 고르기' }]);
    const summarizer = createSummarizer({ model, settings });
    assert.deepEqual(sessionStatus(workLogDb.getLastTurn(SID), null), { status: 'idle', waiting: 'confirm' }, 'the text rule before any summary (not 내 차례, §5.3)');
    summarizer.noteActivity(SID);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(model.calls.length, 1, 'summarized at once');
    summarizer.stop();
  });
});

test('old activity does not wake the summarizer (a re-read of the past is not news)', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 3 * 60 * 60_000;
    await setUp(dir, [prompt('하나'), reply('어느 쪽으로 할까요?')]);
    const model = fakeModel([]);
    const summarizer = createSummarizer({ model, settings });
    summarizer.noteActivity(SID);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(model.calls.length, 0);
    summarizer.stop();
  });
});

test('switched off: nothing is called, the turns keep their previews', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 60 * 60_000;
    await setUp(dir, [prompt('하나'), reply('어느 쪽으로 할까요?')]);
    const model = fakeModel([]);
    const summarizer = createSummarizer({ model, settings: () => ({ enabled: false, quietMinutes: 5, route: 'subscription' }) });
    summarizer.noteActivity(SID);
    summarizer.requestQuiet([SID]);
    assert.deepEqual(await summarizer.summarize(SID), { done: false, reason: 'disabled' });
    assert.equal(model.calls.length, 0);
  });
});

test('API: the session carries its summary; [제목 다시 짓기] renames; settings round-trip', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 60 * 60_000;
    await setUp(dir, [prompt('하나'), reply('했습니다.')]);
    const model = fakeModel([
      { turns: [{ index: 0, kind: 'build', head: '처음', body: 'b' }], title: '처음 제목', topicChanged: false, status: '끝', next: '', waiting: '' },
      { turns: [{ index: 0, kind: 'build', head: '다시', body: 'b' }], title: '새 제목', topicChanged: false, status: '끝', next: '', waiting: '' },
    ]);
    const summarizer = createSummarizer({ model, settings });
    await summarizer.summarize(SID);
    const app = express().use('/api/flow', createFlowRouter({ boardSnapshot: () => null, summarizer }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/flow`;
      const detail = await (await fetch(`${base}/sessions/${SID}/turns`)).json() as { summary: { title: string }; turns: Array<{ head: string }> };
      assert.equal(detail.summary.title, '처음 제목');
      assert.equal(detail.turns[0].head, '처음');
      const retitled = await (await fetch(`${base}/sessions/${SID}/retitle`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json() as { title: string };
      assert.equal(retitled.title, '새 제목');
      const saved = await (await fetch(`${base}/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ quietMinutes: 10, route: GATEWAY_ROUTE, enabled: false }) })).json();
      assert.deepEqual(saved, { enabled: false, quietMinutes: 10, route: GATEWAY_ROUTE, previewDomains: [], onFinish: true }, 'onFinish defaults on (deck.md §7)');
      assert.deepEqual(await (await fetch(`${base}/settings`)).json(), saved);
      const clamped = await (await fetch(`${base}/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ quietMinutes: 999 }) })).json() as { quietMinutes: number };
      assert.equal(clamped.quietMinutes, 5, 'out of range falls back to the default');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      summarizer.stop();
    }
  });
});

test('the summary is asked in the owner\'s language: Korean wording as it was, English wording with wider limits', () => {
  const turns = [row(0), row(1)];
  const ko = buildSummaryInput({ title: null, topic: null, turns }, 'ko');
  assert.match(ko, /^지금 제목: \(없음\)\n지금 주제: \(없음\)/);
  assert.match(ko, /\[턴 1\] 10:01\n요청: 요청 1/);
  const en = buildSummaryInput({ title: null, topic: null, turns }, 'en');
  assert.match(en, /^Current title: \(none\)\nCurrent topic: \(none\)/);
  assert.match(en, /\[Turn 1\] 10:01\nRequest: 요청 1/);
  assert.match(en, /Changed files: a\.ts/);
  assert.match(en, /Commits: fix: a/);
  assert.doesNotMatch(en, /요청:|답:|바뀐 파일|커밋:/, 'no Korean label in the English input');
  // A language with no pack of its own gets the English one.
  assert.equal(buildSummaryInput({ title: null, topic: null, turns }, 'fr'), en);

  assert.match(summarySystemPrompt('ko'), /^코딩 에이전트 세션의 최근 턴들을/);
  assert.match(summarySystemPrompt('en'), /^Summarize the latest turns of a coding-agent session/);
  assert.doesNotMatch(summarySystemPrompt('en'), /[가-힣]/);
  for (const field of ['turns', 'title', 'topicChanged', 'status', 'next', 'waiting', 'deckHead', 'deckLine', 'risky']) {
    assert.ok(summarySystemPrompt('en').includes(`${field}`), `the English prompt explains ${field}`);
    assert.ok(summarySystemPrompt('ko').includes(`${field}`), `the Korean prompt explains ${field}`);
  }

  // English says the same thing in more letters, so more of each field is kept.
  const long = { turns: [{ index: 1, kind: 'build', head: 'h'.repeat(100), body: 'b'.repeat(400) }], title: 't'.repeat(100), status: 's'.repeat(400), next: '', waiting: '', deckHead: 'd'.repeat(100), deckLine: 'l'.repeat(200) };
  const keptKo = parseSummaryOutput(long, [1], 'ko')!;
  const keptEn = parseSummaryOutput(long, [1], 'en')!;
  assert.deepEqual([keptKo.turns[0].head.length, keptKo.turns[0].body.length, keptKo.title.length, keptKo.status.length, keptKo.deckHead.length, keptKo.deckLine.length], [40, 120, 40, 160, 20, 48]);
  assert.deepEqual([keptEn.turns[0].head.length, keptEn.turns[0].body.length, keptEn.title.length, keptEn.status.length, keptEn.deckHead.length, keptEn.deckLine.length], [60, 240, 60, 240, 40, 96]);
});

// M15 (deck.md §6.1.1, §7): the deck strip's own title/line, and "summarize when it finishes".

test('the deck title and line come from the same summary; an empty one keeps the last', async () => {
  const output = parseSummaryOutput({ turns: [], title: 't', status: '', next: '', waiting: '', deckHead: ' 덱 오픈소스  14개 조사 ', deckLine: 'N4 Pro 직접 지원은 없고, DeckBridge 방식이 가장 가깝다.' + ' 그리고'.repeat(10) }, [1], 'ko');
  assert.equal(output?.deckHead, '덱 오픈소스 14개 조사');
  assert.ok((output?.deckLine.length ?? 0) <= 48, 'a long line is clipped');
  assert.equal(parseSummaryOutput({ turns: [], title: 't' }, [1], 'ko')?.deckHead, '', 'an old-style answer still parses');
  await withDb(async (dir) => {
    clock = Date.now() - 60 * 60_000;
    await setUp(dir, [prompt('조사해줘'), reply('조사했습니다.'), prompt('더'), reply('더 했습니다.')]);
    const model = fakeModel([
      { turns: [{ index: 0, kind: 'research', head: '조사', body: 'b' }], title: '덱 조사', topicChanged: false, status: '', next: '', waiting: '', deckHead: '덱 오픈소스 조사', deckLine: '직접 지원은 없다.' },
      { turns: [{ index: 1, kind: 'research', head: '더', body: 'b' }], title: '덱 조사', topicChanged: false, status: '', next: '', waiting: '', deckHead: '', deckLine: '' },
    ]);
    const summarizer = createSummarizer({ model, settings });
    await summarizer.summarize(SID);
    assert.equal(workLogDb.getDigest(SID)?.deck_head, '덱 오픈소스 조사');
    assert.equal(workLogDb.getDigest(SID)?.deck_line, '직접 지원은 없다.');
    // A later summary that left them out keeps the last ones (the strip never goes blank).
    workLogDb.saveSummary(SID, [], { ...workLogDb.getDigest(SID)!, last_turn_index: 0 }, null);
    await summarizer.summarize(SID);
    assert.equal(workLogDb.getDigest(SID)?.deck_head, '덱 오픈소스 조사');
    summarizer.stop();
  });
});

test('with onFinish a finished turn is summarized right after it settles; off, it waits for the quiet period', async () => {
  const onFinish = () => ({ enabled: true, quietMinutes: 5, route: 'subscription' as const, onFinish: true });
  await withDb(async (dir) => {
    clock = Date.now() - 4 * 60_000; // prompt 3 min ago, reply 2 min ago: past FINISH_SETTLE_MS, inside the 5 quiet minutes
    await setUp(dir, [prompt('하나'), reply('했습니다.')]);
    const model = fakeModel([{ turns: [{ index: 0, kind: 'build', head: 'h', body: 'b' }], title: 't', topicChanged: false, status: '', next: '', waiting: '', deckHead: '한 일', deckLine: '했다.' }]);
    const summarizer = createSummarizer({ model, settings: onFinish });
    summarizer.noteActivity(SID);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(model.calls.length, 1, 'summarized without the 5 quiet minutes');
    assert.equal(workLogDb.getDigest(SID)?.deck_head, '한 일');
    summarizer.stop();
  });
  await withDb(async (dir) => {
    clock = Date.now() - 4 * 60_000;
    await setUp(dir, [prompt('하나'), reply('했습니다.')]);
    const model = fakeModel([]);
    const summarizer = createSummarizer({ model, settings: () => ({ ...onFinish(), onFinish: false }) });
    summarizer.noteActivity(SID);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(model.calls.length, 0, 'off: waits for the quiet period');
    summarizer.stop();
  });
});

test('Gemini summary model extracts fenced/surrounded JSON, retries once on broken JSON, and respects FLOW_SUMMARY_GEMINI_MODEL', async () => {
  const { createSummaryModel, extractJsonFromModelText, FLOW_SUMMARY_GEMINI_MODEL } = await import('@/modules/flow/summarizer.model.js');
  assert.deepEqual(extractJsonFromModelText('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJsonFromModelText('여기 결과입니다:\n```json\n{"title":"테스트","turns":[]}\n```'), { title: '테스트', turns: [] });
  assert.deepEqual(extractJsonFromModelText('앞말 {"title":"쉼표",} 뒷말'), { title: '쉼표' });
  assert.equal(extractJsonFromModelText('완전한 평문'), null);

  const calls: Array<{ model: string; prompt: string; system: string }> = [];
  const replies = [
    '잘못된 비-JSON 응답입니다',
    '```json\n{"turns":[{"index":0,"kind":"build","head":"요약","body":"완료"}],"title":"제목","topicChanged":false,"status":"끝","next":"","waiting":"","deckHead":"요약","deckLine":"완료.","risky":false}\n```',
  ];
  const model = createSummaryModel({
    provider: () => 'gemini',
    geminiRun: async (input) => {
      calls.push({ model: input.model, prompt: input.prompt, system: input.system });
      return { text: replies.shift() ?? '', usage: { input: 100, output: 50, cacheRead: 0 } };
    },
  });
  const res = await model('입력 턴', 'subscription');
  assert.equal(calls.length, 2, 'retries once when first output is not valid JSON');
  assert.equal(calls[0].model, FLOW_SUMMARY_GEMINI_MODEL);
  assert.equal(res.usage.route, 'gemini');
  assert.equal((res.output as { title: string }).title, '제목');

  const prevEnv = process.env.FLOW_SUMMARY_GEMINI_MODEL;
  process.env.FLOW_SUMMARY_GEMINI_MODEL = 'gemini-4-hydrogen-low';
  try {
    replies.push('{"sentence":"오늘 하루 요약"}');
    const r2 = await model('일일 요약 입력', 'subscription', { system: '요약', schema: { type: 'object', properties: { sentence: { type: 'string' } } } });
    assert.equal(calls[2].model, 'gemini-4-hydrogen-low');
    assert.deepEqual(r2.output, { sentence: '오늘 하루 요약' });
  } finally {
    if (prevEnv === undefined) delete process.env.FLOW_SUMMARY_GEMINI_MODEL;
    else process.env.FLOW_SUMMARY_GEMINI_MODEL = prevEnv;
  }
});

test('flow summary: Codex as the aux AI, and a failing AI hands the same call to the next one in auto', async () => {
  const { createSummaryModel, FLOW_SUMMARY_CODEX_MODEL } = await import('@/modules/flow/summarizer.model.js');
  const json = '{"sentence":"요약 하나"}';
  const job = { system: '요약', schema: { type: 'object', properties: { sentence: { type: 'string' } } } };

  const codexCalls: string[] = [];
  const codexOnly = createSummaryModel({
    provider: () => 'codex',
    codexRun: async (input) => { codexCalls.push(input.model); return { text: json, usage: null }; },
  });
  const r1 = await codexOnly('입력', 'subscription', job);
  assert.deepEqual(codexCalls, [FLOW_SUMMARY_CODEX_MODEL]);
  assert.equal(r1.usage.route, 'codex');
  assert.deepEqual(r1.output, { sentence: '요약 하나' });

  // Gemini fails with a limit; health sets it aside, so the provider choice moves to Codex.
  const benched = new Set<string>();
  const notes: string[] = [];
  const failover = createSummaryModel({
    provider: () => (benched.has('gemini') ? 'codex' : 'gemini'),
    auxMode: () => 'auto',
    geminiRun: async () => { throw new Error('RESOURCE_EXHAUSTED: quota'); },
    codexRun: async () => ({ text: json, usage: null }),
    health: {
      failure: (p) => { notes.push(`fail:${p}`); benched.add(p); },
      success: (p) => { notes.push(`ok:${p}`); },
    },
  });
  const r2 = await failover('입력', 'subscription', job);
  assert.equal(r2.usage.route, 'codex');
  assert.deepEqual(notes, ['fail:gemini', 'ok:codex']);

  // A chosen AI (not auto) is not moved.
  const pinned = createSummaryModel({
    provider: () => (benched.has('gemini') ? 'codex' : 'gemini'),
    auxMode: () => 'gemini',
    geminiRun: async () => { throw new Error('quota'); },
    codexRun: async () => ({ text: json, usage: null }),
  });
  benched.clear();
  await assert.rejects(() => pinned('입력', 'subscription', job), /quota/);
});
