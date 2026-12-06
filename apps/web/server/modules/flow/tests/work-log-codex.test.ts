import assert from 'node:assert/strict';
import test from 'node:test';

import { createCodexTurnParser, readCodexUserRequest } from '@/modules/flow/work-log.parse.codex.js';
import type { ParsedTurn } from '@/modules/flow/work-log.parse.js';

const PROJECT = '/Users/me/app';

function parse(rows: Array<Record<string, unknown>>, firstIndex = 0): ParsedTurn[] {
  const parser = createCodexTurnParser({ projectPath: PROJECT, firstIndex });
  const turns: ParsedTurn[] = [];
  let offset = 0;
  for (const row of rows) {
    const text = JSON.stringify(row);
    turns.push(...parser.push({ offset, text }));
    offset += Buffer.byteLength(text, 'utf8') + 1;
  }
  const open = parser.end();
  if (open) turns.push(open);
  return turns;
}

const ev = (at: string, payload: Record<string, unknown>) => ({ timestamp: at, type: 'event_msg', payload });
const item = (at: string, body: Record<string, unknown>) => ev(at, { type: 'item_completed', item: body });

test('a Codex rollout becomes the same turns a Claude one does (rows as Codex 0.159 writes them)', () => {
  const turns = parse([
    { timestamp: '2026-11-30T10:00:00Z', type: 'session_meta', payload: { cwd: PROJECT } },
    ev('2026-11-30T10:00:00Z', { type: 'task_started', turn_id: 'turn-1' }),
    { timestamp: '2026-11-30T10:00:00Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<recommended_plugins>…</recommended_plugins>' }] } },
    item('2026-11-30T10:00:01Z', { type: 'UserMessage', content: [{ type: 'text', text: 'README 고치고 커밋해 줘 <files_input>[{"path":"/x"}]</files_input>' }] }),
    item('2026-11-30T10:00:02Z', { type: 'Reasoning', summary_text: [] }),
    item('2026-11-30T10:00:03Z', { type: 'AgentMessage', content: [{ type: 'Text', text: '먼저 상태를 확인하겠습니다.' }], phase: 'commentary' }),
    ev('2026-11-30T10:00:04Z', { type: 'patch_apply_end', call_id: 'c1', changes: { '/Users/me/app/README.md': { type: 'update', unified_diff: '@@' } } }),
    item('2026-11-30T10:00:05Z', { type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'git add -A && git commit -m "Fix README"'], aggregated_output: '[main 1a2b3c4] Fix README\n 1 file changed', exit_code: 0 }),
    item('2026-11-30T10:00:06Z', { type: 'AgentMessage', content: [{ type: 'Text', text: 'README를 고치고 커밋했습니다. https://example.vercel.app 에서 볼 수 있어요.' }], phase: 'final_answer' }),
    ev('2026-11-30T10:00:07Z', { type: 'task_complete', turn_id: 'turn-1', last_agent_message: 'README를 고치고 커밋했습니다.' }),
    ev('2026-11-30T10:01:00Z', { type: 'task_started', turn_id: 'turn-2' }),
    item('2026-11-30T10:01:01Z', { type: 'UserMessage', content: [{ type: 'text', text: '이어서' }] }),
    item('2026-11-30T10:01:02Z', { type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'sleep 40'], aggregated_output: '', exit_code: 0 }),
  ]);
  assert.equal(turns.length, 2);
  const [first, second] = turns;
  assert.equal(first.ask, 'README 고치고 커밋해 줘');
  assert.equal(first.answer, 'README를 고치고 커밋했습니다. https://example.vercel.app 에서 볼 수 있어요.');
  assert.equal(first.outcome, 'done');
  assert.equal(first.toolCount, 1);
  assert.deepEqual(first.files, ['README.md']);
  assert.deepEqual(first.commits, [{ hash: '1a2b3c4', subject: 'Fix README' }]);
  assert.equal(first.anchor, 'turn-1', 'the anchor is the turn id the Codex chat rows carry');
  assert.equal(first.startedAt, '2026-11-30T10:00:00Z');
  assert.equal(first.endedAt, '2026-11-30T10:00:07Z');
  assert.equal(second.ask, '이어서');
  assert.equal(second.outcome, 'running', 'a turn with no task_complete is still going');
  assert.equal(second.index, 1);
});

test('a turn a new one replaced without finishing was cut off', () => {
  const turns = parse([
    ev('a', { type: 'task_started', turn_id: 't1' }),
    item('a', { type: 'UserMessage', content: [{ type: 'text', text: 'sleep 40' }] }),
    ev('b', { type: 'task_started', turn_id: 't2' }),
    item('b', { type: 'UserMessage', content: [{ type: 'text', text: '이어서' }] }),
    ev('b', { type: 'task_complete', turn_id: 't2', last_agent_message: 'FINISHED' }),
  ]);
  assert.deepEqual(turns.map((t) => [t.outcome, t.answer]), [['stopped', ''], ['done', 'FINISHED']]);
});

test('the usage limit, an error, a stop and FileChange items are read', () => {
  const turns = parse([
    ev('a', { type: 'task_started', turn_id: 't1' }),
    item('a', { type: 'UserMessage', content: [{ type: 'text', text: 'one' }] }),
    ev('a', { type: 'error', message: "You've hit your usage limit for GPT-6 Luna. Try again at 3:45 PM." }),
    ev('b', { type: 'task_started', turn_id: 't2' }),
    item('b', { type: 'UserMessage', content: [{ type: 'text', text: 'two' }] }),
    ev('b', { type: 'error', message: 'stream disconnected' }),
    ev('c', { type: 'task_started', turn_id: 't3' }),
    item('c', { type: 'FileChange', changes: [{ path: '/Users/me/app/src/a.ts', kind: 'add' }] }),
    ev('c', { type: 'turn_aborted', reason: 'interrupted' }),
  ]);
  assert.deepEqual(turns.map((t) => t.outcome), ['limit', 'error', 'stopped']);
  assert.deepEqual(turns[2].files, ['src/a.ts']);
});

test('the prompt is read without the tags naru adds', () => {
  assert.equal(readCodexUserRequest('<naru_context>notes</naru_context>\n고쳐 줘 <images_input>[1]</images_input>'), '고쳐 줘');
});
