import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';

/**
 * Regression tests for Gemini ACP (e.g. Gemini 4 Neon) duplicate reply bug:
 *
 * 1. `pruneRealtimeSupersededByServer` previously passed the raw `realtimeMessages`
 *    (still holding the optimistic `local_` user message) to
 *    `isAssistantTextEchoedInSameTurnOnServer`, inflating `turnOrdinal` by +1 so
 *    no live assistant reply matched the persisted turn.
 * 2. Gemini ACP live ids (`acp_*`, `call_*`) differ from persisted transcript
 *    ids (`agy_step_*`) and live timestamps trail `transcript.jsonl`'s step-start
 *    timestamps by several seconds, so live `thinking` and `tool_use`/`tool_result`
 *    rows landed between the server reply and the live reply, bypassing
 *    `dedupeAdjacentAssistantEchoes` and showing every reply twice.
 */

const sessionMessages = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      sessionMessages: (...args: unknown[]) => sessionMessages(...args),
    },
  },
}));

function mockServerHistory(messages: NormalizedMessage[], options: { hasMore?: boolean; total?: number } = {}) {
  sessionMessages.mockResolvedValue({
    ok: true,
    json: async () => ({
      data: {
        messages,
        total: options.total ?? messages.filter((m) => m.kind !== 'tool_result').length,
        hasMore: options.hasMore ?? false,
      },
    }),
  });
}

beforeEach(() => {
  sessionMessages.mockReset();
});

afterEach(() => {
  vi.resetModules();
});

async function createStore() {
  const { useSessionStore } = await import('@/modules/chat/hooks/useSessionStore');
  return renderHook(() => useSessionStore());
}

describe('Gemini ACP realtime-to-history reconciliation', () => {
  it('deduplicates reply, thinking, and tool calls after a Neon ACP turn completes', async () => {
    const sid = 'gemini-neon-1';
    const replyText = '파일 안에는 SECRET_VALUE_42라는 값이 적혀 있습니다.';
    const thought1 = 'Target file located. Reading hello.txt first.';
    const thought2 = 'Read complete. Formulating final Korean explanation.';

    const { result } = await createStore();

    // Live turn: optimistic user + thinking + tool + thinking + finalized assistant reply
    act(() => {
      result.current.appendRealtime(sid, {
        id: 'local_1733119582000_user',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: 'hello.txt 읽고 설명해 줘',
        timestamp: '2026-12-02T06:06:22.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_r1_thought_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'thinking',
        content: thought1,
        timestamp: '2026-12-02T06:06:27.088Z',
      });
      result.current.appendRealtime(sid, {
        id: 'call_1726944514929355525',
        sessionId: sid,
        provider: 'gemini',
        kind: 'tool_use',
        toolName: 'Read',
        toolInput: { file_path: '/tmp/hello.txt' },
        toolId: 'call_1726944514929355525',
        timestamp: '2026-12-02T06:06:28.329Z',
      });
      result.current.appendRealtime(sid, {
        id: 'call_1726944514929355525_result',
        sessionId: sid,
        provider: 'gemini',
        kind: 'tool_result',
        toolId: 'call_1726944514929355525',
        content: '1: SECRET_VALUE_42',
        timestamp: '2026-12-02T06:06:28.366Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_r1_thought_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'thinking',
        content: thought2,
        timestamp: '2026-12-02T06:06:32.561Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_r1_msg_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: replyText,
        timestamp: '2026-12-02T06:06:34.206Z',
      });
    });

    // Server transcript after `complete`: different IDs and step-start timestamps.
    mockServerHistory([
      {
        id: 'agy_step_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: 'hello.txt 읽고 설명해 줘',
        timestamp: '2026-12-02T06:06:22Z',
      },
      {
        id: 'agy_step_1_thinking',
        sessionId: sid,
        provider: 'gemini',
        kind: 'thinking',
        content: thought1,
        timestamp: '2026-12-02T06:06:22Z',
      },
      {
        id: 'agy_step_1_tool_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'tool_use',
        toolName: 'Read',
        toolInput: { file_path: '/tmp/hello.txt' },
        toolId: 'agy_step_1_tool_0',
        timestamp: '2026-12-02T06:06:22Z',
      },
      {
        id: 'agy_step_2',
        sessionId: sid,
        provider: 'gemini',
        kind: 'tool_result',
        toolId: 'agy_step_1_tool_0',
        content: '1: SECRET_VALUE_42',
        timestamp: '2026-12-02T06:06:27Z',
      },
      {
        id: 'agy_step_3_thinking',
        sessionId: sid,
        provider: 'gemini',
        kind: 'thinking',
        content: thought2,
        timestamp: '2026-12-02T06:06:28Z',
      },
      {
        id: 'agy_step_3',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: replyText,
        timestamp: '2026-12-02T06:06:28Z',
      },
    ]);

    await act(async () => {
      await result.current.refreshLatestFromServer(sid);
    });

    const merged = result.current.getMessages(sid);
    const assistantReplies = merged.filter((m) => m.kind === 'text' && m.role === 'assistant');
    const thinkingRows = merged.filter((m) => m.kind === 'thinking');
    const toolUses = merged.filter((m) => m.kind === 'tool_use');
    const toolResults = merged.filter((m) => m.kind === 'tool_result');

    assert.equal(assistantReplies.length, 1, 'final reply must render once, not twice');
    assert.equal(thinkingRows.length, 2, 'each persisted thinking row renders once');
    assert.equal(toolUses.length, 1, 'persisted tool call renders once');
    assert.equal(toolResults.length, 1, 'persisted tool result renders once');
    assert.equal(result.current.getSessionSlot(sid)?.realtimeMessages.length, 0);
  });

  it('deduplicates a thinking-only Neon turn without tool calls', async () => {
    const sid = 'gemini-neon-2';
    const { result } = await createStore();

    act(() => {
      result.current.appendRealtime(sid, {
        id: 'local_user_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '2+2는?',
        timestamp: '2026-12-02T06:10:00.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_r2_thought_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'thinking',
        content: 'Simple arithmetic.',
        timestamp: '2026-12-02T06:10:03.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_r2_msg_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '4입니다.',
        timestamp: '2026-12-02T06:10:04.000Z',
      });
    });

    mockServerHistory([
      {
        id: 'agy_step_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '2+2는?',
        timestamp: '2026-12-02T06:10:00Z',
      },
      {
        id: 'agy_step_1_thinking',
        sessionId: sid,
        provider: 'gemini',
        kind: 'thinking',
        content: 'Simple arithmetic.',
        timestamp: '2026-12-02T06:10:00Z',
      },
      {
        id: 'agy_step_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '4입니다.',
        timestamp: '2026-12-02T06:10:00Z',
      },
    ]);

    await act(async () => {
      await result.current.refreshLatestFromServer(sid);
    });

    const merged = result.current.getMessages(sid);
    assert.equal(merged.filter((m) => m.kind === 'text' && m.role === 'assistant').length, 1);
    assert.equal(merged.filter((m) => m.kind === 'thinking').length, 1);
  });

  it('keeps an unpersisted second turn with identical reply text until the server writes it', async () => {
    const sid = 'gemini-neon-3';
    const { result } = await createStore();

    const turn1Server: NormalizedMessage[] = [
      {
        id: 'agy_step_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '확인해 줘',
        timestamp: '2026-12-02T06:20:00Z',
      },
      {
        id: 'agy_step_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '확인했습니다.',
        timestamp: '2026-12-02T06:20:01Z',
      },
    ];
    mockServerHistory(turn1Server);
    await act(async () => {
      await result.current.fetchFromServer(sid);
    });

    // Turn 2 arrives live with the same reply text before the transcript catches up.
    act(() => {
      result.current.appendRealtime(sid, {
        id: 'local_user_2',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '다시 확인해 줘',
        timestamp: '2026-12-02T06:21:00.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_r3_msg_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '확인했습니다.',
        timestamp: '2026-12-02T06:21:04.000Z',
      });
    });

    // Refresh while server still only has turn 1 -> turn 2 live reply must stay.
    mockServerHistory(turn1Server);
    await act(async () => {
      await result.current.refreshLatestFromServer(sid);
    });
    assert.equal(
      result.current.getMessages(sid).filter((m) => m.kind === 'text' && m.role === 'assistant').length,
      2,
    );

    // Once server persists turn 2 -> both turns show once each (total 2, not 3).
    mockServerHistory([
      ...turn1Server,
      {
        id: 'agy_step_2',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '다시 확인해 줘',
        timestamp: '2026-12-02T06:21:00Z',
      },
      {
        id: 'agy_step_3',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '확인했습니다.',
        timestamp: '2026-12-02T06:21:00Z',
      },
    ]);
    await act(async () => {
      await result.current.refreshLatestFromServer(sid);
    });
    assert.equal(
      result.current.getMessages(sid).filter((m) => m.kind === 'text' && m.role === 'assistant').length,
      2,
    );
    assert.equal(result.current.getSessionSlot(sid)?.realtimeMessages.length, 0);
  });

  it('upserts incremental thinking updates sharing the same id into a single row', async () => {
    const sid = 'gemini-neon-4';
    const { result } = await createStore();

    act(() => {
      result.current.appendRealtime(sid, {
        id: 'acp_r4_thought_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'thinking',
        content: 'First part. ',
        timestamp: '2026-12-02T06:30:01.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_r4_thought_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'thinking',
        content: 'First part. Second part.',
        timestamp: '2026-12-02T06:30:02.000Z',
      });
    });

    const thinkingRows = result.current.getMessages(sid).filter((m) => m.kind === 'thinking');
    assert.equal(thinkingRows.length, 1);
    assert.equal(thinkingRows[0]?.content, 'First part. Second part.');
  });

  it('deduplicates a long turn (>20 rows) whose USER_INPUT is trimmed above the tail page', async () => {
    const sid = 'gemini-neon-long-turn';
    const { result } = await createStore();

    // Simulate a long first turn with 8 tool steps (26 realtime rows total).
    act(() => {
      result.current.appendRealtime(sid, {
        id: 'local_user_long',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '프로젝트 전체 구조를 조사해 줘',
        timestamp: '2026-12-03T12:22:45.000Z',
      });
      for (let step = 0; step < 8; step++) {
        result.current.appendRealtime(sid, {
          id: `acp_long_thought_${step}`,
          sessionId: sid,
          provider: 'gemini',
          kind: 'thinking',
          content: `Step ${step} analysis`,
          timestamp: `2026-12-03T12:22:${String(46 + step).padStart(2, '0')}.200Z`,
        });
        result.current.appendRealtime(sid, {
          id: `call_long_${step}`,
          sessionId: sid,
          provider: 'gemini',
          kind: 'tool_use',
          toolName: 'Read',
          toolInput: { file_path: `/tmp/file_${step}.ts` },
          toolId: `call_long_${step}`,
          timestamp: `2026-12-03T12:22:${String(46 + step).padStart(2, '0')}.500Z`,
        });
        result.current.appendRealtime(sid, {
          id: `call_long_${step}_result`,
          sessionId: sid,
          provider: 'gemini',
          kind: 'tool_result',
          toolId: `call_long_${step}`,
          content: `contents of file_${step}`,
          timestamp: `2026-12-03T12:22:${String(46 + step).padStart(2, '0')}.800Z`,
        });
      }
      result.current.appendRealtime(sid, {
        id: 'acp_long_msg_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '조사를 마쳤습니다. 핵심 요약입니다.',
        timestamp: '2026-12-03T12:22:59.500Z',
      });
      result.current.markTurnCompleted(sid);
    });

    // Server returns only the tail 20 rows (hasMore: true, NO user row in this window).
    const tailServerRows: NormalizedMessage[] = [];
    for (let step = 2; step < 8; step++) {
      tailServerRows.push(
        {
          id: `agy_step_${step * 2 + 1}_thinking`,
          sessionId: sid,
          provider: 'gemini',
          kind: 'thinking',
          content: `Step ${step} analysis`,
          timestamp: `2026-12-03T12:22:${String(45 + step).padStart(2, '0')}Z`,
        },
        {
          id: `agy_step_${step * 2 + 1}_tool_0`,
          sessionId: sid,
          provider: 'gemini',
          kind: 'tool_use',
          toolName: 'Read',
          toolInput: { file_path: `/tmp/file_${step}.ts` },
          toolId: `agy_step_${step * 2 + 1}_tool_0`,
          timestamp: `2026-12-03T12:22:${String(45 + step).padStart(2, '0')}Z`,
        },
        {
          id: `agy_step_${step * 2 + 2}`,
          sessionId: sid,
          provider: 'gemini',
          kind: 'tool_result',
          toolId: `agy_step_${step * 2 + 1}_tool_0`,
          content: `contents of file_${step}`,
          timestamp: `2026-12-03T12:22:${String(45 + step).padStart(2, '0')}Z`,
        },
      );
    }
    tailServerRows.push({
      id: 'agy_step_17',
      sessionId: sid,
      provider: 'gemini',
      kind: 'text',
      role: 'assistant',
      content: '조사를 마쳤습니다. 핵심 요약입니다.',
      timestamp: '2026-12-03T12:22:55Z',
    });

    mockServerHistory(tailServerRows, { hasMore: true, total: 20 });

    await act(async () => {
      await result.current.refreshLatestFromServer(sid);
    });

    const merged = result.current.getMessages(sid);
    assert.equal(merged.filter((m) => m.kind === 'text' && m.role === 'assistant').length, 1);
    assert.equal(merged.filter((m) => m.kind === 'tool_use').length, 6);
    assert.equal(result.current.getSessionSlot(sid)?.realtimeMessages.length, 0);
  });

  it('retires all settled live rows of a completed turn even when tool args or thought wording differ slightly, while preserving a newly started turn', async () => {
    const sid = 'gemini-neon-settled-batch';
    const { result } = await createStore();

    act(() => {
      result.current.appendRealtime(sid, {
        id: 'local_user_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '상태 확인해 줘',
        timestamp: '2026-12-03T12:30:00.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_b1_thought_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'thinking',
        content: 'Intermediate summary chunk 1.\nIntermediate summary chunk 2.',
        timestamp: '2026-12-03T12:30:01.000Z',
      });
      // ACP rawInput uses number `5000` while transcript may preserve `"5000"`.
      result.current.appendRealtime(sid, {
        id: 'call_mcp_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'tool_use',
        toolName: 'mcp__naru__mailbox_list',
        toolInput: { limit: 20, state: 'open' },
        toolId: 'call_mcp_1',
        timestamp: '2026-12-03T12:30:02.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'call_mcp_1_result',
        sessionId: sid,
        provider: 'gemini',
        kind: 'tool_result',
        toolId: 'call_mcp_1',
        content: '[]',
        timestamp: '2026-12-03T12:30:02.500Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_b1_msg_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '열린 항목이 없습니다.',
        timestamp: '2026-12-03T12:30:03.000Z',
      });
      result.current.markTurnCompleted(sid);

      // User immediately starts turn 2 before turn 1's history refresh returns.
      result.current.appendRealtime(sid, {
        id: 'local_user_2',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '다음 작업 해 줘',
        timestamp: '2026-12-03T12:30:04.000Z',
      });
    });

    mockServerHistory([
      {
        id: 'agy_step_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '상태 확인해 줘',
        timestamp: '2026-12-03T12:30:00Z',
      },
      {
        id: 'agy_step_1_thinking',
        sessionId: sid,
        provider: 'gemini',
        kind: 'thinking',
        content: 'Final concise summary only.',
        timestamp: '2026-12-03T12:30:00Z',
      },
      {
        id: 'agy_step_1_tool_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'tool_use',
        toolName: 'mcp__naru__mailbox_list',
        toolInput: { limit: '20', state: 'open' },
        toolId: 'agy_step_1_tool_0',
        timestamp: '2026-12-03T12:30:00Z',
      },
      {
        id: 'agy_step_2',
        sessionId: sid,
        provider: 'gemini',
        kind: 'tool_result',
        toolId: 'agy_step_1_tool_0',
        content: '[]',
        timestamp: '2026-12-03T12:30:02Z',
      },
      {
        id: 'agy_step_3',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '열린 항목이 없습니다.',
        timestamp: '2026-12-03T12:30:02Z',
      },
    ]);

    await act(async () => {
      await result.current.refreshLatestFromServer(sid);
    });

    const merged = result.current.getMessages(sid);
    assert.equal(merged.filter((m) => m.kind === 'text' && m.role === 'assistant').length, 1);
    assert.equal(merged.filter((m) => m.kind === 'thinking').length, 1);
    assert.equal(merged.filter((m) => m.kind === 'tool_use').length, 1);
    // Turn 2's optimistic user bubble must survive turn 1's retirement.
    assert.deepEqual(
      result.current.getSessionSlot(sid)?.realtimeMessages.map((m) => m.id),
      ['local_user_2'],
    );
  });

  it('upserts duplicate live tool_use and tool_result rows sharing the same id', async () => {
    const sid = 'gemini-neon-upsert-tools';
    const { result } = await createStore();

    act(() => {
      result.current.appendRealtime(sid, {
        id: 'call_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'tool_use',
        toolName: 'Read',
        toolInput: { file_path: '' },
        toolId: 'call_1',
        timestamp: '2026-12-03T12:31:01.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'call_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'tool_use',
        toolName: 'Read',
        toolInput: { file_path: '/tmp/hello.txt' },
        toolId: 'call_1',
        timestamp: '2026-12-03T12:31:01.200Z',
      });
    });

    const toolUses = result.current.getMessages(sid).filter((m) => m.kind === 'tool_use');
    assert.equal(toolUses.length, 1);
    assert.deepEqual(toolUses[0]?.toolInput, { file_path: '/tmp/hello.txt' });
  });

  it('updates in place instead of creating a duplicate bubble when finalizeStreaming hits an existing finalId', async () => {
    const sid = 'gemini-neon-final-id-collision';
    const { result } = await createStore();

    act(() => {
      result.current.updateStreaming(sid, '첫 번째 스트림', 'gemini');
      result.current.finalizeStreaming(sid, 'acp_r1_msg_0');
      // A replayed stream with the same deterministic provider id must replace, not duplicate.
      result.current.updateStreaming(sid, '첫 번째 스트림', 'gemini');
      result.current.finalizeStreaming(sid, 'acp_r1_msg_0');
    });

    const replies = result.current.getMessages(sid).filter((m) => m.kind === 'text' && m.role === 'assistant');
    assert.equal(replies.length, 1);
    assert.equal(replies[0]?.id, 'acp_r1_msg_0');
  });

  it('retires settled live rows when Gemini quota rotation appends an internal "이어서" turn on disk', async () => {
    const sid = 'gemini-neon-quota-rotation';
    const { result } = await createStore();

    act(() => {
      result.current.appendRealtime(sid, {
        id: 'local_user_rot',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '코드 분석해 줘',
        timestamp: '2026-12-22T06:00:00.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_rot_msg_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '⚠ Individual quota reached. Resets in 4h.',
        timestamp: '2026-12-22T06:00:02.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_rot_msg_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '분석을 완료했습니다.',
        timestamp: '2026-12-22T06:00:10.000Z',
      });
      result.current.markTurnCompleted(sid);
    });

    mockServerHistory([
      {
        id: 'agy_step_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '코드 분석해 줘',
        timestamp: '2026-12-22T06:00:00Z',
      },
      {
        id: 'agy_step_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '⚠ Individual quota reached. Resets in 4h.',
        timestamp: '2026-12-22T06:00:01Z',
      },
      {
        id: 'agy_step_2',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '이어서',
        timestamp: '2026-12-22T06:00:04Z',
      },
      {
        id: 'agy_step_3',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '분석을 완료했습니다.',
        timestamp: '2026-12-22T06:00:09Z',
      },
    ]);

    await act(async () => {
      await result.current.refreshLatestFromServer(sid);
    });

    const merged = result.current.getMessages(sid);
    assert.equal(
      merged.filter((m) => m.kind === 'text' && m.role === 'assistant' && m.content === '분석을 완료했습니다.').length,
      1,
    );
    assert.equal(result.current.getSessionSlot(sid)?.realtimeMessages.length, 0);
  });

  it('deduplicates attachmentless local_run_started_ echoes and overlapping local_steer_ echoes', async () => {
    const sid = 'gemini-neon-cross-tab-attachments';
    const { result } = await createStore();

    act(() => {
      // Another tab started a turn with an image; `session_run_started` carries text only.
      result.current.appendRealtime(sid, {
        id: 'local_run_started_1000',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '이 화면 확인해 줘',
        timestamp: '2026-12-22T07:00:00.000Z',
      });
      // A steer fallback echo arrives with the same prompt and the uploaded image.
      result.current.appendRealtime(sid, {
        id: 'local_steer_abc',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '이 화면 확인해 줘',
        images: [{ path: '/assets/shot.png', name: 'shot.png' }],
        timestamp: '2026-12-22T07:00:00.500Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_ct_msg_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '확인했습니다.',
        timestamp: '2026-12-22T07:00:05.000Z',
      });
      result.current.markTurnCompleted(sid);
    });

    // Only one optimistic user echo should exist before history lands.
    assert.equal(
      result.current.getMessages(sid).filter((m) => m.kind === 'text' && m.role === 'user').length,
      1,
    );

    mockServerHistory([
      {
        id: 'agy_step_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '이 화면 확인해 줘',
        images: [{ path: '/assets/shot.png', name: 'shot.png' }],
        timestamp: '2026-12-22T07:00:01Z',
      },
      {
        id: 'agy_step_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '확인했습니다.',
        timestamp: '2026-12-22T07:00:04Z',
      },
    ]);

    await act(async () => {
      await result.current.refreshLatestFromServer(sid);
    });

    const merged = result.current.getMessages(sid);
    assert.equal(merged.filter((m) => m.kind === 'text' && m.role === 'user').length, 1);
    assert.equal(merged.filter((m) => m.kind === 'text' && m.role === 'assistant').length, 1);
    assert.equal(result.current.getSessionSlot(sid)?.realtimeMessages.length, 0);
  });

  it('retires an attachmentless local_run_started_ echo against a persisted user turn with images', async () => {
    const sid = 'gemini-neon-run-started-with-image';
    const { result } = await createStore();

    act(() => {
      result.current.appendRealtime(sid, {
        id: 'local_run_started_2000',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '사진 설명해 줘',
        timestamp: '2026-12-22T07:05:00.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_img_msg_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '고양이 사진입니다.',
        timestamp: '2026-12-22T07:05:05.000Z',
      });
      result.current.markTurnCompleted(sid);
    });

    mockServerHistory([
      {
        id: 'agy_step_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '사진 설명해 줘',
        images: [{ path: '/assets/cat.png', name: 'cat.png' }],
        timestamp: '2026-12-22T07:05:01Z',
      },
      {
        id: 'agy_step_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '고양이 사진입니다.',
        timestamp: '2026-12-22T07:05:04Z',
      },
    ]);

    await act(async () => {
      await result.current.refreshLatestFromServer(sid);
    });

    const merged = result.current.getMessages(sid);
    assert.equal(merged.filter((m) => m.kind === 'text' && m.role === 'user').length, 1);
    assert.equal(merged.filter((m) => m.kind === 'text' && m.role === 'assistant').length, 1);
    assert.equal(result.current.getSessionSlot(sid)?.realtimeMessages.length, 0);
  });

  it('recovers settled live rows when a huge turn cannot bridge back to the old cached suffix', async () => {
    const sid = 'gemini-neon-huge-turn-bridge';
    const { result } = await createStore();

    // Cached previous turn ends at 07:10:05Z.
    mockServerHistory([
      {
        id: 'agy_step_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '이전 질문',
        timestamp: '2026-12-22T07:10:00Z',
      },
      {
        id: 'agy_step_1',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '이전 답변',
        timestamp: '2026-12-22T07:10:05Z',
      },
    ], { hasMore: true, total: 50 });
    await act(async () => {
      await result.current.fetchFromServer(sid);
    });

    // Huge turn completes live.
    act(() => {
      result.current.appendRealtime(sid, {
        id: 'local_user_huge',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '대규모 조사',
        timestamp: '2026-12-22T07:11:00.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_huge_msg_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '대규모 조사 최종 결과입니다.',
        timestamp: '2026-12-22T07:12:00.000Z',
      });
      result.current.markTurnCompleted(sid);
    });

    // Server latest tail has no overlap with cached agy_step_1 AND bridge hits time boundary
    // (oldest timestamp <= cached newest timestamp), forcing bridge failure.
    mockServerHistory([
      {
        id: 'agy_step_250',
        sessionId: sid,
        provider: 'gemini',
        kind: 'thinking',
        content: 'final check',
        timestamp: '2026-12-22T07:10:05Z',
      },
      {
        id: 'agy_step_251',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '대규모 조사 최종 결과입니다.',
        timestamp: '2026-12-22T07:12:00Z',
      },
    ], { hasMore: true, total: 260 });

    await act(async () => {
      await result.current.refreshLatestFromServer(sid);
    });

    const merged = result.current.getMessages(sid);
    assert.equal(
      merged.filter((m) => m.kind === 'text' && m.role === 'assistant' && m.content === '대규모 조사 최종 결과입니다.').length,
      1,
    );
    assert.equal(result.current.getSessionSlot(sid)?.realtimeMessages.length, 0);
  });

  it('retires settled Gemini plan-mode turn cleanly when agy prepends /plan to the user prompt', async () => {
    const sid = 'gemini-plan-echo-1';
    const { result } = await createStore();

    act(() => {
      result.current.appendRealtime(sid, {
        id: 'local_plan_user',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '시안부터 만들어봐.',
        timestamp: '2026-12-22T04:59:29.000Z',
      });
      result.current.appendRealtime(sid, {
        id: 'acp_plan_msg_0',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '계획을 먼저 정리하겠습니다.',
        timestamp: '2026-12-22T04:59:35.000Z',
      });
      result.current.markTurnCompleted(sid);
    });

    mockServerHistory([
      {
        id: 'agy_step_171',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'user',
        content: '/plan 시안부터 만들어봐.',
        timestamp: '2026-12-22T04:59:30Z',
      },
      {
        id: 'agy_step_172',
        sessionId: sid,
        provider: 'gemini',
        kind: 'text',
        role: 'assistant',
        content: '계획을 먼저 정리하겠습니다.',
        timestamp: '2026-12-22T04:59:35Z',
      },
    ]);

    await act(async () => {
      await result.current.refreshLatestFromServer(sid);
    });

    const merged = result.current.getMessages(sid);
    assert.equal(merged.filter((m) => m.kind === 'text' && m.role === 'user').length, 1);
    assert.equal(merged.filter((m) => m.kind === 'text' && m.role === 'assistant').length, 1);
    assert.equal(result.current.getSessionSlot(sid)?.realtimeMessages.length, 0);
  });
});
