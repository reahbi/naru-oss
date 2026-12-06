import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';

/**
 * naru (startup-speed S6): the same history page asked for again while it is
 * on its way joins that request instead of fetching it twice — the second
 * answer used to land after an older-page fetch and cut the transcript back
 * to the newest 20 rows.
 */

const sessionMessages = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      sessionMessages: (...args: unknown[]) => sessionMessages(...args),
    },
  },
}));

const row = (n: number): NormalizedMessage => ({
  id: `m${n}`,
  kind: 'text',
  role: n % 2 ? 'user' : 'assistant',
  provider: 'claude',
  sessionId: 'session-1',
  content: `message ${n}`,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
} as NormalizedMessage);

const ALL = Array.from({ length: 40 }, (_, index) => row(index + 1));

/** Answers like the server: offset 0 = newest page. Each answer waits for `release()`. */
function deferredServer() {
  const waiting: Array<() => void> = [];
  sessionMessages.mockImplementation(async (_id: string, { limit = null, offset = 0 }: { limit?: number | null; offset?: number } = {}) => {
    await new Promise<void>((resolve) => waiting.push(resolve));
    const end = ALL.length - (offset ?? 0);
    const start = limit == null ? 0 : Math.max(0, end - limit);
    const messages = ALL.slice(start, end);
    return { ok: true, json: async () => ({ data: { messages, total: ALL.length, hasMore: start > 0 } }) };
  });
  return {
    pending: () => waiting.length,
    releaseAll: async () => {
      while (waiting.length) {
        waiting.shift()!();
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      }
    },
  };
}

beforeEach(() => {
  sessionMessages.mockReset();
});

afterEach(() => {
  vi.resetModules();
});

async function store() {
  const { useSessionStore } = await import('@/modules/chat/hooks/useSessionStore');
  return renderHook(() => useSessionStore());
}

describe('fetchFromServer joins an identical request on its way', () => {
  it('two loads of the newest page make one request and both get the slot', async () => {
    const server = deferredServer();
    const { result } = await store();
    let first: unknown;
    let second: unknown;
    await act(async () => {
      const a = result.current.fetchFromServer('session-1', { limit: 20, offset: 0 }).then((slot) => { first = slot; });
      const b = result.current.fetchFromServer('session-1', { limit: 20, offset: 0 }).then((slot) => { second = slot; });
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(server.pending(), 1, 'one request on the wire');
      await server.releaseAll();
      await Promise.all([a, b]);
    });
    assert.equal(sessionMessages.mock.calls.length, 1);
    assert.ok(first && first === second);
  });

  it('an older page loaded after the first is not thrown away by a duplicate', async () => {
    const server = deferredServer();
    const { result } = await store();
    await act(async () => {
      const load = result.current.fetchFromServer('session-1', { limit: 20, offset: 0 });
      // The duplicate effect run, then the older page the screen asks for once the first lands.
      const duplicate = result.current.fetchFromServer('session-1', { limit: 20, offset: 0 });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await server.releaseAll();
      await Promise.all([load, duplicate]);
      const more = result.current.fetchMore('session-1', { limit: 20 });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await server.releaseAll();
      await more;
    });
    assert.equal(result.current.getMessages('session-1').length, 40, 'both pages stay');
  });

  it('a different page, or a full load, is its own request', async () => {
    const server = deferredServer();
    const { result } = await store();
    await act(async () => {
      const a = result.current.fetchFromServer('session-1', { limit: 20, offset: 0 });
      const b = result.current.fetchFromServer('session-1', { limit: null, offset: 0 });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await server.releaseAll();
      await server.releaseAll();
      await Promise.all([a, b]);
    });
    assert.equal(sessionMessages.mock.calls.length, 2);
    assert.equal(result.current.getMessages('session-1').length, 40);
  });

  it('a joined request that was cancelled does not stand in: the caller fetches itself', async () => {
    const server = deferredServer();
    const { result } = await store();
    let second: unknown;
    await act(async () => {
      const a = result.current.fetchFromServer('session-1', { limit: 20, offset: 0, canRequest: () => false });
      const b = result.current.fetchFromServer('session-1', { limit: 20, offset: 0 }).then((slot) => { second = slot; });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await server.releaseAll();
      await Promise.all([a, b]);
    });
    assert.equal(sessionMessages.mock.calls.length, 1, 'only the live caller reached the server');
    assert.ok(second);
    assert.equal(result.current.getMessages('session-1').length, 20);
  });
});
