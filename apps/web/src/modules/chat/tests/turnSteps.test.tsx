import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, test } from 'vitest';

import { i18n } from '@/modules/i18n';
import TurnStepRow from '@/modules/chat/transcript/TurnStepRow';
import { listChangedFiles } from '@/modules/chat/utils/changedFiles';
import type { ChatMessage, DiffLine } from '@/shared/types';

const createDiff = (before: string, after: string): DiffLine[] => [
  ...before.split('\n').filter(Boolean).map((line) => ({ type: 'removed', content: line, lineNum: 1 }) as unknown as DiffLine),
  ...after.split('\n').filter(Boolean).map((line) => ({ type: 'added', content: line, lineNum: 1 }) as unknown as DiffLine),
];

const tool = (toolName: string, input: Record<string, unknown>, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  type: 'assistant',
  content: '',
  timestamp: '2026-11-09T00:00:00.000Z',
  isToolUse: true,
  toolName,
  toolId: `${toolName}-${JSON.stringify(input).length}`,
  toolInput: JSON.stringify(input),
  toolResult: { content: 'ok' },
  ...extra,
});

const rowProps = {
  prevMessage: null,
  createDiff,
  getMessageKey: (message: ChatMessage) => String(message.toolId ?? message.id ?? 'row'),
  provider: 'claude',
  showThinking: true,
};

beforeEach(async () => {
  await i18n.changeLanguage('ko');
});

test('an opened turn says each step in one plain line, and the line opens the old card', () => {
  const { container } = render(<TurnStepRow {...rowProps} item={tool('Edit', { file_path: '/repo/README.md', old_string: 'a', new_string: 'b' })} />);
  assert.ok(screen.getByText('고침'));
  assert.ok(screen.getByText('README.md'));
  assert.equal(container.querySelector('[data-naru="turn-step-detail"]'), null);
  fireEvent.click(container.querySelector('[data-naru="turn-step-line"]')!);
  assert.ok(container.querySelector('[data-naru="turn-step-detail"]'));
});

test('a shell step prefers Claude\'s description, counts a group and flags a failure', () => {
  const messages = [
    tool('Bash', { command: 'cd /repo && npm test', description: '테스트 실행' }),
    tool('Bash', { command: 'npm run build', description: '빌드 확인' }, { toolId: 'b2', toolResult: { content: 'boom', isError: true } }),
  ];
  render(<TurnStepRow {...rowProps} item={{ _isGroup: true, toolName: 'Bash', messages, timestamp: messages[0].timestamp } as never} />);
  assert.ok(screen.getByText('명령 실행'));
  assert.ok(screen.getByText('빌드 확인'));
  assert.ok(screen.getByText('×2'));
  assert.ok(screen.getByText('실패'));
});

test('hidden thinking draws nothing; Claude\'s words between tools stay readable', () => {
  const thought: ChatMessage = { type: 'assistant', content: 'secret', isThinking: true, timestamp: 't' } as ChatMessage;
  const hidden = render(<TurnStepRow {...rowProps} showThinking={false} item={thought} />);
  assert.equal(hidden.container.textContent, '');
  hidden.unmount();
  const words: ChatMessage = { type: 'assistant', content: '이어서 확인하겠습니다', timestamp: 't' } as ChatMessage;
  const { container } = render(<TurnStepRow {...rowProps} item={words} />);
  assert.ok(container.querySelector('[data-naru="turn-step-text"]')?.textContent?.includes('이어서 확인하겠습니다'));
});

test('changed files: latest first, adds up repeat edits, ignores failed ones', () => {
  const files = listChangedFiles([
    tool('Edit', { file_path: '/repo/a.md', old_string: 'x', new_string: 'y\nz' }),
    tool('Write', { file_path: '/repo/b.md', content: 'one\ntwo\nthree' }),
    tool('Edit', { file_path: '/repo/a.md', old_string: 'y', new_string: 'q' }),
    tool('Edit', { file_path: '/repo/failed.md', old_string: 'a', new_string: 'b' }, { toolResult: { content: 'no', isError: true } }),
    tool('Read', { file_path: '/repo/read.md' }),
  ], createDiff);
  assert.deepEqual(files.map((file) => [file.name, file.added, file.removed]), [['a.md', 3, 2], ['b.md', 3, 0]]);
});
