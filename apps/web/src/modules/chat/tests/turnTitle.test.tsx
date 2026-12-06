import assert from 'node:assert/strict';

import { createRef } from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import ChatMessagesPane from '@/modules/chat/transcript/ChatMessagesPane';
import { effectiveTurnState, flowTurnFor, indexFlowTurns, turnChips } from '@/modules/chat/utils/flowTurnMatch';
import { layoutTurns, type TurnInfo } from '@/modules/chat/utils/turnLine';
import { findSearchTargetIndex } from '@/modules/chat/utils/searchTargetLocator';
import { flowApi, type FlowTurn } from '@/modules/flow/api';
import { flowDayOf, flowFocusSlot, turnJumpSlot } from '@/modules/flow/turnTravel';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { ChatMessage } from '@/shared/types';

/**
 * naru M11 §5.7–5.8 in the transcript: a turn line finds its work-log turn by
 * the anchor of the message that opened it, and then says the summary's kind
 * and title, a stop the transcript cannot show, and up to two preview chips.
 */

const at = (seconds: number) => new Date(Date.UTC(2026, 10, 4, 0, 0, seconds)).toISOString();
const tool = (id: string, toolName: string, input: Record<string, unknown>, seconds: number, result = 'ok'): ChatMessage => ({
  type: 'assistant',
  content: '',
  timestamp: at(seconds),
  isToolUse: true,
  toolName,
  toolId: id,
  toolInput: JSON.stringify(input),
  toolResult: { content: result },
});

const flowTurn = (index: number, extra: Partial<FlowTurn>): FlowTurn => ({
  index, startedAt: at(index * 100), endedAt: at(index * 100 + 50), ask: 'ask', answer: '', preview: '', toolCount: 1,
  files: [], commits: [], outcome: 'done', waiting: null, asksUser: false, kind: null, head: null, body: null,
  topicChanged: null, summarizedAt: null, anchor: null, links: [], ...extra,
});

const transcript: ChatMessage[] = [
  { type: 'user', content: 'make the button bigger', timestamp: at(0), id: 'tt-u1', transcriptAnchorId: 'anchor-1' },
  tool('tt-t1', 'Edit', { file_path: '/repo/Button.tsx', old_string: 'a', new_string: 'b' }, 30),
  tool('tt-t2', 'Bash', { command: 'npx wrangler pages deploy' }, 60),
  { type: 'assistant', content: 'Done: https://naru-demo.pages.dev', timestamp: at(91), id: 'tt-a1' },
  { type: 'user', content: 'run the long test', timestamp: at(100), id: 'tt-u2', transcriptAnchorId: 'anchor-2' },
  tool('tt-t3', 'Bash', { command: 'sleep 600' }, 110),
  { type: 'user', content: 'sent live, no anchor yet', timestamp: at(200), id: 'tt-u3' },
  tool('tt-t4', 'Read', { file_path: '/repo/a.ts' }, 210),
  { type: 'assistant', content: 'Read it.', timestamp: at(220), id: 'tt-a3' },
];

const flowTurns: FlowTurn[] = [
  flowTurn(0, {
    anchor: 'anchor-1', kind: 'build', head: 'Bigger button', body: 'Edited Button.tsx',
    links: ['https://naru-demo.pages.dev', 'https://b.vercel.app', 'https://c.netlify.app'],
  }),
  flowTurn(1, { anchor: 'anchor-2', outcome: 'stopped' }),
  flowTurn(2, { anchor: 'not-on-screen', head: 'Elsewhere', kind: 'answer' }),
];

const noop = () => undefined;
const stable = {
  scrollContainerRef: createRef<HTMLDivElement>(),
  textareaRef: createRef<HTMLTextAreaElement>(),
  selectedSession: { id: 'turn-title-session' },
  selectedProject: { projectId: 'project-1', name: 'repo', path: '/repo' },
  providerModels: {},
  providerModelCatalog: {},
  providerModelActions: {},
  createDiff: () => [],
  onGrantToolPermission: () => ({ success: true }),
};

/* eslint-disable @typescript-eslint/no-explicit-any */
const pane = (chatMessages: ChatMessage[], provider = 'claude') => (
  <UiPreferencesProvider>
    <ChatMessagesPane
      {...({
        ...stable,
        onWheel: noop, onTouchMove: noop, isLoadingSessionMessages: false, chatMessages, currentSessionId: 'turn-title-session',
        provider, setProvider: noop, setProviderModel: noop, providerModelsLoading: false, tasksEnabled: false,
        isTaskMasterInstalled: false, onShowAllTasks: null, setInput: noop, isLoadingMoreMessages: false, hasMoreMessages: false,
        totalMessages: chatMessages.length, sessionMessagesCount: chatMessages.length, visibleMessageCount: 1000,
        visibleMessages: chatMessages, loadEarlierMessages: noop, revealMessage: noop, sendMessage: noop, loadAllMessages: noop,
        allMessagesLoaded: true, isLoadingAllMessages: false, loadAllJustFinished: false, showLoadAllOverlay: false,
        showRawParameters: false, showThinking: true,
      } as any)}
    />
  </UiPreferencesProvider>
);
/* eslint-enable @typescript-eslint/no-explicit-any */

afterEach(() => {
  vi.restoreAllMocks();
  flowFocusSlot.take();
  turnJumpSlot.take();
});

test('a turn line takes its title, its stop and its chips from the work-log turn with the same anchor', { timeout: 30_000 }, async () => {
  const read = vi.spyOn(flowApi, 'sessionTurns').mockResolvedValue({
    sessionId: 'turn-title-session', title: null, nameSource: null, projectPath: '/repo', projectId: 'p', projectName: 'repo',
    status: 'idle', waiting: null, summary: null, turns: flowTurns,
  });
  const view = render(pane(transcript));
  assert.equal(read.mock.calls[0]?.[0], 'turn-title-session', 'read without asking for a summary (sessionTurns)');

  await waitFor(() => assert.ok(view.container.querySelector('[data-naru="turn-title"]')));
  const lines = [...view.container.querySelectorAll('[data-naru="turn-line"]')];
  assert.equal(lines.length, 3);

  // 종류 · 제목줄 — ✓ 1분 31초 · …
  assert.match(lines[0].textContent ?? '', /^Build · Bigger button—1m 31s · 1 file edited · 1 command/);
  assert.equal(lines[0].getAttribute('data-turn-state'), 'done');

  // naru's Stop left nothing in the transcript; the work log says stopped.
  assert.equal(lines[1].getAttribute('data-turn-state'), 'stopped');
  assert.match(lines[1].textContent ?? '', /^Stopped/);

  // A message sent live has no anchor yet: the plain W1 line.
  assert.equal(lines[2].querySelector('[data-naru="turn-title"]'), null);
  assert.match(lines[2].textContent ?? '', /^20s · 1 file read/);

  // At most two chips, under the first turn only.
  const chips = [...view.container.querySelectorAll('[data-naru="turn-chip"]')] as HTMLAnchorElement[];
  assert.deepEqual(chips.map((chip) => chip.href), ['https://naru-demo.pages.dev/', 'https://b.vercel.app/']);
  assert.ok(chips.every((chip) => chip.target === '_blank' && chip.rel.includes('noopener')));
  assert.match(chips[0].textContent ?? '', /Open preview.*naru-demo\.pages\.dev/);

  // "흐름에서 보기" hands the flow tab this session and turn.
  const buttons = view.container.querySelectorAll('[data-naru="turn-show-in-flow"]');
  assert.equal(buttons.length, 3);
  fireEvent.click(buttons[0]);
  assert.deepEqual(flowFocusSlot.get(), { sessionId: 'turn-title-session', turnIndex: 0, startedAt: at(0) });
  fireEvent.click(buttons[2]);
  assert.deepEqual(flowFocusSlot.get(), { sessionId: 'turn-title-session', turnIndex: null, startedAt: at(0 + 200) }, 'no work-log turn: the day by its start');
});

test('a provider without a work log reads nothing and offers no flow button', { timeout: 30_000 }, () => {
  const read = vi.spyOn(flowApi, 'sessionTurns');
  const view = render(pane(transcript.map((message) => ({ ...message, id: `${String(message.id ?? message.toolId)}-codex`, toolId: message.toolId ? `${message.toolId}-codex` : undefined })), 'codex'));
  assert.equal(read.mock.calls.length, 0);
  assert.equal(view.container.querySelectorAll('[data-naru="turn-show-in-flow"]').length, 0);
});

test('matching: by anchor only; a running turn stays running; chips stop at two', () => {
  const layout = layoutTurns(transcript, false);
  const turns = [...layout.lineBefore.values()];
  assert.deepEqual(turns.map((turn) => turn.anchorId), ['anchor-1', 'anchor-2', null], 'the opener\'s transcriptAnchorId');
  const byAnchor = indexFlowTurns(flowTurns);
  assert.equal(flowTurnFor(turns[0], byAnchor)?.index, 0);
  assert.equal(flowTurnFor(turns[2], byAnchor), null);
  const running: TurnInfo = { ...turns[1], state: 'running' };
  assert.equal(effectiveTurnState(running, flowTurns[1]), 'running');
  assert.equal(effectiveTurnState(turns[1], flowTurns[1]), 'stopped');
  assert.equal(effectiveTurnState(turns[0], null), 'done');
  assert.deepEqual(turnChips(flowTurns[0]).length, 2);
  assert.deepEqual(turnChips(null), []);
});

test('flow → chat: the jump lands on the anchored message, the timestamp only as a fallback', () => {
  assert.equal(findSearchTargetIndex(transcript, { anchor: 'anchor-2', timestamp: at(0) }), 4);
  assert.equal(findSearchTargetIndex(transcript, { anchor: 'gone', timestamp: at(200) }), 6);
  assert.equal(findSearchTargetIndex(transcript, { anchor: 'gone' }), -1);
});

test('travel slots hand a request over once; a turn belongs to the 04:00 flow day', () => {
  turnJumpSlot.set({ sessionId: 's', anchor: 'a', startedAt: null });
  assert.deepEqual(turnJumpSlot.take(), { sessionId: 's', anchor: 'a', startedAt: null });
  assert.equal(turnJumpSlot.take(), null);
  assert.equal(flowDayOf(new Date(2026, 10, 4, 3, 30).toISOString()), '2026-11-03');
  assert.equal(flowDayOf(new Date(2026, 10, 4, 9, 0).toISOString()), '2026-11-04');
  assert.equal(flowDayOf('nope'), null);
});
