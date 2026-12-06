import assert from 'node:assert/strict';
import test from 'node:test';

import { createAgyTurnParser, readAgyUserRequest } from '@/modules/flow/work-log.parse.agy.js';
import type { ParsedTurn } from '@/modules/flow/work-log.parse.js';

const PROJECT = '/Users/me/app';

/** Feeds rows the way the work log reads a file: one line at a time, with byte offsets. */
function parse(rows: Array<Record<string, unknown>>, firstIndex = 0): ParsedTurn[] {
  const parser = createAgyTurnParser({ projectPath: PROJECT, firstIndex });
  const turns: ParsedTurn[] = [];
  let offset = 0;
  for (const row of rows) {
    const text = JSON.stringify(row);
    turns.push(...parser.push({ offset, text }));
    offset += Buffer.byteLength(text, 'utf8') + 1;
  }
  const open = parser.end();
  if (open) {
    turns.push(open);
  }
  return turns;
}

const userInput = (step: number, text: string, at: string) => ({
  step_index: step,
  type: 'USER_INPUT',
  source: 'USER_EXPLICIT',
  status: 'DONE',
  created_at: at,
  content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: …\n</ADDITIONAL_METADATA>`,
});

test('an agy transcript becomes the same turns a Claude one does', () => {
  // specs/gemini-agy.md C-1: the flow view, the deck, the brief and the voice
  // assistant all read these rows, and only Claude ever produced them.
  const turns = parse([
    userInput(0, '사이드바에 아이콘을 넣어 줘', '2026-11-22T01:00:00Z'),
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      created_at: '2026-11-22T01:00:05Z',
      thinking: '어디를 고칠지 본다',
      tool_calls: [
        { name: 'edit_file', args: { Path: '"/Users/me/app/src/Sidebar.tsx"' } },
        { name: 'run_command', args: { CommandLine: '"git commit -m icons"' } },
      ],
    },
    { step_index: 2, type: 'GENERIC', source: 'MODEL', status: 'DONE', created_at: '2026-11-22T01:00:06Z', content: '1 file changed' },
    {
      step_index: 3,
      type: 'GENERIC',
      source: 'MODEL',
      status: 'DONE',
      created_at: '2026-11-22T01:00:07Z',
      content: 'Command output:\n[main 1a2b3c4] icons\n 1 file changed',
    },
    {
      step_index: 4,
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      created_at: '2026-11-22T01:00:09Z',
      content: '사이드바에 공급자 아이콘을 넣었습니다. 더 바꿀까요?',
    },
    userInput(5, '아니 괜찮아', '2026-11-22T01:05:00Z'),
    { step_index: 6, type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: '2026-11-22T01:05:02Z', tool_calls: [{ name: 'read_file', args: { Path: '"a.ts"' } }] },
  ]);

  assert.equal(turns.length, 2);
  const [first, second] = turns;
  assert.equal(first.index, 0);
  assert.equal(first.byteStart, 0);
  assert.equal(first.ask, '사이드바에 아이콘을 넣어 줘');
  assert.equal(first.startedAt, '2026-11-22T01:00:00Z');
  assert.equal(first.endedAt, '2026-11-22T01:00:09Z');
  assert.equal(first.outcome, 'done');
  assert.equal(first.toolCount, 2);
  assert.deepEqual(first.files, ['src/Sidebar.tsx']);
  assert.deepEqual(first.commits, [{ hash: '1a2b3c4', subject: 'icons' }]);
  assert.ok(first.preview.startsWith('사이드바에 공급자 아이콘을 넣었습니다'));
  assert.equal(first.asksUser, true, 'the reply ends by asking');
  assert.equal(first.anchor, 'agy_step_0');

  // The last turn is still going: agy has called a tool and not replied yet.
  assert.equal(second.index, 5);
  assert.equal(second.outcome, 'running');
  assert.equal(second.asksUser, false);
});

test('a question agy asks with its own tool is "my turn", and the quota wall reads as a limit', () => {
  const asking = parse([
    userInput(0, '어느 쪽으로 할까', '2026-11-22T02:00:00Z'),
    { step_index: 1, type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: '2026-11-22T02:00:01Z', tool_calls: [{ name: 'ask_question', args: {} }] },
  ]);
  assert.equal(asking[0].waiting, 'question');
  assert.equal(asking[0].outcome, 'running');

  const limited = parse([
    userInput(0, '길게 걸리는 일', '2026-11-22T03:00:00Z'),
    { step_index: 1, type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: '2026-11-22T03:00:01Z', tool_calls: [{ name: 'run_command', args: {} }] },
    { step_index: 2, type: 'GENERIC', source: 'MODEL', status: 'ERROR', created_at: '2026-11-22T03:00:02Z', content: 'RESOURCE_EXHAUSTED: weekly quota exhausted' },
  ]);
  assert.equal(limited[0].outcome, 'limit');
});

test("agy own prompts never start a turn, and the user's words come out of the wrapper", () => {
  assert.equal(readAgyUserRequest('<USER_REQUEST>\n화면을 찍어 줘\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>'), '화면을 찍어 줘');
  const turns = parse([
    { step_index: 0, type: 'USER_INPUT', source: 'MODEL_GENERATED', created_at: '2026-11-22T04:00:00Z', content: '<USER_REQUEST>요약해</USER_REQUEST>' },
    userInput(1, '진짜 내 말', '2026-11-22T04:00:01Z'),
    { step_index: 2, type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: '2026-11-22T04:00:02Z', content: '했습니다.' },
  ]);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].ask, '진짜 내 말');
});
