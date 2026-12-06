import assert from 'node:assert/strict';

import { createRef } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { test } from 'vitest';

import ChatMessagesPane from '@/modules/chat/transcript/ChatMessagesPane';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { ChatMessage } from '@/shared/types';
import { writeUserPreference } from '@/shared/userSettings';

/**
 * naru M11 §5.1 in the transcript: a turn's tool calls fold behind one line,
 * the answer stays visible, a question card never folds, and a turn the user
 * opened stays open when the transcript is drawn again.
 */

const at = (seconds: number) => new Date(Date.UTC(2026, 10, 4, 0, 0, seconds)).toISOString();
const tool = (id: string, toolName: string, input: Record<string, unknown>, seconds: number): ChatMessage => ({
  type: 'assistant',
  content: '',
  timestamp: at(seconds),
  isToolUse: true,
  toolName,
  toolId: id,
  toolInput: JSON.stringify(input),
  toolResult: { content: 'ok' },
});

const transcript: ChatMessage[] = [
  { type: 'user', content: 'please fix the button', timestamp: at(0), id: 'u1' },
  { type: 'assistant', content: 'Next I will read the theme.', timestamp: at(1), id: 'n1' },
  tool('t1', 'Read', { file_path: '/repo/Button.tsx' }, 1),
  tool('t2', 'Read', { file_path: '/repo/Theme.ts' }, 2),
  tool('t3', 'Edit', { file_path: '/repo/Button.tsx', old_string: 'a', new_string: 'b' }, 3),
  tool('t4', 'AskUserQuestion', { questions: [{ question: 'Bigger or smaller?', options: [] }] }, 4),
  { type: 'assistant', content: 'The button is bigger now.', timestamp: at(20), id: 'a1' },
];

const noop = () => undefined;
const stable = {
  scrollContainerRef: createRef<HTMLDivElement>(),
  textareaRef: createRef<HTMLTextAreaElement>(),
  selectedSession: { id: 'turn-line-session' },
  selectedProject: { projectId: 'project-1', name: 'repo', path: '/repo' },
  providerModels: {},
  providerModelCatalog: {},
  providerModelActions: {},
  createDiff: () => [],
  onGrantToolPermission: () => ({ success: true }),
};

function paneProps(chatMessages: ChatMessage[]) {
  return {
    ...stable,
    onWheel: noop,
    onTouchMove: noop,
    isLoadingSessionMessages: false,
    chatMessages,
    currentSessionId: 'turn-line-session',
    provider: 'claude',
    setProvider: noop,
    setProviderModel: noop,
    providerModelsLoading: false,
    tasksEnabled: false,
    isTaskMasterInstalled: false,
    onShowAllTasks: null,
    setInput: noop,
    isLoadingMoreMessages: false,
    hasMoreMessages: false,
    totalMessages: chatMessages.length,
    sessionMessagesCount: chatMessages.length,
    visibleMessageCount: 1000,
    visibleMessages: chatMessages,
    loadEarlierMessages: noop,
    revealMessage: noop,
    sendMessage: noop,
    loadAllMessages: noop,
    allMessagesLoaded: true,
    isLoadingAllMessages: false,
    loadAllJustFinished: false,
    showLoadAllOverlay: false,
    showRawParameters: false,
    showThinking: true,
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const pane = (chatMessages: ChatMessage[]) => (
  <UiPreferencesProvider>
    <ChatMessagesPane {...(paneProps(chatMessages) as any)} />
  </UiPreferencesProvider>
);
/* eslint-enable @typescript-eslint/no-explicit-any */


test('tool calls fold behind one line; the answer and the question stay', { timeout: 30_000 }, () => {
  const view = render(pane(transcript));
  const lines = view.container.querySelectorAll('[data-naru="turn-line"]');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].getAttribute('aria-expanded'), 'false');
  assert.match(lines[0].textContent ?? '', /20s · 1 file edited · 2 files read/);
  assert.ok(view.container.textContent?.includes('The button is bigger now.'), 'answer visible');
  assert.ok(view.container.textContent?.includes('Bigger or smaller?'), 'question card visible');
  assert.ok(!view.container.textContent?.includes('/repo/Theme.ts'), 'tool rows folded');
  assert.ok(!view.container.textContent?.includes('Next I will read the theme.'), 'in-between words folded');
  // 내 메시지 → 턴 줄 → 마지막 답
  const order = [...view.container.querySelectorAll('.chat-message')].map((el) => (
    el.querySelector('[data-naru="turn-line"]') ? 'line' : el.classList.contains('user') ? 'user' : (el.textContent ?? '').includes('bigger now') ? 'answer' : 'other'
  )).filter((kind) => kind !== 'other');
  assert.deepEqual(order, ['user', 'line', 'answer']);

  fireEvent.click(lines[0]);
  assert.equal(view.container.querySelector('[data-naru="turn-line"]')?.getAttribute('aria-expanded'), 'true');
  assert.ok(view.container.textContent?.includes('Theme.ts'), 'tool rows shown once opened');
  assert.ok(view.container.textContent?.includes('Next I will read the theme.'), 'in-between words shown once opened');
  view.unmount();

  // Coming back to the session: still open.
  const again = render(pane(transcript));
  assert.equal(again.container.querySelector('[data-naru="turn-line"]')?.getAttribute('aria-expanded'), 'true');

});

test('"show all" keeps the in-between words on screen and folds only the tools', { timeout: 30_000 }, () => {
  writeUserPreference('uiPreferences', { showTurnNarration: true });
  try {
    const view = render(pane(transcript.map((message) => ({ ...message, id: `${String(message.id ?? message.toolId)}-b`, toolId: message.toolId ? `${message.toolId}-b` : undefined }))));
    const line = view.container.querySelector('[data-naru="turn-line"]');
    assert.equal(line?.getAttribute('aria-expanded'), 'false');
    assert.ok(view.container.textContent?.includes('Next I will read the theme.'), 'in-between words visible');
    assert.ok(!view.container.textContent?.includes('/repo/Theme.ts'), 'tool rows folded');
  } finally {
    writeUserPreference('uiPreferences', { showTurnNarration: false });
  }
});
