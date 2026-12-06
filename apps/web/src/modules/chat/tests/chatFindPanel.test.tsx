import assert from 'node:assert/strict';

import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import ChatFindPanel from '@/modules/chat/transcript/ChatFindPanel';
import type { ChatMessage } from '@/shared/types';

/**
 * The find panel (⌘F) walks hits newest first, opens a turn line only while
 * one of its folded rows is the hit, and keeps Esc from stopping Claude.
 */

const at = (minute: number) => `2026-11-24T10:${String(minute).padStart(2, '0')}:00.000Z`;
const user = { type: 'user', content: '업데이트 확인해 줘', timestamp: at(0) } as ChatMessage;
const folded = { type: 'assistant', content: '업데이트 기록을 열어 보겠습니다', timestamp: at(1) } as ChatMessage;
const answer = { type: 'assistant', content: '업데이트는 끝났습니다', timestamp: at(2) } as ChatMessage;
const other = { type: 'assistant', content: '다른 이야기', timestamp: at(3) } as ChatMessage;
const messages = [user, folded, answer, other];

beforeEach(async () => {
  await i18n.changeLanguage('ko');
  // jsdom has no layout; the list keeps its current row in view with this.
  Element.prototype.scrollIntoView = () => {};
});

function setup(options: { visible?: ChatMessage[]; loadTranscriptForFind?: () => Promise<boolean> } = {}) {
  const revealMessage = vi.fn();
  const setTurnExpanded = vi.fn();
  const onClose = vi.fn();
  const container = document.createElement('div');
  const scrollContainerRef = createRef<HTMLDivElement>() as { current: HTMLDivElement | null };
  scrollContainerRef.current = container;
  const view = render(
    <ChatFindPanel
      focusSignal={1}
      onClose={onClose}
      chatMessages={messages}
      visibleMessages={options.visible ?? messages}
      scrollContainerRef={scrollContainerRef as React.RefObject<HTMLDivElement>}
      turnKeyOf={new Map([[folded, 'turn-1']])}
      expandedTurns={new Set()}
      setTurnExpanded={setTurnExpanded}
      revealMessage={revealMessage}
      loadTranscriptForFind={options.loadTranscriptForFind}
      assistantName="Claude"
    />,
  );
  return { view, revealMessage, setTurnExpanded, onClose };
}

async function type(text: string) {
  vi.useFakeTimers();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
  await act(async () => { vi.advanceTimersByTime(200); });
  vi.useRealTimers();
}

test('starts at the newest hit, and Enter walks back to older ones', async () => {
  const { revealMessage } = setup();
  assert.equal(document.activeElement, screen.getByRole('textbox'), 'the box has the cursor');
  await type('업데이트');

  assert.ok(screen.getByText('1 / 3'));
  assert.equal(revealMessage.mock.calls.at(-1)?.[0], answer);
  const rows = screen.getAllByRole('button').filter((button) => button.textContent?.includes('업데이트'));
  assert.equal(rows.length, 3, 'one row per hit');
  assert.match(rows[0].textContent ?? '', /^Claude ·/, 'newest first');
  assert.match(rows[2].textContent ?? '', /^나 ·/);

  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  assert.ok(screen.getByText('2 / 3'));
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', shiftKey: true });
  assert.ok(screen.getByText('1 / 3'));
});

test('a hit folded behind a turn line opens that turn, and folds it again when find moves on', async () => {
  const { revealMessage, setTurnExpanded } = setup();
  await type('기록을');
  assert.deepEqual(setTurnExpanded.mock.calls, [['turn-1', true]]);
  assert.deepEqual(revealMessage.mock.calls.at(-1), [folded, { hold: true, flash: true, rowTimestamp: undefined }]);

  await type('끝났습니다');
  assert.deepEqual(setTurnExpanded.mock.calls.at(-1), ['turn-1', false]);
  assert.equal(revealMessage.mock.calls.at(-1)?.[0], answer);
});

test('a hit outside the rendered window widens the window first', async () => {
  const { revealMessage } = setup({ visible: [other] });
  await type('확인해');
  assert.deepEqual(revealMessage.mock.calls.at(-1), [user, { scroll: false }]);
});

test('no hit says so', async () => {
  setup();
  await type('없는 말');
  assert.ok(screen.getByText('없음'));
});

test('the rest of the conversation is fetched when find opens', async () => {
  const loadTranscriptForFind = vi.fn(async () => true);
  setup({ loadTranscriptForFind });
  await act(async () => {});
  assert.equal(loadTranscriptForFind.mock.calls.length, 1);
});

test('the first Esc closes find and does not reach the stop-Claude listener', () => {
  const stopClaude = vi.fn((event: KeyboardEvent) => { if (!event.defaultPrevented) event.preventDefault(); });
  const listener = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) stopClaude(event); };
  document.addEventListener('keydown', listener, { capture: true });
  try {
    const { setTurnExpanded, onClose } = setup();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    assert.equal(onClose.mock.calls.length, 1);
    assert.equal(stopClaude.mock.calls.length, 0);
    assert.equal(setTurnExpanded.mock.calls.length, 0);
  } finally {
    document.removeEventListener('keydown', listener, { capture: true });
  }
});
