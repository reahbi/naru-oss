import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { api } from '@/shared/api';
import { useScheduledMessages } from '@/modules/chat/composer/useScheduledMessages';
import {
  ANNOUNCE_DEBOUNCE_MS,
  announceSchedulesChanged,
  getSchedulesSnapshot,
  refreshAllSchedules,
  resetSchedulesStore,
} from '@/modules/schedules/schedulesStore';
import { resetSchedulesPolling, useSchedules } from '@/modules/schedules/useSchedules';
import {
  someTurnEnded,
  useRefreshSchedulesWhenProcessingEnds,
  useRefreshSchedulesWhenTurnsEnd,
} from '@/modules/schedules/useRefreshOnTurnEnd';

const ok = (data: unknown[]) => ({ ok: true, json: async () => ({ data }) }) as unknown as Response;

beforeEach(() => {
  resetSchedulesStore();
  resetSchedulesPolling();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('a turn ended when a running session leaves the set (not when one starts)', () => {
  assert.equal(someTurnEnded([], ['a']), false);
  assert.equal(someTurnEnded(['a'], ['a', 'b']), false);
  assert.equal(someTurnEnded(['a', 'b'], ['b']), true);
  assert.equal(someTurnEnded(['a'], []), true);
});

test('the open session\'s turn ending re-reads the shared list once, after a short fold', async () => {
  vi.useFakeTimers();
  const list = vi.spyOn(api.scheduledMessages, 'list').mockResolvedValue(ok([]));
  const { rerender } = renderHook(({ processing }) => useRefreshSchedulesWhenProcessingEnds(processing), {
    initialProps: { processing: true },
  });
  assert.equal(list.mock.calls.length, 0);
  rerender({ processing: false });
  rerender({ processing: false });
  await act(async () => { await vi.advanceTimersByTimeAsync(ANNOUNCE_DEBOUNCE_MS + 10); });
  assert.equal(list.mock.calls.length, 1);
  assert.deepEqual(list.mock.calls[0], []);
});

test('the sidebar re-reads when any computer\'s running session stops', async () => {
  vi.useFakeTimers();
  const list = vi.spyOn(api.scheduledMessages, 'list').mockResolvedValue(ok([]));
  const { rerender } = renderHook(({ running }) => useRefreshSchedulesWhenTurnsEnd(running), {
    initialProps: { running: ['a', 'b'] },
  });
  rerender({ running: ['b', 'a'] });
  await act(async () => { await vi.advanceTimersByTimeAsync(ANNOUNCE_DEBOUNCE_MS + 10); });
  assert.equal(list.mock.calls.length, 0, 'same set in another order: nothing ended');
  rerender({ running: ['b'] });
  await act(async () => { await vi.advanceTimersByTimeAsync(ANNOUNCE_DEBOUNCE_MS + 10); });
  assert.equal(list.mock.calls.length, 1);
});

test('the shared list loads on first use and folds overlapping refreshes into one more read', async () => {
  let resolveFirst: (value: Response) => void = () => {};
  const list = vi.spyOn(api.scheduledMessages, 'list')
    .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveFirst = resolve; }))
    .mockResolvedValue(ok([{ id: 'second', status: 'pending' }]));
  const { result } = renderHook(() => useSchedules());
  void refreshAllSchedules();
  void refreshAllSchedules();
  resolveFirst(ok([{ id: 'first', status: 'pending' }]));
  await waitFor(() => assert.equal(result.current.rows[0]?.id, 'second'));
  assert.equal(list.mock.calls.length, 2, 'the two extra calls became one re-read');
  assert.equal(getSchedulesSnapshot().loaded, true);
});

test('a change announced anywhere re-reads the open session\'s list above the composer', async () => {
  const list = vi.spyOn(api.scheduledMessages, 'list').mockImplementation(async (sessionId?: string) =>
    ok(sessionId ? [{ id: 'by-claude', sessionId, status: 'pending', createdBy: 'claude' }] : []));
  const { result } = renderHook(() => useScheduledMessages('s1'));
  await waitFor(() => assert.equal(result.current.scheduledMessages.length, 1));
  const before = list.mock.calls.filter(([id]) => id === 's1').length;
  act(() => announceSchedulesChanged());
  await waitFor(() => assert.equal(list.mock.calls.filter(([id]) => id === 's1').length, before + 1));
});

test('scheduling a daily rule sends `repeat` without a time, then tells every list', async () => {
  const create = vi.spyOn(api.scheduledMessages, 'create').mockResolvedValue({ ok: true, json: async () => ({}) } as Response);
  const list = vi.spyOn(api.scheduledMessages, 'list').mockResolvedValue(ok([]));
  const { result } = renderHook(() => useScheduledMessages('s1'));
  await act(async () => {
    await result.current.schedule({ content: 'morning', repeat: { kind: 'weekdays', time: '08:00' } });
  });
  assert.deepEqual(create.mock.calls[0][0], {
    sessionId: 's1',
    content: 'morning',
    options: undefined,
    repeat: { kind: 'weekdays', time: '08:00' },
  });
  assert.ok(list.mock.calls.some((call) => call.length === 0 || call[0] === undefined), 'the all-sessions list re-read too');
});
