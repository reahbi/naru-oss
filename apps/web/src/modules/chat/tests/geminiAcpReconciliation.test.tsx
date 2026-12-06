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
});
