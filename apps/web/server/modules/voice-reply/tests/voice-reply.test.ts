import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createVoiceReplyRouter, createVoiceReplyService, setVoiceReportLength, speechAssetName, speechStartListeners, startVoiceTurn, VOICE_TURN_INSTRUCTIONS, VOICE_TURN_INSTRUCTIONS_SHORT, voiceInstructions, voiceReportLength, wantsFull, type SpeechEvent, type SpeechStart } from '@/modules/voice-reply/index.js';
import { tasksHoldQueuedTurn } from '@/modules/scheduled-messages/services/queued-turn-wait.js';

async function harness(synthesize: (script: string) => Promise<Buffer>) {
  const assetsDir = await mkdtemp(path.join(os.tmpdir(), 'naru-voice-'));
  const events: SpeechEvent[] = [];
  const pushes: string[] = [];
  const scripts: string[] = [];
  const service = createVoiceReplyService({
    synthesize: async (script) => { scripts.push(script); return synthesize(script); },
    assetsDir,
    broadcast: (event) => events.push(event),
    notifyReady: ({ speechId }) => pushes.push(speechId),
    ackWaitMs: 30,
    retryDelayMs: 5,
  });
  return { service, events, pushes, scripts, assetsDir, done: () => rm(assetsDir, { recursive: true, force: true }) };
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('a script becomes an mp3 asset, speech_ready goes out, and a push follows only when no tab played it', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const first = h.service.speak({ sessionId: 's1', userId: 1, script: ' 안녕하세요 ' });
  await first.done;
  assert.equal(await readFile(path.join(h.assetsDir, speechAssetName(first.speechId)), 'utf8'), 'mp3');
  assert.deepEqual(h.events[0], { kind: 'speech_ready', sessionId: 's1', speechId: first.speechId, asset: speechAssetName(first.speechId), source: 'claude' });
  assert.equal(h.scripts[0], '안녕하세요');
  const second = h.service.speak({ sessionId: 's1', userId: 1, script: '두 번째' });
  await second.done;
  h.service.markPlayed(second.speechId);
  await wait(60);
  assert.deepEqual(h.pushes, [first.speechId]);
  await h.done();
});

test('a TTS failure is reported as speech_failed and sends no push', async () => {
  const h = await harness(async () => { throw new Error('engine down'); });
  const reply = h.service.speak({ sessionId: 's2', userId: 1, script: 'x' });
  await reply.done;
  await wait(60);
  assert.equal(h.events[0].kind, 'speech_failed');
  assert.deepEqual(h.pushes, []);
  await h.done();
});

test('a voice turn gets the speak tool; without a script the answer summary is spoken; other turns get nothing', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const off = startVoiceTurn({ enabled: false, sessionId: 's3', userId: 1, service: h.service });
  // voice-text-first: speak는 늘 있지만(키보드 턴에 부르면 "글로 다 써라"), 지침은 음성 턴에만 붙는다.
  assert.deepEqual(off.extra().toolNames, ['mcp__naru__speak']);
  assert.deepEqual(off.extra().instructions, []);
  const quiet = startVoiceTurn({ enabled: true, sessionId: 's3', userId: 1, service: h.service });
  assert.deepEqual(quiet.extra().toolNames, ['mcp__naru__speak']);
  assert.match(quiet.extra().instructions[0], /speak/);
  quiet.onMessage({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: '빌드가 끝났습니다. 테스트 열두 개가 모두 통과했습니다.' }] } });
  const fallback = quiet.onResult(false);
  assert.ok(fallback);
  await fallback!.done;
  assert.equal(h.events.at(-1)?.kind, 'speech_ready');
  assert.match(h.scripts.at(-1) ?? '', /빌드/);
  const spoke = startVoiceTurn({ enabled: true, sessionId: 's3', userId: 1, service: h.service });
  spoke.onMessage({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: '답' }, { type: 'tool_use', name: 'mcp__naru__speak', input: { script: '답' } }] } });
  assert.equal(spoke.onResult(false), null);
  await h.done();
});

const say = (...blocks: Record<string, unknown>[]) => ({ type: 'assistant', parent_tool_use_id: null, message: { content: blocks } });

test('speak is never deferred behind tool search', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const turn = startVoiceTurn({ enabled: true, sessionId: 's4', userId: 1, service: h.service });
  const [speak] = turn.extra().tools as Array<{ _meta?: Record<string, unknown> }>;
  assert.equal(speak._meta?.['anthropic/alwaysLoad'], true);
  await h.done();
});

test('the fallback speaks the final answer, not the notes written between tool calls', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const turn = startVoiceTurn({ enabled: true, sessionId: 's5', userId: 1, service: h.service });
  turn.onMessage(say({ type: 'text', text: '먼저 로그를 열어 보겠습니다.' }, { type: 'tool_use', name: 'Bash', input: {} }));
  turn.onMessage(say({ type: 'text', text: '두 번째 파일도 확인하겠습니다.' }, { type: 'tool_use', name: 'Read', input: {} }));
  turn.onMessage(say({ type: 'text', text: '정리하면 저장 버튼이 고장 난 까닭은 권한 설정이었습니다. 고쳤고 테스트 열두 개가 통과했습니다.' }));
  await turn.onResult(false)!.done;
  assert.match(h.scripts.at(-1) ?? '', /권한 설정/);
  assert.doesNotMatch(h.scripts.at(-1) ?? '', /로그를 열어|두 번째 파일/);
  await h.done();
});

test('a reply that ends on a tool call speaks the text before it', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const turn = startVoiceTurn({ enabled: true, sessionId: 's6', userId: 1, service: h.service });
  turn.onMessage(say({ type: 'text', text: '두 가지 방법이 있습니다. 어느 쪽으로 할지 골라 주세요.' }, { type: 'tool_use', name: 'AskUserQuestion', input: {} }));
  await turn.onResult(false)!.done;
  assert.match(h.scripts.at(-1) ?? '', /두 가지 방법/);
  await h.done();
});

test('one voice message is spoken once: background-work turns after it stay silent until the next voice message', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const turn = startVoiceTurn({ enabled: true, sessionId: 's7', userId: 1, service: h.service });
  turn.onMessage(say({ type: 'text', text: '에이전트 여섯 개에게 나눠 맡겼습니다. 끝나면 알려 드리겠습니다.' }));
  await turn.onResult(false)!.done;
  // <task-notification> turns the CLI runs in the same process
  for (const text of ['첫 번째 에이전트가 끝났습니다.', '두 번째 에이전트가 끝났습니다.']) {
    turn.onMessage(say({ type: 'text', text }));
    assert.equal(turn.onResult(false), null);
  }
  assert.equal(h.scripts.length, 1);
  // a voice message sent into the held process speaks again — only its own answer
  turn.rearm(true);
  turn.onMessage(say({ type: 'text', text: '모두 합쳐 배포까지 마쳤습니다.' }));
  await turn.onResult(false)!.done;
  assert.equal(h.scripts.length, 2);
  assert.match(h.scripts[1], /배포/);
  assert.doesNotMatch(h.scripts[1], /에이전트/);
  await h.done();
});

test('after speak, the rest of the process does not fall back to a summary', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const turn = startVoiceTurn({ enabled: true, sessionId: 's8', userId: 1, service: h.service });
  turn.onMessage(say({ type: 'text', text: '답' }, { type: 'tool_use', name: 'mcp__naru__speak', input: { script: '답' } }));
  turn.onMessage(say({ type: 'text', text: '음성으로도 정리해 드렸어요.' }));
  assert.equal(turn.onResult(false), null);
  turn.onMessage(say({ type: 'text', text: '에이전트가 끝났습니다.' }));
  assert.equal(turn.onResult(false), null);
  assert.equal(h.scripts.length, 0);
  await h.done();
});

// ── voice-reply-short: 낭독 원고 분량 ──────────────────────────────────

test('지금 방식 지침은 글자까지 그대로다(voice-text-first: 글 먼저 · 키보드 요청은 글로만)', () => {
  assert.equal(crypto.createHash('sha256').update(VOICE_TURN_INSTRUCTIONS).digest('hex'), '14662d9327da8b88721b4a8bf747a847117d667356dc01324481a87896cca8e1');
});

test('짧게 지침: 분량 세 줄만 “핵심 두세 문장”으로 바뀌고 나머지 줄은 같다', () => {
  const cur = VOICE_TURN_INSTRUCTIONS.split('\n');
  const short = VOICE_TURN_INSTRUCTIONS_SHORT.split('\n');
  assert.match(VOICE_TURN_INSTRUCTIONS_SHORT, /원고는 핵심 두세 문장입니다\(세 문장을 넘지 않습니다\)\. 무엇을 했고, 결과가 어떻고, 남은 게 있는지만/);
  assert.match(VOICE_TURN_INSTRUCTIONS_SHORT, /"자세히", "다 읽어 줘"라고 했으면 이번 원고만은 답변에 비례한 분량/);
  assert.doesNotMatch(VOICE_TURN_INSTRUCTIONS_SHORT, /글자 수 상한은 없습니다|분량은 답변에 비례합니다/);
  const removed = cur.filter((l) => !short.includes(l));
  const added = short.filter((l) => !cur.includes(l));
  assert.equal(removed.length, 3);
  assert.equal(added.length, 3);
  assert.equal(short.length, cur.length);
});

test('the English instructions say the same, line for line, and the short ones differ in the same three lines', () => {
  const ko = VOICE_TURN_INSTRUCTIONS.split('\n');
  const en = voiceInstructions('current', 'en').split('\n');
  const enShort = voiceInstructions('short', 'en').split('\n');
  assert.equal(en.length, ko.length, 'one English line per Korean line');
  assert.doesNotMatch(en.join('\n') + enShort.join('\n'), /[가-힣]/);
  assert.ok(en[0].startsWith('[voice mode] '), 'the marker the turn is recognised by');
  assert.match(en.join('\n'), /It is a retelling, not a summary/);
  const removed = en.filter((l) => !enShort.includes(l));
  const added = enShort.filter((l) => !en.includes(l));
  assert.equal(removed.length, 3);
  assert.equal(added.length, 3);
  assert.equal(enShort.length, en.length);
  // The lines that change are at the same place as in Korean.
  const changedAt = (full: string[], short: string[]) => full.map((l, i) => (l === short[i] ? -1 : i)).filter((i) => i >= 0);
  assert.deepEqual(changedAt(en, enShort), changedAt(ko, VOICE_TURN_INSTRUCTIONS_SHORT.split('\n')));
  // A language with no wording of its own hears the English one.
  assert.equal(voiceInstructions('short', 'fr'), voiceInstructions('short', 'en'));
});

test('음성 턴의 분량: 설정을 따르고, “자세히 · 다 읽어 줘 · 다시 말해 줘”(폰의 “이 답 들어보기”도)면 지금 방식', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const mk = (prompt: string | null, length?: () => 'current' | 'short', language: string = 'ko') =>
    startVoiceTurn({ enabled: true, sessionId: 's9', userId: 1, service: h.service, prompt, length, language });
  assert.equal(mk('운전 화면 글씨 키워 줘').length, 'current', '기본은 지금 방식');
  assert.equal(mk('운전 화면 글씨 키워 줘').extra().instructions[0], VOICE_TURN_INSTRUCTIONS);
  const short = mk('운전 화면 글씨 키워 줘', () => 'short');
  assert.equal(short.length, 'short');
  assert.equal(short.extra().instructions[0], VOICE_TURN_INSTRUCTIONS_SHORT);
  // English voice instructions and full-ask triggers
  const enCur = mk('Summarize this file', undefined, 'en');
  assert.match(enCur.extra().instructions[0], /^\[voice mode\]/);
  const enShort = mk('Summarize this file', () => 'short', 'en');
  assert.match(enShort.extra().instructions[0], /two or three key sentences/);
  assert.equal(mk('Please explain in detail', () => 'short', 'en').length, 'current');
  assert.equal(wantsFull('read it all'), true);
  assert.equal(wantsFull('say that again'), true);
  assert.equal(wantsFull('run all tests'), false);
  assert.equal(mk('방금 거 자세히 다 읽어 줘', () => 'short').length, 'current');
  // naru-android ListenKorean.PROMPT
  assert.equal(mk('🔊 바로 앞 답을 귀로 들을 수 있게 한국어로 다시 말해 줘. 앞 답이 영어여도 한국어로 옮겨서.', () => 'short').length, 'current');
  assert.equal(wantsFull('다 읽어 줘'), true);
  assert.equal(wantsFull('끝까지 읽어 줘'), true);
  assert.equal(wantsFull('테스트 다 돌려 줘'), false);
  assert.equal(wantsFull('버튼 다시 만들어 줘'), false);
  // 전역 설정(index.ts가 비서 설정에 잇는다) — 못 읽으면 지금 방식
  setVoiceReportLength(() => 'short');
  assert.equal(voiceReportLength(), 'short');
  assert.equal(mk('글씨 키워 줘').length, 'short');
  setVoiceReportLength(() => { throw new Error('DB 없음'); });
  assert.equal(voiceReportLength(), 'current');
  setVoiceReportLength(null);
  assert.equal(voiceReportLength(), 'current');
  await h.done();
});

test('원고를 듣는 쪽에 원고 · 번호 · 출처가 간다 · 비서가 보고로 낸 소리는 reported를 싣고 푸시를 안 보낸다', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const heard: Array<{ sessionId: string } & SpeechStart> = [];
  const fn = (sessionId: string, sp: SpeechStart) => { heard.push({ sessionId, ...sp }); };
  speechStartListeners.add(fn);
  try {
    const turn = startVoiceTurn({ enabled: true, sessionId: 's10', userId: 1, service: h.service });
    const [speak] = turn.extra().tools as unknown as Array<{ handler: (args: { script: string }) => Promise<{ content: Array<{ text: string }> }> }>;
    const out = JSON.parse((await speak.handler({ script: '  글씨를 키웠어요. 유닛이 다 통과했어요.  ' })).content[0].text) as { speechId: string };
    // voice-final: 원고는 맡아만 둔다 — 턴이 끝나야 만든다
    assert.deepEqual(heard, []);
    turn.onResult(false);
    assert.deepEqual(heard, [{ sessionId: 's10', speechId: out.speechId, script: '글씨를 키웠어요. 유닛이 다 통과했어요.', source: 'claude' }]);
    // 비서가 그 원고를 보고로 냈다(합성이 끝나기 전에) — 소리가 준비되면 reported, 아무도 안 틀어도 푸시 없음
    h.service.markReported(out.speechId);
    await wait(60);
    const ready = h.events.find((e) => e.kind === 'speech_ready' && e.speechId === out.speechId);
    assert.equal(ready?.kind === 'speech_ready' && ready.reported, true);
    assert.deepEqual(h.pushes, []);
    assert.equal(h.service.wasPlayed(out.speechId), false);
    h.service.markPlayed(out.speechId);
    assert.equal(h.service.wasPlayed(out.speechId), true);
  } finally {
    speechStartListeners.delete(fn);
  }
  await h.done();
});

// ── voice-final: 소리는 작업이 완전히 끝났을 때 한 번만 ──

type SpeakTool = { handler: (args: { script: string }) => Promise<{ content: Array<{ text: string }> }> };
const speakOf = (turn: ReturnType<typeof startVoiceTurn>) => (turn.extra().tools as unknown as SpeakTool[])[0];
const callSpeak = async (turn: ReturnType<typeof startVoiceTurn>, script: string) =>
  JSON.parse((await speakOf(turn).handler({ script })).content[0].text) as { queued: boolean; speechId: string; waitingForBackgroundWork?: boolean; next: string };

test('voice-final: speak는 맡아만 두고 턴이 끝나야 만든다 · 두 번 부르면 마지막 원고 하나 · 번호는 그대로', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const turn = startVoiceTurn({ enabled: true, sessionId: 'f1', userId: 1, service: h.service });
  const a = await callSpeak(turn, '첫 원고');
  const b = await callSpeak(turn, '고친 원고');
  assert.equal(a.speechId, b.speechId);
  assert.equal(h.scripts.length, 0);
  const made = turn.onResult(false);
  assert.equal(made?.speechId, a.speechId);
  await made!.done;
  assert.deepEqual(h.scripts, ['고친 원고']);
  assert.equal(h.events.filter((e) => e.kind === 'speech_ready').length, 1);
  await h.done();
});

test('voice-final: 실패한 턴은 원고를 넘겼어도 만들지 않는다', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const turn = startVoiceTurn({ enabled: true, sessionId: 'f2', userId: 1, service: h.service });
  await callSpeak(turn, '원고');
  assert.equal(turn.onResult(true), null);
  assert.equal(turn.onEnd(false), null);
  await wait(20);
  assert.equal(h.scripts.length, 0);
  await h.done();
});

test('voice-final: 뒤에서 도는 일이 남으면 기다렸다가 마지막 턴에 한 번 — 그 턴에서 다시 부른 원고로, 같은 번호로', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  let busy = true;
  const turn = startVoiceTurn({ enabled: true, sessionId: 'f3', userId: 1, service: h.service, outstanding: () => busy });
  turn.onMessage(say({ type: 'text', text: '에이전트 둘에게 맡겼어요.' }));
  const first = await callSpeak(turn, '에이전트 둘에게 맡겼어요. 끝나면 알려 드릴게요.');
  assert.equal(first.waitingForBackgroundWork, true);
  assert.match(first.next, /call speak again/);
  assert.equal(turn.onResult(false), null);
  assert.equal(turn.waiting, true);
  // 첫 에이전트가 알리러 온 턴 — 아직 하나 남음
  turn.onMessage(say({ type: 'text', text: '첫째가 끝났어요.' }));
  assert.equal(turn.onResult(false), null);
  assert.equal(h.scripts.length, 0);
  // 마지막 에이전트 — 다 끝남, 그 턴에서 최종 원고
  busy = false;
  turn.onMessage(say({ type: 'text', text: '둘 다 끝났어요. 배포까지 마쳤어요.' }));
  const last = await callSpeak(turn, '둘 다 끝났고 배포까지 마쳤어요.');
  assert.equal(last.speechId, first.speechId);
  const made = turn.onResult(false);
  assert.equal(made?.speechId, first.speechId);
  await made!.done;
  assert.deepEqual(h.scripts, ['둘 다 끝났고 배포까지 마쳤어요.']);
  // 그 뒤 턴은 조용하다
  turn.onMessage(say({ type: 'text', text: '더 할 일 없음' }));
  assert.equal(turn.onResult(false), null);
  assert.equal(h.scripts.length, 1);
  await h.done();
});

test('voice-final: 마지막 턴에서 원고를 다시 안 불렀으면 그 턴의 답 요약으로(같은 번호), 답도 없으면 맡아 둔 원고로', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  let busy = true;
  const turn = startVoiceTurn({ enabled: true, sessionId: 'f4', userId: 1, service: h.service, outstanding: () => busy });
  const first = await callSpeak(turn, '맡겼어요.');
  turn.onResult(false);
  busy = false;
  turn.onMessage(say({ type: 'text', text: '테스트 서른 개가 모두 통과했습니다.' }));
  const made = turn.onResult(false);
  assert.equal(made?.speechId, first.speechId);
  await made!.done;
  assert.match(h.scripts[0], /테스트/);
  assert.equal(h.events.find((e) => e.kind === 'speech_ready')?.kind === 'speech_ready' && (h.events[0] as { source: string }).source, 'summary');

  let busy2 = true;
  const quiet = startVoiceTurn({ enabled: true, sessionId: 'f5', userId: 1, service: h.service, outstanding: () => busy2 });
  await callSpeak(quiet, '맡겨 둔 원고');
  quiet.onResult(false);
  busy2 = false;
  const made2 = quiet.onResult(false);
  await made2!.done;
  assert.equal(h.scripts.at(-1), '맡겨 둔 원고');
  await h.done();
});

test('voice-final: 기다리는 사이 새 말이 오면 버린다 · 멈추면 버린다 · 프로세스가 그냥 닫히면 지금 만든다', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const a = startVoiceTurn({ enabled: true, sessionId: 'f6', userId: 1, service: h.service, outstanding: () => true });
  await callSpeak(a, '버려질 원고');
  a.onResult(false);
  a.rearm(false);
  assert.equal(a.onResult(false), null);
  assert.equal(a.onEnd(false), null);

  const b = startVoiceTurn({ enabled: true, sessionId: 'f7', userId: 1, service: h.service, outstanding: () => true });
  await callSpeak(b, '멈춰서 버려질 원고');
  b.onResult(false);
  assert.equal(b.onEnd(true), null);

  const c = startVoiceTurn({ enabled: true, sessionId: 'f8', userId: 1, service: h.service, outstanding: () => true });
  await callSpeak(c, '닫힐 때 만들 원고');
  c.onResult(false);
  const made = c.onEnd(false);
  await made!.done;
  await wait(10);
  assert.deepEqual(h.scripts, ['닫힐 때 만들 원고']);
  await h.done();
});

test('voice-final: 만들기가 실패하면 같은 번호로 다시 만든다 · 끝내 못 만들면 실패 한 번 · whenDone이 결과를 준다', async () => {
  let n = 0;
  const h = await harness(async () => { n += 1; if (n < 3) throw new Error('busy'); return Buffer.from('mp3'); });
  const ok = h.service.speak({ sessionId: 'f9', userId: 1, script: '원고' });
  assert.equal(await h.service.whenDone(ok.speechId), 'ready');
  assert.equal(n, 3);
  assert.deepEqual(h.events.map((e) => e.kind), ['speech_ready']);
  assert.equal(h.service.whenDone('없는 번호'), null);

  const bad = await harness(async () => { throw new Error('down'); });
  const r = bad.service.speak({ sessionId: 'f10', userId: 1, script: '원고' });
  assert.equal(await r.done, 'failed');
  assert.equal(bad.scripts.length, 3);
  assert.deepEqual(bad.events.map((e) => e.kind), ['speech_failed']);
  await h.done();
  await bad.done();
});

// ── voice-text-first: 음성으로 물은 턴에만 소리 · 글이 먼저 ──

test('voice-text-first: 음성 턴에서 글 답 없이 원고만 오면 맡아 두고 "화면 답을 지금 다 써라"를 돌려준다', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const turn = startVoiceTurn({ enabled: true, sessionId: 't1', userId: 1, service: h.service });
  turn.onMessage(say({ type: 'text', text: '찾아볼게요.' }, { type: 'tool_use', name: 'WebSearch', input: {} }));
  turn.onMessage(say({ type: 'tool_use', name: 'mcp__naru__speak', input: { script: '되돌릴 수 있어요. 이 맥에서 암호를 바꾸면 복구 요청은 자동으로 취소돼요. 순서는 이렇습니다.' } }));
  const r = await callSpeak(turn, '되돌릴 수 있어요. 이 맥에서 암호를 바꾸면 복구 요청은 자동으로 취소돼요. 순서는 이렇습니다.') as Record<string, unknown>;
  assert.equal(r.queued, true);
  assert.equal(r.screenAnswerMissing, true);
  assert.match(String(r.next), /not on screen yet/);
  // Claude가 글 답을 쓰고 턴을 끝내면 맡아 둔 원고로 한 번 만든다.
  turn.onMessage(say({ type: 'text', text: '되돌릴 수 있어요. 이 맥에서 Apple 계정 암호를 바꾸면 복구 요청은 자동으로 취소돼요.' }));
  await turn.onResult(false)!.done;
  assert.equal(h.scripts.length, 1);
  assert.match(h.scripts[0], /순서는 이렇습니다/);
  await h.done();
});

test('voice-text-first: 글 답을 쓴 뒤 부르면 전처럼 "한 줄만" — send_file은 글을 끊지 않는다', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const turn = startVoiceTurn({ enabled: true, sessionId: 't2', userId: 1, service: h.service });
  const reply = '결론부터 말씀드리면 대부분 가져와도 됩니다. 화면 작업 하나와 인계 문서 하나가 새로 들어왔고, 가격 표시만 빼면 충돌이 없습니다.';
  turn.onMessage(say({ type: 'text', text: reply }, { type: 'tool_use', name: 'mcp__naru__send_file', input: {} }));
  turn.onMessage(say({ type: 'tool_use', name: 'mcp__naru__speak', input: { script: '대부분 가져와도 돼요.' } }));
  const r = await callSpeak(turn, '대부분 가져와도 돼요. 화면 작업 하나와 인계 문서 하나가 새로 들어왔어요.') as Record<string, unknown>;
  assert.equal(r.screenAnswerMissing, undefined);
  assert.match(String(r.next), /one short line/);
  await h.done();
});

test('voice-text-first: 키보드로 보낸 턴에 speak를 부르면 소리는 안 만들고, 글 답이 없으면 "글로 다 써라"', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  // 새 프로세스가 키보드 말로 열렸다 — 앞 대화를 따라 원고만 넘긴 경우(11-29 03:14)
  const typed = startVoiceTurn({ enabled: false, sessionId: 't3', userId: 1, service: h.service });
  typed.onMessage(say({ type: 'text', text: '디자이너 브랜치와 비교해 보겠습니다.' }, { type: 'tool_use', name: 'Bash', input: {} }));
  typed.onMessage(say({ type: 'tool_use', name: 'mcp__naru__speak', input: { script: 'x' } }));
  const r = await callSpeak(typed, '화면에서 다른 점은 두 가지예요. 첫째 홈 카드 가격, 둘째 영상 재생 방식이에요.') as Record<string, unknown>;
  assert.equal(r.queued, false);
  assert.match(String(r.next), /typed/);
  assert.match(String(r.next), /write the full answer as text now/);
  assert.equal(typed.onResult(false), null);
  // 글 답을 쓴 뒤 불렀으면 그 글로 끝낸다
  typed.onMessage(say({ type: 'text', text: '화면에서 다른 점은 두 가지입니다. 1. 홈 아카이브 카드 가격 2. 영상 재생 방식. 둘 다 어제 정하신 대로입니다.' }));
  typed.onMessage(say({ type: 'tool_use', name: 'mcp__naru__speak', input: { script: 'x' } }));
  const r2 = await callSpeak(typed, '다른 점은 두 가지예요.') as Record<string, unknown>;
  assert.equal(r2.queued, false);
  assert.match(String(r2.next), /stands/);
  assert.equal(typed.onResult(false), null);
  await wait(20);
  assert.equal(h.scripts.length, 0);
  await h.done();
});

test('voice-text-first: 같은 프로세스에 키보드 말이 오면(rearm false) 그 턴엔 소리가 없다 · 다음 음성 말엔 다시 있다', async () => {
  const h = await harness(async () => Buffer.from('mp3'));
  const turn = startVoiceTurn({ enabled: true, sessionId: 't4', userId: 1, service: h.service });
  turn.onMessage(say({ type: 'text', text: '빌드가 끝났습니다. 테스트 열두 개가 모두 통과했습니다.' }));
  await callSpeak(turn, '빌드가 끝났고 테스트 열두 개가 모두 통과했어요.');
  await turn.onResult(false)!.done;
  assert.equal(h.scripts.length, 1);
  turn.rearm(false);
  turn.onMessage(say({ type: 'text', text: '배포는 아직 안 했습니다. 지금 할까요? 미리보기부터 올리는 편이 안전합니다.' }));
  const r = await callSpeak(turn, '배포는 아직이에요.') as Record<string, unknown>;
  assert.equal(r.queued, false);
  assert.equal(turn.onResult(false), null);
  turn.rearm(true);
  turn.onMessage(say({ type: 'text', text: '미리보기에 올렸고 점검 일곱 개가 통과했습니다.' }));
  await callSpeak(turn, '미리보기에 올렸고 점검 일곱 개가 통과했어요.');
  await turn.onResult(false)!.done;
  assert.equal(h.scripts.length, 2);
  await h.done();
});

test('voice-status: waiting → pending → ready, dropped replies broadcast cancelled and report status cleanly', async () => {
  let resolveSynth: ((buf: Buffer) => void) | null = null;
  const h = await harness(() => new Promise<Buffer>((resolve) => { resolveSynth = resolve; }));
  let busy = true;
  const turn = startVoiceTurn({ enabled: true, sessionId: 'st1', userId: 1, service: h.service, outstanding: () => busy });
  const queued = await callSpeak(turn, '에이전트 끝나면 들려드릴게요.');
  assert.equal(await h.service.statusOf(queued.speechId), 'waiting');
  turn.onResult(false);
  assert.equal(await h.service.statusOf(queued.speechId), 'waiting');

  busy = false;
  const made = turn.onResult(false);
  assert.ok(made);
  assert.equal(await h.service.statusOf(queued.speechId), 'pending');
  resolveSynth!(Buffer.from('mp3'));
  await made!.done;
  assert.equal(await h.service.statusOf(queued.speechId), 'ready');
  assert.equal(await h.service.statusOf('nonexistent-id'), 'missing');
  assert.equal(await h.service.statusOf('../bad'), 'missing');

  // Dropped by new message (rearm) broadcasts cancelled and removes spinning state.
  const dropByNew = startVoiceTurn({ enabled: true, sessionId: 'st2', userId: 1, service: h.service, outstanding: () => true });
  const r1 = await callSpeak(dropByNew, '버릴 원고');
  dropByNew.onResult(false);
  dropByNew.rearm(false);
  assert.equal(await h.service.statusOf(r1.speechId), 'cancelled');
  assert.deepEqual(h.events.at(-1), {
    kind: 'speech_failed',
    sessionId: 'st2',
    speechId: r1.speechId,
    error: 'replaced by a new message',
    reason: 'cancelled',
  });

  // Dropped on error / abort before result also broadcasts cancelled.
  const dropByError = startVoiceTurn({ enabled: true, sessionId: 'st3', userId: 1, service: h.service });
  const r2 = await callSpeak(dropByError, '실패 턴 원고');
  dropByError.onResult(true);
  assert.equal(await h.service.statusOf(r2.speechId), 'cancelled');
  assert.equal(h.events.at(-1)?.kind, 'speech_failed');

  const dropBeforeResult = startVoiceTurn({ enabled: true, sessionId: 'st4', userId: 1, service: h.service });
  const r3 = await callSpeak(dropBeforeResult, '중간 끊김 원고');
  dropBeforeResult.onEnd(true);
  assert.equal(await h.service.statusOf(r3.speechId), 'cancelled');

  // Router exposes GET /:speechId/status.
  const router = createVoiceReplyRouter(h.service);
  const layer = router.stack.find((item) => item.route?.path === '/:speechId/status');
  assert.ok(layer);
  let statusCode = 200;
  let body: unknown = null;
  await layer!.route!.stack[0].handle(
    { params: { speechId: queued.speechId } } as never,
    { status(code: number) { statusCode = code; return this; }, json(data: unknown) { body = data; } } as never,
    () => {},
  );
  assert.equal(statusCode, 200);
  assert.deepEqual(body, { status: 'ready' });
  await h.done();
});

test('tasksHoldQueuedTurn: only agents and workflows delay voice/queued turns; artifact monitors and commands do not', () => {
  assert.equal(tasksHoldQueuedTurn([{ taskType: 'local_agent' }]), true);
  assert.equal(tasksHoldQueuedTurn([{ taskType: 'remote_agent' }]), true);
  assert.equal(tasksHoldQueuedTurn([{ taskType: 'local_workflow' }]), true);
  assert.equal(tasksHoldQueuedTurn([{ taskType: 'custom', workflowName: 'review' }]), true);
  assert.equal(tasksHoldQueuedTurn([{ taskType: 'local_bash' }]), false);
  assert.equal(tasksHoldQueuedTurn([{ taskType: 'monitor' }]), false);
  assert.equal(tasksHoldQueuedTurn([{ taskType: 'local_monitor' }]), false);
  assert.equal(tasksHoldQueuedTurn([{ taskType: 'artifact_comment_monitor' }]), false);
  assert.equal(tasksHoldQueuedTurn([{ taskType: 'task' }]), false);
  assert.equal(tasksHoldQueuedTurn([]), false);
});

test('an English answer with a link or a command is spoken in English, with no Korean word put in', async () => {
  const { createSpeechSummaryForTts } = await import('@/modules/voice-reply/voiceSpeechSummary.js');
  const english = createSpeechSummaryForTts('The build is fixed. See https://example.com/run/42 for the log.\nI ran `npm run test` and all 12 tests pass.\nThe change is in `apps/web/server/modules/flow/summarizer.prompt.ts`.', { maxInputChars: 600 });
  assert.doesNotMatch(english, /[가-힣]/, english);
  assert.match(english, /the link/);
  assert.match(english, /the check command/);
  const korean = createSpeechSummaryForTts('빌드를 고쳤어요. 기록은 https://example.com/run/42 에 있어요.\n`npm run test`를 돌렸고 12개 모두 통과했어요.', { maxInputChars: 600 });
  assert.match(korean, /링크/);
  assert.match(korean, /검증 명령/);
});
