import assert from 'node:assert/strict';

import { fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { Project, ProjectSession, SessionWithProvider } from '@/shared/types';
import { findAdjacentFinished, recentlyFinishedSessions, useAltWheelFinishedSwitch } from '@/modules/sidebar/hooks/useAltWheelFinishedSwitch';

/** naru: Alt + wheel walks the sessions in the order their last turn ended, read or not. */

type Flow = { status?: string; at?: string | null };
const session = (id: string, flow: Flow | undefined) => ({ id, __provider: 'claude' as const, lastActivity: '2026-11-11T00:00:00Z', flow });
const project = (projectId: string, sessions: Array<ReturnType<typeof session>>): Project => ({
  projectId,
  path: `/${projectId}`,
  fullPath: `/${projectId}`,
  displayName: projectId,
  isStarred: false,
  sessions,
  sessionMeta: { hasMore: false, total: sessions.length },
} as unknown as Project);

// Ended at 09:00 (a-old), 10:00 (b-mid), 11:00 (a-new); one still running, one that never ran a turn.
const A = project('a', [
  session('a-old', { status: 'idle', at: '2026-11-11T09:00:00Z' }),
  session('a-new', { status: 'scheduled', at: '2026-11-11T11:00:00Z' }),
  session('a-running', { status: 'running', at: '2026-11-11T11:30:00Z' }),
]);
const B = project('b', [
  session('b-mid', { status: 'idle', at: '2026-11-11T10:00:00Z' }),
  session('b-never', { status: 'idle', at: null }),
  session('b-noflow', undefined),
]);
const NONE = new Set<string>();
const ids = (list: Array<{ session: SessionWithProvider }>) => list.map((entry) => entry.session.id);

test('the order is when the last turn ended, newest first, across projects', () => {
  assert.deepEqual(ids(recentlyFinishedSessions([A, B], NONE)), ['a-new', 'b-mid', 'a-old']);
});

test('running sessions, sessions waiting on the user and sessions that never ran are left out', () => {
  assert.deepEqual(ids(recentlyFinishedSessions([A, B], new Set(['b-mid']))), ['a-new', 'a-old']);
});

test('one step older or newer; from outside the list, the most recent; no wrap at the ends', () => {
  const list = recentlyFinishedSessions([A, B], NONE);
  assert.equal(findAdjacentFinished(list, 'a-new', 1)?.session.id, 'b-mid');
  assert.equal(findAdjacentFinished(list, 'b-mid', 1)?.session.id, 'a-old');
  assert.equal(findAdjacentFinished(list, 'b-mid', -1)?.session.id, 'a-new');
  assert.equal(findAdjacentFinished(list, 'a-old', 1), null);
  assert.equal(findAdjacentFinished(list, 'a-new', -1), null);
  assert.equal(findAdjacentFinished(list, 'a-running', 1)?.session.id, 'a-new');
  assert.equal(findAdjacentFinished(list, null, -1)?.session.id, 'a-new');
  assert.equal(findAdjacentFinished([], null, 1), null);
});

type Opened = Array<{ sessionId: string; projectId: string }>;
const mount = (selected: string | null, extra: { isSettingsOpen?: boolean; busy?: string[] } = {}) => {
  const opened: Opened = [];
  const closed: true[] = [];
  const view = renderHook(({ selectedId }: { selectedId: string | null }) => useAltWheelFinishedSwitch({
    projects: [A, B],
    selectedSession: selectedId ? ({ id: selectedId } as ProjectSession) : null,
    busySessionIds: extra.busy ?? [],
    isSettingsOpen: extra.isSettingsOpen ?? false,
    onCloseSettings: () => closed.push(true),
    onSessionSelect: (next, projectId) => opened.push({ sessionId: String(next.id), projectId }),
  }), { initialProps: { selectedId: selected } });
  return { opened, closed, view };
};
const wheel = (deltaY: number, extra: WheelEventInit = {}) => fireEvent.wheel(window, { deltaY, altKey: true, ...extra });

let now = 0;
beforeEach(() => {
  now = 10_000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

test('Alt + wheel down opens the one that finished before this one, up the one after', () => {
  const { opened, view } = mount('a-new');
  assert.equal(wheel(100), false, 'the wheel is consumed');
  assert.deepEqual(opened, [{ sessionId: 'b-mid', projectId: 'b' }]);
  view.rerender({ selectedId: 'b-mid' });
  now += 1000;
  wheel(-100);
  assert.equal(opened[1].sessionId, 'a-new');
});

test('one notch is one session: a burst of wheel events inside the cooldown moves once', () => {
  const { opened } = mount(null);
  wheel(100);
  now += 50;
  assert.equal(wheel(100), false, 'still consumed');
  assert.equal(opened.length, 1);
});

test('a plain wheel, and Ctrl or Shift with Alt, are left alone', () => {
  const { opened } = mount('a-new');
  assert.equal(fireEvent.wheel(window, { deltaY: 100 }), true);
  assert.equal(wheel(100, { ctrlKey: true }), true);
  assert.equal(wheel(100, { shiftKey: true }), true);
  assert.equal(opened.length, 0);
});

test('at the oldest one the wheel stops; a dialog on top keeps it from moving; Settings closes on the way', () => {
  const end = mount('a-old');
  wheel(100);
  assert.equal(end.opened.length, 0);
  end.view.unmount();

  const dialog = document.createElement('div');
  dialog.setAttribute('aria-modal', 'true');
  document.body.appendChild(dialog);
  try {
    const blocked = mount('a-new');
    now += 1000;
    wheel(100);
    assert.equal(blocked.opened.length, 0);
    blocked.view.unmount();

    const settings = mount('a-new', { isSettingsOpen: true });
    now += 1000;
    wheel(100);
    assert.equal(settings.closed.length, 1);
    assert.equal(settings.opened[0].sessionId, 'b-mid');
  } finally {
    dialog.remove();
  }
});

test('letting go of Alt after a wheel of ours does not hand the focus to the browser menu', () => {
  mount('a-new');
  assert.equal(fireEvent.keyUp(window, { key: 'Alt' }), true, 'an Alt of its own is not ours');
  wheel(100);
  assert.equal(fireEvent.keyUp(window, { key: 'Alt' }), false);
  assert.equal(fireEvent.keyUp(window, { key: 'Alt' }), true, 'only the one release');
});
