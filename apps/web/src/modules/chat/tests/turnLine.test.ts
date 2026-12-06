import assert from 'node:assert/strict';

import { afterAll, beforeAll, test } from 'vitest';

import { i18n } from '@/modules/i18n';
import type { ChatMessage } from '@/shared/types';
import { groupConsecutiveTools } from '@/modules/chat/utils/toolGrouping';
import {
  countParts,
  countTurnTools,
  durationParts,
  formatClock,
  layoutTurns,
  shellCommandDetail,
  toolKind,
  type TurnInfo,
} from '@/modules/chat/utils/turnLine';
import { turnLineText } from '@/modules/chat/utils/turnLineText';

/**
 * naru M11 §5.1/§4 (docs/specs/everyday-flow.md): a turn's tool calls fold
 * behind one plain-Korean line whose numbers are counted from the transcript.
 */

const T0 = Date.parse('2026-11-04T09:00:00.000Z');
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
let seq = 0;

const tool = (toolName: string, input: Record<string, unknown>, seconds = 1, result: ChatMessage['toolResult'] = { content: 'ok' }): ChatMessage => ({
  type: 'assistant',
  content: '',
  timestamp: at(seconds),
  isToolUse: true,
  toolName,
  toolId: `tool-${seq += 1}`,
  toolInput: JSON.stringify(input),
  toolResult: result,
});
const user = (content: string, seconds = 0): ChatMessage => ({ type: 'user', content, timestamp: at(seconds), id: `user-${seq += 1}` });
const text = (content: string, seconds = 1): ChatMessage => ({ type: 'assistant', content, timestamp: at(seconds), id: `text-${seq += 1}` });

const ko = i18n.getFixedT('ko', 'chat');
const en = i18n.getFixedT('en', 'chat');

beforeAll(async () => {
  await i18n.loadLanguages(['ko', 'en']);
});
afterAll(async () => {
  await i18n.changeLanguage('en');
});

test('tools map onto the §4 verbs', () => {
  assert.equal(toolKind('Read'), 'read');
  assert.equal(toolKind('MultiEdit'), 'edit');
  assert.equal(toolKind('Write'), 'write');
  assert.equal(toolKind('Bash'), 'bash');
  assert.equal(toolKind('Glob'), 'search');
  assert.equal(toolKind('WebFetch'), 'web');
  assert.equal(toolKind('Task'), 'agent');
  assert.equal(toolKind('AskUserQuestion'), 'question');
  assert.equal(toolKind('TodoWrite'), 'todo');
  assert.equal(toolKind('mcp__naru__whatever'), 'other');
});

test('counts distinct files, commands and only successful commits', () => {
  const counts = countTurnTools([
    tool('Read', { file_path: '/r/a.ts' }),
    tool('Read', { file_path: '/r/a.ts' }),
    tool('Read', { file_path: '/r/b.ts' }),
    tool('Edit', { file_path: '/r/a.ts', old_string: 'x', new_string: 'y' }),
    tool('Edit', { file_path: '/r/a.ts', old_string: 'y', new_string: 'z' }),
    tool('MultiEdit', { file_path: '/r/b.ts', edits: [] }),
    // Created then edited: one file made, not also one edited.
    tool('Write', { file_path: '/r/new.ts', content: '' }),
    tool('Edit', { file_path: '/r/new.ts', old_string: 'a', new_string: 'b' }),
    // A refused edit changed nothing.
    tool('Edit', { file_path: '/r/c.ts', old_string: 'a', new_string: 'b' }, 1, { content: 'denied', isError: true }),
    tool('Bash', { command: 'npm test' }),
    tool('Bash', { command: 'cd /r && git add -A && git commit -q -m "x"' }),
    tool('Bash', { command: 'git -C /r commit -m "y"' }, 1, { content: 'nothing to commit', isError: true }),
    tool('Bash', { command: 'git commit --dry-run' }),
    tool('Grep', { pattern: 'foo' }),
    tool('Glob', { pattern: '*.ts' }),
    tool('WebSearch', { query: 'naru' }),
    tool('Task', { description: 'look around' }),
    tool('TodoWrite', { todos: [] }),
  ]);
  assert.deepEqual(counts, {
    commits: 1,
    edited: 2,
    created: 1,
    commands: 4,
    searches: 2,
    reads: 2,
    web: 1,
    agents: 1,
    messages: 0,
    pages: 0,
    tools: 18,
  });
});

test('count phrases leave zeros out and go biggest result first', () => {
  const parts = countParts({ commits: 1, edited: 2, created: 0, commands: 6, searches: 0, reads: 3, web: 0, agents: 0, messages: 0, pages: 0, tools: 12 });
  assert.deepEqual(parts.map((part) => part.key), ['commits', 'edited', 'commands', 'reads']);
  // Nothing countable (only a checklist update): say how many tool calls.
  assert.deepEqual(countParts({ commits: 0, edited: 0, created: 0, commands: 0, searches: 0, reads: 0, web: 0, agents: 0, messages: 0, pages: 0, tools: 2 }), [{ key: 'tools', count: 2 }]);
});

test('clock and duration', () => {
  assert.equal(formatClock(42_000), '0:42');
  assert.equal(formatClock(12 * 60_000 + 5_000), '12:05');
  assert.equal(formatClock(3_729_000), '1:02:09');
  assert.deepEqual(durationParts(91_000), { key: 'minutes', h: 0, m: 1, s: 31 });
  assert.equal(durationParts(9_000).key, 'seconds');
  assert.equal(durationParts(3_900_000).key, 'hours');
});

test('a shell command loses the cd Claude puts in front', () => {
  assert.equal(shellCommandDetail('cd /Users/me/repo && npm test'), 'npm test');
  assert.equal(shellCommandDetail('cd "/a b" ; cd c && git status'), 'git status');
  assert.equal(shellCommandDetail('npm run build\nnpm test'), 'npm run build');
});

const sampleTurn = () => groupConsecutiveTools([
  user('fix it', 0),
  text('Looking.', 1),
  tool('Read', { file_path: '/r/a.ts' }, 2),
  tool('Read', { file_path: '/r/b.ts' }, 3),
  text('Found it.', 4),
  tool('Edit', { file_path: '/r/a.ts', old_string: 'a', new_string: 'b' }, 5),
  tool('AskUserQuestion', { questions: [] }, 6),
  text('Done.', 91),
  user('thanks', 100),
  text('You are welcome.', 101),
]);
// items: 0 user, 1 text, 2 [Read x2], 3 text, 4 Edit, 5 AskUserQuestion, 6 text, 7 user, 8 text

test('default: the line sits under the user message and everything before the last tool folds', () => {
  const layout = layoutTurns(sampleTurn(), false);
  assert.deepEqual([...layout.lineBefore.keys()], [1]);
  // The words before the last tool fold with the tools; the question card and
  // the answer after the last tool stay; a reply with no tools gets no line.
  assert.deepEqual([...layout.foldedInto.keys()].sort(), [1, 2, 3, 4]);
  const turn = layout.lineBefore.get(1)!;
  assert.equal(turn.state, 'done');
  assert.equal(turn.endedAt! - turn.startedAt!, 91_000);
  assert.equal(turn.counts.reads, 2);
  assert.equal(turn.counts.edited, 1);
  assert.equal(turnLineText(turn, ko, 0), '1분 31초 · 파일 1개 고침 · 파일 2개 읽음');
});

test('"show all": only tools fold, the line still sits under the user message', () => {
  const layout = layoutTurns(sampleTurn(), false, { foldNarration: false });
  assert.deepEqual([...layout.lineBefore.keys()], [1]);
  assert.deepEqual([...layout.foldedInto.keys()].sort(), [2, 4]);
});

test('while running only the newest words show, and they fold once the next tool starts', () => {
  const before = groupConsecutiveTools([
    user('go', 0),
    text('First I will read.', 1),
    tool('Read', { file_path: '/r/a.ts' }, 2),
    text('Now I will run the tests.', 3),
  ]);
  const one = layoutTurns(before, true);
  assert.deepEqual([...one.foldedInto.keys()].sort(), [1, 2]);
  assert.equal(one.foldedInto.has(3), false, 'newest words visible');
  const after = groupConsecutiveTools([...before.filter((item): item is ChatMessage => !('_isGroup' in item)), tool('Bash', { command: 'npm test' }, 4, null)]);
  const two = layoutTurns(after, true);
  assert.deepEqual([...two.foldedInto.keys()].sort(), [1, 2, 3, 4]);
  // Same turn, same remembered key.
  assert.equal(two.lineBefore.get(1)!.key, one.lineBefore.get(1)!.key);
});

test('more than twenty tools still make one line', () => {
  const rows: ChatMessage[] = [user('go', 0)];
  for (let i = 0; i < 25; i += 1) {
    rows.push(tool(i % 2 ? 'Bash' : 'Read', i % 2 ? { command: `echo ${i}` } : { file_path: `/r/${i}.ts` }, i + 1));
  }
  rows.push(text('ok', 40));
  const layout = layoutTurns(groupConsecutiveTools(rows), false);
  assert.equal(layout.lineBefore.size, 1);
  assert.equal(layout.turnKeyOf.size, 25);
});

test('the Korean line reads like the plan', () => {
  const tools = [
    tool('Edit', { file_path: '/r/a.ts', old_string: 'a', new_string: 'b' }),
    tool('Write', { file_path: '/r/b.ts', content: '' }),
    tool('Edit', { file_path: '/r/c.ts', old_string: 'a', new_string: 'b' }),
    ...Array.from({ length: 5 }, () => tool('Bash', { command: 'npm test' })),
    tool('Bash', { command: 'git commit -qm "x"' }),
  ];
  const turn: TurnInfo = {
    key: 'k',
    state: 'done',
    startedAt: T0,
    endedAt: T0 + 91_000,
    tools,
    counts: countTurnTools(tools),
    lastTool: tools[tools.length - 1],
    anchorId: null,
    timestamp: at(1),
  };
  assert.equal(turnLineText(turn, ko, 0), '1분 31초 · 커밋 1 · 파일 2개 고침 · 파일 1개 만듦 · 명령 6번');
  assert.equal(turnLineText(turn, en, 0), '1m 31s · 1 commit · 2 files edited · 1 file created · 6 commands');
});

test('a running turn names only its newest tool, with a live clock', () => {
  const items = groupConsecutiveTools([
    user('test it', 0),
    tool('Read', { file_path: '/r/a.ts' }, 1),
    tool('Bash', { command: 'cd /Users/me/repo && npm test' }, 2, null),
  ]);
  const layout = layoutTurns(items, true);
  const turn = layout.lineBefore.get(1)!;
  assert.equal(turn.state, 'running');
  assert.equal(turnLineText(turn, ko, T0 + 42_000), '0:42 · 지금 명령 실행 (npm test)');
  // An earlier turn is finished even while the latest one runs.
  const two = layoutTurns(groupConsecutiveTools([user('a', 0), tool('Read', { file_path: '/x' }, 1), text('ok', 5), user('b', 10), tool('Bash', { command: 'ls' }, 11, null)]), true);
  assert.deepEqual([...two.lineBefore.values()].map((t) => t.state), ['done', 'running']);
});

test('a stopped turn says so with its clock', () => {
  const items = groupConsecutiveTools([
    user('go', 0),
    tool('Bash', { command: 'sleep 100' }, 12, {
      content: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
      isError: true,
    }),
  ]);
  const turn = layoutTurns(items, false).lineBefore.get(1)!;
  assert.equal(turn.state, 'stopped');
  assert.equal(turnLineText(turn, ko, 0), '멈춤 · 0:12');
});

test("naru's Stop kills the command; that also reads as stopped", () => {
  const items = groupConsecutiveTools([
    user('go', 0),
    tool('Bash', { command: 'python3 -c "import time; time.sleep(90)"' }, 1, { content: 'Exit code 137\n\n[killed]', isError: true }),
    text('It was killed before it finished.', 14),
  ]);
  const turn = layoutTurns(items, false).lineBefore.get(1)!;
  assert.equal(turn.state, 'stopped');
  assert.equal(turnLineText(turn, ko, 0), '멈춤 · 0:14');
  // An ordinary failure is not a stop.
  const failed = layoutTurns(groupConsecutiveTools([user('go', 0), tool('Bash', { command: 'false' }, 1, { content: 'Exit code 1', isError: true })]), false);
  assert.equal(failed.lineBefore.get(1)!.state, 'done');
});

test('a reply with no tools gets no line', () => {
  const layout = layoutTurns([user('hi', 0), text('hello', 1)], false);
  assert.equal(layout.lineBefore.size, 0);
});

// naru (docs/specs/claude-tools.md §4): messages to other conversations and pages count on the line.
test('a turn that messaged other conversations and made a page says so', () => {
  const tools = [
    tool('SendMessage', { to: 'naru-android-5a [2afa9a]', message: '머지 끝' }),
    tool('SendMessage', { to: 'naru:bbbb2222', message: '[일] 빌드' }),
    tool('SendMessage', { to: 'gone-1', message: 'x' }, 1, { content: '{"success":false}', isError: true }),
    tool('ListAgents', {}),
    tool('Artifact', { file_path: '/tmp/x/report.html', title: '주간 보고' }),
    tool('Artifact', { action: 'quickstart', intent: 'other' }),
  ];
  const counts = countTurnTools(tools);
  assert.equal(counts.messages, 2);
  assert.equal(counts.pages, 1);
  assert.equal(toolKind('Artifact', JSON.stringify({ action: 'read', url: 'x' })), 'other');
  assert.equal(toolKind('SendMessage'), 'message');
  assert.deepEqual(countParts(counts).map((part) => part.key), ['pages', 'messages']);
  const turn = { state: 'done', startedAt: T0, endedAt: T0 + 3000, counts, lastTool: null } as unknown as TurnInfo;
  assert.equal(turnLineText(turn, ko, T0), '3초 · 페이지 1개 · 다른 대화에 2번 보냄');
  assert.equal(turnLineText(turn, en, T0), '3s · 1 page · 2 messages to other chats');
});
