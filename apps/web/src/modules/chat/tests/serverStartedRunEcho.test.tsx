import assert from 'node:assert/strict';

import { renderHook } from '@testing-library/react';
import { test } from 'vitest';

import { useChatRealtimeHandlers } from '@/modules/chat/hooks/useChatRealtimeHandlers';
import type { SessionStore } from '@/modules/chat/hooks/useSessionStore';
import { removeOptimisticUserEchoes } from '@/modules/chat/utils/sessionMessageReconciliation';
import type { NormalizedMessage, ProjectSession, ServerEvent } from '@/shared/types';

/**
 * naru (2026-11-04): a turn the server starts itself (a scheduled message) tells
 * the open tab with `session_run_started`, which draws the user's bubble at once.
 * When the transcript's copy of that message arrives it must replace the bubble,
 * not sit beside it — the open chat showed the scheduled message twice
 * (15:56:04 and 15:56:05) until a reload.
 */
function renderWithStore() {
  let listener: ((event: ServerEvent) => void) | null = null;
  const appended: NormalizedMessage[] = [];
  let resyncs = 0;
  renderHook(() => useChatRealtimeHandlers({
    isActive: true,
    subscribe: (fn) => {
      listener = fn;
      return () => { listener = null; };
    },
    provider: 'claude',
    selectedSession: { id: 'viewed-session' } as ProjectSession,
    currentSessionId: 'viewed-session',
    setTokenBudget: () => {},
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => {},
    streamTimerRef: { current: null },
    accumulatedStreamRef: { current: '' },
    lastSeqRef: { current: new Map() },
    statusCheckSentAtRef: { current: new Map() },
    onWebSocketReconnect: () => { resyncs += 1; },
    requestLatestMessages: async () => {},
    sessionStore: { appendRealtime: (_sid: string, message: NormalizedMessage) => { appended.push(message); } } as unknown as SessionStore,
  }));
  return { dispatch: (event: ServerEvent) => listener?.(event), appended, resyncs: () => resyncs };
}

const transcriptCopy = (content: string, timestamp: string): NormalizedMessage => ({
  id: 'claude-row-uuid',
  sessionId: 'viewed-session',
  timestamp,
  provider: 'claude',
  kind: 'text',
  role: 'user',
  content,
});

test('the bubble drawn for a server-started turn is retired by the transcript copy of the same message', () => {
  const { dispatch, appended, resyncs } = renderWithStore();
  dispatch({ kind: 'session_run_started', sessionId: 'viewed-session', content: 'SCHED 확인해 줘', timestamp: '2026-11-04T06:56:04.200Z' } as unknown as ServerEvent);

  assert.equal(appended.length, 1);
  assert.equal(appended[0].role, 'user');
  assert.equal(appended[0].content, 'SCHED 확인해 줘');
  assert.equal(resyncs(), 1, 'the tab still re-subscribes to get the stream');

  // One second later the transcript has the message: the live view keeps one bubble.
  const server = [transcriptCopy('SCHED 확인해 줘', '2026-11-04T06:56:05.100Z')];
  assert.deepEqual(removeOptimisticUserEchoes(server, appended), []);
});

test('the bubble stays until its own copy arrives, and another tab session is not drawn', () => {
  const { dispatch, appended } = renderWithStore();
  dispatch({ kind: 'session_run_started', sessionId: 'other-session', content: '다른 세션', timestamp: '2026-11-04T06:56:04.200Z' } as unknown as ServerEvent);
  assert.equal(appended.length, 0);

  dispatch({ kind: 'session_run_started', sessionId: 'viewed-session', content: '두 번째 예약', timestamp: '2026-11-04T06:56:04.200Z' } as unknown as ServerEvent);
  // An earlier turn with other words does not claim it.
  const server = [transcriptCopy('첫 번째 예약', '2026-11-04T06:56:05.100Z')];
  assert.equal(removeOptimisticUserEchoes(server, appended).length, 1);
});
