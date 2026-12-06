import assert from 'node:assert/strict';

import { test } from 'vitest';

import { chatFindText, findInChat } from '@/modules/chat/utils/chatFind';
import type { ChatMessage } from '@/shared/types';

/**
 * Find in this conversation (⌘F) searches the transcript data, not the
 * rendered rows: the browser's own find only sees what is near the screen.
 */

const at = (minute: number) => `2026-11-24T10:${String(minute).padStart(2, '0')}:00.000Z`;

const transcript: ChatMessage[] = [
  { type: 'user', content: 'RM 업데이트가 안 되는 것 같아', timestamp: at(0) },
  { type: 'assistant', isToolUse: true, toolName: 'Bash', toolInput: '{"command":"git log -1","description":"Update check"}', toolResult: { content: 'update 1234 업데이트 로그' }, timestamp: at(1) } as ChatMessage,
  { type: 'assistant', isThinking: true, content: '업데이트 기록을 볼까', timestamp: at(2) },
  { type: 'assistant', content: 'RM은 어제 판에 멈춰 있었습니다.\n업데이트는 받았는데, 윈도우가 다시 켜지 못했습니다. 업데이트 화면에서 다시 누르면 됩니다.', timestamp: at(3) },
  { type: 'user', content: '집 PC는?', displayText: '집 PC는?', timestamp: at(4) },
];

test('finds the user, the answers and a tool call\'s input, oldest first, ignoring case', () => {
  const results = findInChat(transcript, '업데이트');
  assert.deepEqual(results.map((result) => result.role), ['user', 'assistant']);
  assert.equal(results[1].count, 2, 'two occurrences in one answer');

  const tool = findInChat(transcript, 'UPDATE CHECK');
  assert.equal(tool.length, 1);
  assert.equal(tool[0].role, 'tool');
  assert.equal(tool[0].toolName, 'Bash');
  assert.equal(tool[0].match, 'Update check');
});

test('leaves tool output out, so a common word does not bury the conversation', () => {
  assert.equal(findInChat(transcript, '1234').length, 0);
  assert.equal(findInChat(transcript, '로그').length, 0);
});

test('thinking counts only when it is shown', () => {
  assert.equal(findInChat(transcript, '기록을 볼까').length, 0);
  assert.equal(findInChat(transcript, '기록을 볼까', { showThinking: true }).length, 1);
});

test('the snippet is one line around the first occurrence', () => {
  const [answer] = findInChat(transcript, '윈도우');
  assert.equal(answer.match, '윈도우');
  assert.ok(answer.before.startsWith('…'), 'cut before');
  assert.ok(!answer.before.includes('\n'));
  assert.ok(answer.after.startsWith('가 다시 켜지 못했습니다.'));
});

test('an empty or blank query finds nothing', () => {
  assert.deepEqual(findInChat(transcript, ''), []);
  assert.deepEqual(findInChat(transcript, '   '), []);
});

test('a tool call is found by what its row shows, not by the body it writes', () => {
  const write = { type: 'assistant', isToolUse: true, toolName: 'Write', toolInput: { file_path: '/repo/notes.md', content: `# Notes\n${'Herdr 비교. '.repeat(60)}` }, timestamp: at(6) } as ChatMessage;
  assert.equal(findInChat([write], 'herdr').length, 0);
  assert.equal(findInChat([write], 'notes.md').length, 1);
});

test('tool input given as an object is searched by its values, not its keys', () => {
  const message = { type: 'assistant', isToolUse: true, toolName: 'Edit', toolInput: { file_path: '/repo/a.ts', new_string: 'const x = 1' }, timestamp: at(5) } as ChatMessage;
  assert.ok(chatFindText(message).includes('/repo/a.ts'));
  assert.ok(!chatFindText(message).includes('file_path'));
});

test('the text cache is reused between keystrokes', () => {
  const texts = new WeakMap<ChatMessage, { text: string; lower: string }>();
  findInChat(transcript, 'rm', { texts });
  assert.ok(texts.get(transcript[0])?.lower.includes('rm 업데이트'));
  assert.equal(findInChat(transcript, 'rm', { texts }).length, 2);
});
