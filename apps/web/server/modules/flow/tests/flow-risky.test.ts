/**
 * flow-risky (naru-android 계획 docs/plans/2026-11-24-sec-ledger.md §4): 턴의 마지막 답 끝을 남기고, 되돌리기 어려운 결정
 * (합치기 · push · 배포 · 지우기 · 되돌리기)을 묻고 끝났는지 글 규칙으로 가른다. 요약기는 같은 물음에 칸 하나로 답한다(그림자).
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildSummaryInput, parseSummaryOutput, SUMMARY_SCHEMA } from '../summarizer.prompt.js';
import { ANSWER_MAX, answerTailOf, parseTurns, riskyAsk } from '../work-log.parse.js';

test('위험한 결정을 묻고 끝난 답만 risky — 물음이 아니거나 덤 제안이면 아니다', () => {
  // 실제로 넘어간 세션들의 끝 말(2026-11-24 허브 실측)
  assert.equal(riskyAsk('정리했어요.\n\nnaru-android의 gemini-provider 가지를 지금 main에 합칠지, 폰에서 먼저 확인할지 결정해 주세요.'), true);
  assert.equal(riskyAsk('끝났어요.\n\nGitHub push와 다른 컴퓨터 업데이트를 진행할까요?'), true);
  assert.equal(riskyAsk('oracle 폴더 잔여 4MB(안내 문서, 썸네일)를 폴더째 지울지 알려 주세요.'), true);
  assert.equal(riskyAsk('허브에 배포할까요?'), true);
  assert.equal(riskyAsk('남은 사본은 제가 지워 드릴까요?'), true);
  // 독립 검수가 찾은 놓침(띄어쓰기 · 다른 말)
  assert.equal(riskyAsk('이대로 배포 진행할까요?'), true);
  assert.equal(riskyAsk('정리한 파일 삭제 진행할까요?'), true);
  assert.equal(riskyAsk('GitHub에 올려도 될까요?'), true);
  assert.equal(riskyAsk('어제 판으로 롤백할까요?'), true);
  assert.equal(riskyAsk('남은 변경을 버릴까요?'), true);
  assert.equal(riskyAsk('설정 파일을 덮어쓸까요?'), true);
  assert.equal(riskyAsk('지금 합쳐 드릴까요?'), true);
  // 빈 줄로 나뉜 선택지 — 위험한 선택지가 앞쪽에 있어도 잡는다
  assert.equal(riskyAsk('어떻게 할까요?\n\n1. main에 합치고 허브 반영\n\n2. 폰에서 먼저 확인\n\n3. 그대로 두기'), true);
  assert.equal(riskyAsk('Shall I merge this into main?'), true);
  // 덤 제안 · 정보 부족 — 위험 낱말이 없다
  assert.equal(riskyAsk('이어서 허브에 반영할까요?'), false);
  assert.equal(riskyAsk('color_primaries 태그를 BT.709로 채워 드릴까요?'), false);
  assert.equal(riskyAsk('스크린샷을 보내 주시겠어요?'), false);
  // “지우고”만으로는 안 잡는다 — 2026-11-24 실측에서 “기기를 지우고 다시 연결해 보기 부탁”이 잡혔다
  assert.equal(riskyAsk('테스터에게 휴대폰에서 기기를 지우고 다시 연결해 보기를 부탁할까요?'), false);
  // 위험 낱말이 있어도 묻지 않고 끝났으면 아니다(이미 한 일의 보고)
  assert.equal(riskyAsk('main에 합치고 push까지 끝냈어요.'), false);
  // 앞 문단의 이야기는 안 본다 — 묻는 끝 두 문단만
  assert.equal(riskyAsk('어제 main에 합쳤던 것을 되돌렸습니다.\n\n그 일과 별개로,\n\n표를 다시 그릴까요?'), false);
});

test('답 끝은 저장된 답이 이미 그 끝을 담으면 비운다', () => {
  assert.equal(answerTailOf('짧은 답이에요. 합칠까요?', '짧은 답이에요. 합칠까요?'), '');
  const long = `${'가'.repeat(ANSWER_MAX + 200)} main에 합칠까요?`;
  const tail = answerTailOf(long.slice(0, ANSWER_MAX), long);
  assert.equal(tail.length, 600);
  assert.ok(tail.endsWith('main에 합칠까요?'));
  // 가장 긴 답과 마지막 답이 다른 턴 — 마지막 답 끝을 남긴다
  assert.equal(answerTailOf('긴 분석 글 …', '정리했어요. 배포할까요?'), '정리했어요. 배포할까요?');
  assert.equal(answerTailOf('무엇이든', '   '), '');
});

test('파서가 턴 끝에 risky · 답 끝을 낸다', () => {
  const base = { sessionId: 's-1', cwd: '/p', isSidechain: false };
  const rows = [
    { ...base, type: 'user', uuid: 'u1', timestamp: '2026-11-24T01:00:00.000Z', message: { role: 'user', content: '정리해 줘' } },
    { ...base, type: 'assistant', uuid: 'a1', timestamp: '2026-11-24T01:00:05.000Z', message: { role: 'assistant', content: [{ type: 'text', text: `${'분석 '.repeat(250)}` }] } },
    { ...base, type: 'assistant', uuid: 'a2', timestamp: '2026-11-24T01:00:09.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '다 됐어요.\n\nmain에 합칠까요?' }] } },
    { ...base, type: 'user', uuid: 'u2', timestamp: '2026-11-24T02:00:00.000Z', message: { role: 'user', content: '다음' } },
  ];
  let offset = 0;
  const lines = rows.map((row) => {
    const text = JSON.stringify(row);
    const line = { offset, text };
    offset += Buffer.byteLength(text) + 1;
    return line;
  });
  const done = parseTurns(lines, { sessionId: 's-1', projectPath: '/p', firstIndex: 0 });
  const first = done.find((t) => t.index === 0)!;
  assert.equal(first.outcome, 'done');
  assert.equal(first.asksUser, true);
  assert.equal(first.risky, true);
  assert.equal(first.answerTail, '다 됐어요.\n\nmain에 합칠까요?');
});

test('요약기: 답 끝을 넣고 risky 칸 하나를 받는다(그림자)', () => {
  assert.ok((SUMMARY_SCHEMA.required as readonly string[]).includes('risky'));
  const row = (i: number, extra: Record<string, unknown> = {}) => ({
    session_id: 's', turn_index: i, project_path: null, started_at: '2026-11-24T01:00:00Z', ended_at: '2026-11-24T01:01:00Z',
    ask: '정리해 줘', answer: '긴 답', preview: '긴 답', tool_count: 0, files: '[]', commits: '[]', outcome: 'done', waiting: null, asks_user: 1,
    kind: null, head: null, body: null, topic_changed: null, summarized_at: null, anchor: null, links: '[]', ...extra,
  });
  const input = buildSummaryInput({ title: null, topic: null, turns: [row(0, { answer_tail: '앞 턴 끝' }), row(1, { answer_tail: '…그래서 main에 합칠까요?' })] }, 'ko');
  assert.match(input, /\[턴 1\][\s\S]*답 끝: ……그래서 main에 합칠까요\?/);
  assert.doesNotMatch(input.split('[턴 1]')[0], /답 끝/);
  const base = { turns: [], title: '정리', topicChanged: false, status: '', next: '', waiting: '', deckHead: '', deckLine: '' };
  assert.equal(parseSummaryOutput({ ...base, risky: true }, [], 'ko')!.risky, true);
  assert.equal(parseSummaryOutput({ ...base }, [], 'ko')!.risky, false);
});
