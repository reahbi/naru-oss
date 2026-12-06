import assert from 'node:assert/strict';

import { fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { Project } from '@/shared/types';
import { findAdjacentProjectTopSession, useCtrlWheelProjectSwitch } from '@/modules/sidebar/hooks/useCtrlWheelProjectSwitch';

/** naru: Ctrl + wheel walks the projects, opening each one's top session. */

const buildProject = (projectId: string, sessionDates: string[], extra: Partial<Project> = {}): Project => ({
  projectId,
  path: `/${projectId}`,
  fullPath: `/${projectId}`,
  displayName: projectId,
  isStarred: false,
  sessions: sessionDates.map((date, index) => ({
    id: `${projectId}-s${index}`,
    __provider: 'claude' as const,
    lastActivity: date,
  })),
  sessionMeta: { hasMore: false, total: sessionDates.length },
  ...extra,
});

const OLD = '2026-01-01T00:00:00Z';
const NEW = '2026-06-01T00:00:00Z';
const A = buildProject('a', [OLD, NEW]);
const EMPTY = buildProject('empty', []);
const B = buildProject('b', [NEW]);
const FOLDED = buildProject('folded', [NEW], { section: 'work' });
const C = buildProject('c', [NEW]);
const NONE = new Set<string>();

test('moves to the next project and picks the session the sidebar shows first', () => {
  assert.equal(findAdjacentProjectTopSession([B, A], 'b', 1, NONE)?.session.id, 'a-s1');
});

test('passes over a project with no sessions', () => {
  assert.equal(findAdjacentProjectTopSession([A, EMPTY, B], 'a', 1, NONE)?.project.projectId, 'b');
  assert.equal(findAdjacentProjectTopSession([A, EMPTY, B], 'b', -1, NONE)?.project.projectId, 'a');
});

test('passes over a folded section unless the project is starred', () => {
  const folded = new Set(['work']);
  assert.equal(findAdjacentProjectTopSession([A, FOLDED, C], 'a', 1, folded)?.project.projectId, 'c');
  const starred = { ...FOLDED, isStarred: true };
  assert.equal(findAdjacentProjectTopSession([A, starred, C], 'a', 1, folded)?.project.projectId, 'folded');
});

test('stops at both ends of the list', () => {
  assert.equal(findAdjacentProjectTopSession([A, B], 'b', 1, NONE), null);
  assert.equal(findAdjacentProjectTopSession([A, B], 'a', -1, NONE), null);
});

test('with nothing selected, starts from the end the wheel points at', () => {
  assert.equal(findAdjacentProjectTopSession([A, B], null, 1, NONE)?.project.projectId, 'a');
  assert.equal(findAdjacentProjectTopSession([A, B], null, -1, NONE)?.project.projectId, 'b');
});

let clock = 1000;
const onSessionSelect = vi.fn();
const onCloseSettings = vi.fn();

const mount = (overrides: Partial<Parameters<typeof useCtrlWheelProjectSwitch>[0]> = {}) =>
  renderHook(() => useCtrlWheelProjectSwitch({
    projects: [A, B, C],
    selectedProject: A,
    selectedSession: null,
    isSettingsOpen: false,
    onCloseSettings,
    onSessionSelect,
    ...overrides,
  }));

/** Dispatches on an element and reports whether the page's default (zoom) was cancelled. */
const wheel = (init: WheelEventInit) => !fireEvent.wheel(document.body, init);
const holdControl = () => fireEvent.keyDown(document.body, { key: 'Control', ctrlKey: true });

beforeEach(() => {
  clock += 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  onSessionSelect.mockClear();
  onCloseSettings.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test('Ctrl + wheel opens the next project and cancels the page zoom', () => {
  const { unmount } = mount();
  holdControl();
  assert.equal(wheel({ ctrlKey: true, deltaY: 100 }), true);
  assert.deepEqual(onSessionSelect.mock.calls[0]?.[1], 'b');
  unmount();
});

test('a plain wheel and a trackpad pinch are left alone', () => {
  const { unmount } = mount();
  assert.equal(wheel({ deltaY: 100 }), false);
  // Pinch: ctrlKey is set, but no Control key ever went down.
  assert.equal(wheel({ ctrlKey: true, deltaY: 3 }), false);
  assert.equal(onSessionSelect.mock.calls.length, 0);
  unmount();
});

test('many wheel events inside the cooldown move one project', () => {
  const { unmount } = mount();
  holdControl();
  wheel({ ctrlKey: true, deltaY: 100 });
  clock += 50;
  assert.equal(wheel({ ctrlKey: true, deltaY: 100 }), true);
  assert.equal(onSessionSelect.mock.calls.length, 1);
  clock += 200;
  wheel({ ctrlKey: true, deltaY: 100 });
  assert.equal(onSessionSelect.mock.calls.length, 2);
  unmount();
});

test('the next notch counts from the session just opened, before the route catches up', () => {
  const { unmount } = mount({ selectedSession: { id: 'b-s0', __projectId: 'b' } });
  holdControl();
  wheel({ ctrlKey: true, deltaY: 100 });
  assert.equal(onSessionSelect.mock.calls[0]?.[1], 'c');
  unmount();
});

test('a confirmation on top blocks the move but still cancels the zoom', () => {
  const { unmount } = mount();
  document.body.innerHTML = '<div aria-modal="true"></div>';
  holdControl();
  assert.equal(wheel({ ctrlKey: true, deltaY: 100 }), true);
  assert.equal(onSessionSelect.mock.calls.length, 0);
  unmount();
});

test('settings closes on the way to the session', () => {
  const { unmount } = mount({ isSettingsOpen: true });
  document.body.innerHTML = '<div aria-modal="true"></div>';
  holdControl();
  wheel({ ctrlKey: true, deltaY: 100 });
  assert.equal(onCloseSettings.mock.calls.length, 1);
  assert.equal(onSessionSelect.mock.calls.length, 1);
  unmount();
});
