import assert from 'node:assert/strict';

import { renderHook } from '@testing-library/react';
import { test, vi } from 'vitest';

import { useChatRealtimeHandlers } from '@/modules/chat/hooks/useChatRealtimeHandlers';
import type { SessionStore } from '@/modules/chat/hooks/useSessionStore';
import type { NormalizedMessage, ProjectSession, ServerEvent } from '@/shared/types';

/**
 * Regression guard for Gemini's fragmented live streaming bug:
 * 1. A background session receiving `stream_delta` events must accumulate into
 *    its own streaming buffer (`updateStreaming`) rather than dumping each
 *    chunk as a separate `appendRealtime` row.
 * 2. Two concurrently streaming sessions must not overwrite each other's
 *    accumulated text or timers.
 * 3. `finalizeStreaming` preserves the provider's deterministic step id
 *    (`agy_step_N`) so post-turn history refreshes reconcile 1:1.
 */
const setup = () => {
  let listener: ((event: ServerEvent) => void) | null = null;
  const appended: Array<{ sid: string; msg: NormalizedMessage }> = [];
  const updates: Array<{ sid: string; text: string; provider: string }> = [];
  const finalized: Array<{ sid: string; finalId?: string }> = [];

  const sessionStore = {
    appendRealtime: (sid: string, msg: NormalizedMessage) => appended.push({ sid, msg }),
    updateStreaming: (sid: string, text: string, provider: string) => updates.push({ sid, text, provider }),
    finalizeStreaming: (sid: string, finalId?: string) => finalized.push({ sid, finalId }),
    getMessages: () => [],
  } as unknown as SessionStore;

  renderHook(() => useChatRealtimeHandlers({
    isActive: true,
    subscribe: (fn) => {
      listener = fn;
      return () => { listener = null; };
    },
    provider: 'gemini',
    selectedSession: { id: 'active-s' } as ProjectSession,
    currentSessionId: 'active-s',
    setTokenBudget: () => {},
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => {},
    streamTimerRef: { current: null },
    accumulatedStreamRef: { current: '' },
    lastSeqRef: { current: new Map() },
    statusCheckSentAtRef: { current: new Map() },
    requestLatestMessages: async () => {},
    sessionStore,
  }));

  const dispatch = (event: Record<string, unknown>) => listener?.(event as unknown as ServerEvent);
  return { appended, updates, finalized, dispatch };
};

test('background session stream deltas accumulate cleanly instead of appending raw chunk rows', () => {
  vi.useFakeTimers();
  try {
    const { appended, updates, finalized, dispatch } = setup();

    dispatch({ kind: 'stream_delta', id: 'agy_step_4', sessionId: 'bg-s', provider: 'gemini', content: '안녕' });
    dispatch({ kind: 'stream_delta', id: 'agy_step_4', sessionId: 'bg-s', provider: 'gemini', content: '하세요' });
    dispatch({ kind: 'stream_delta', id: 'agy_step_4', sessionId: 'bg-s', provider: 'gemini', content: '!' });

    // No raw stream_delta rows were dumped into appendRealtime.
    assert.equal(appended.length, 0);

    vi.advanceTimersByTime(100);
    assert.deepEqual(updates, [{ sid: 'bg-s', text: '안녕하세요!', provider: 'gemini' }]);

    dispatch({ kind: 'stream_end', sessionId: 'bg-s', provider: 'gemini' });
    assert.deepEqual(finalized, [{ sid: 'bg-s', finalId: 'agy_step_4' }]);
  } finally {
    vi.useRealTimers();
  }
});

test('concurrent active and background streams stay isolated and tool_use seals pre-tool narration', () => {
  vi.useFakeTimers();
  try {
    const { appended, updates, finalized, dispatch } = setup();

    dispatch({ kind: 'stream_delta', id: 'agy_step_1', sessionId: 'active-s', provider: 'gemini', content: 'Active A' });
    dispatch({ kind: 'stream_delta', id: 'agy_step_2', sessionId: 'bg-s', provider: 'gemini', content: 'Bg B' });
    dispatch({ kind: 'stream_delta', id: 'agy_step_1', sessionId: 'active-s', provider: 'gemini', content: ' more' });

    // Tool call on active session seals its pre-tool narration without touching bg-s.
    dispatch({ kind: 'tool_use', id: 'agy_step_3', sessionId: 'active-s', provider: 'gemini', toolName: 'Read', toolInput: { file_path: 'a.ts' } });

    assert.deepEqual(updates, [{ sid: 'active-s', text: 'Active A more', provider: 'gemini' }]);
    assert.deepEqual(finalized, [{ sid: 'active-s', finalId: 'agy_step_1' }]);
    assert.equal(appended.length, 1);
    assert.equal(appended[0]?.msg.kind, 'tool_use');

    // Background stream finishes intact with its own text and id, even when
    // `stream_end` carries a generated `stream_end_*` envelope id.
    dispatch({ kind: 'stream_end', id: 'stream_end_1733119582000_abcd', sessionId: 'bg-s', provider: 'gemini' });
    assert.deepEqual(updates[updates.length - 1], { sid: 'bg-s', text: 'Bg B', provider: 'gemini' });
    assert.deepEqual(finalized[finalized.length - 1], { sid: 'bg-s', finalId: 'agy_step_2' });
  } finally {
    vi.useRealTimers();
  }
});

test('duplicate sequenced replay frames for the same runId are dropped, while a new runId resets seq cleanly', () => {
  vi.useFakeTimers();
  try {
    const { appended, updates, finalized, dispatch } = setup();

    // Live events arrive first (seq 1..3 for run-1).
    dispatch({ kind: 'stream_delta', id: 'acp_r1_msg_0', sessionId: 'active-s', provider: 'gemini', content: 'Hello ', seq: 1, runId: 'run-1' });
    dispatch({ kind: 'stream_delta', id: 'acp_r1_msg_0', sessionId: 'active-s', provider: 'gemini', content: 'world', seq: 2, runId: 'run-1' });
    dispatch({ kind: 'tool_use', id: 'call_1', sessionId: 'active-s', provider: 'gemini', toolName: 'Read', toolInput: { file_path: 'a.ts' }, seq: 3, runId: 'run-1' });

    // A racing `chat.subscribe` replays seq 1..3 for the same runId -> must be ignored.
    dispatch({ kind: 'stream_delta', id: 'acp_r1_msg_0', sessionId: 'active-s', provider: 'gemini', content: 'Hello ', seq: 1, runId: 'run-1' });
    dispatch({ kind: 'stream_delta', id: 'acp_r1_msg_0', sessionId: 'active-s', provider: 'gemini', content: 'world', seq: 2, runId: 'run-1' });
    dispatch({ kind: 'tool_use', id: 'call_1', sessionId: 'active-s', provider: 'gemini', toolName: 'Read', toolInput: { file_path: 'a.ts' }, seq: 3, runId: 'run-1' });

    vi.advanceTimersByTime(100);
    assert.deepEqual(updates, [{ sid: 'active-s', text: 'Hello world', provider: 'gemini' }]);
    assert.deepEqual(finalized, [{ sid: 'active-s', finalId: 'acp_r1_msg_0' }]);
    assert.equal(appended.length, 1);

    // Run-1 finishes; run-2 restarts seq at 1 with a new runId -> must NOT be dropped.
    dispatch({ kind: 'complete', sessionId: 'active-s', provider: 'gemini', seq: 4, runId: 'run-1' });
    dispatch({ kind: 'stream_delta', id: 'acp_r2_msg_0', sessionId: 'active-s', provider: 'gemini', content: 'Second turn', seq: 1, runId: 'run-2' });
    dispatch({ kind: 'stream_end', id: 'stream_end_2', sessionId: 'active-s', provider: 'gemini', seq: 2, runId: 'run-2' });

    assert.deepEqual(updates[updates.length - 1], { sid: 'active-s', text: 'Second turn', provider: 'gemini' });
    assert.deepEqual(finalized[finalized.length - 1], { sid: 'active-s', finalId: 'acp_r2_msg_0' });
  } finally {
    vi.useRealTimers();
  }
});

test('complete retries history sync progressively (600ms -> 1500ms -> 3000ms) while settled live rows remain, stopping as soon as they retire', async () => {
  vi.useFakeTimers();
  try {
    let listener: ((event: ServerEvent) => void) | null = null;
    let settledRemaining = true;
    let refreshCount = 0;

    const sessionStore = {
      appendRealtime: () => {},
      updateStreaming: () => {},
      finalizeStreaming: () => {},
      markTurnCompleted: () => {},
      hasSettledRealtime: () => settledRemaining,
      getMessages: () => [],
    } as unknown as SessionStore;

    renderHook(() => useChatRealtimeHandlers({
      isActive: true,
      subscribe: (fn) => {
        listener = fn;
        return () => { listener = null; };
      },
      provider: 'gemini',
      selectedSession: { id: 'active-s' } as ProjectSession,
      currentSessionId: 'active-s',
      setTokenBudget: () => {},
      pendingPermissionRequests: [],
      setPendingPermissionRequests: () => {},
      streamTimerRef: { current: null },
      accumulatedStreamRef: { current: '' },
      lastSeqRef: { current: new Map() },
      statusCheckSentAtRef: { current: new Map() },
      requestLatestMessages: async () => {
        refreshCount += 1;
        // Simulate agy flushing transcript_full.jsonl on the 3rd sync (after 600ms + 1500ms).
        if (refreshCount >= 3) {
          settledRemaining = false;
        }
      },
      sessionStore,
    }));

    const dispatch = (event: Record<string, unknown>) => listener?.(event as unknown as ServerEvent);
    dispatch({ kind: 'complete', sessionId: 'active-s', provider: 'gemini', seq: 1, runId: 'run-1' });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(refreshCount, 1, 'initial sync fires right after complete');

    // First retry at 600ms (still lagging)
    await vi.advanceTimersByTimeAsync(600);
    assert.equal(refreshCount, 2, 'first retry fires at 600ms');

    // Second retry at +1500ms (retires settled rows)
    await vi.advanceTimersByTimeAsync(1500);
    assert.equal(refreshCount, 3, 'second retry fires at 1500ms and retires rows');

    // Third retry at +3000ms must NOT fire because settled rows are now empty.
    await vi.advanceTimersByTimeAsync(3500);
    assert.equal(refreshCount, 3, 'no further retry once settled rows retired');
  } finally {
    vi.useRealTimers();
  }
});
