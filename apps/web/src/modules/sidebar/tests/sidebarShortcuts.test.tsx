import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { Project, SessionWithProvider } from '@/shared/types';
import type { FinishedSession } from '@/modules/sidebar/hooks/useComputerStatus';
import { nextAwaitingSession, useSidebarShortcuts } from '@/modules/sidebar/hooks/useSidebarShortcuts';

const PROJECTS = [
  {
    projectId: 'p1',
    name: 'repo',
    fullPath: '/repo',
    displayName: 'repo',
    sessions: [{ id: 's-known', summary: 'Known session title', __provider: 'claude' }, { id: 's-wait-1' }],
  },
  { projectId: 'p2', name: 'other', fullPath: '/other', displayName: 'other', sessions: [{ id: 's-wait-2' }] },
] as unknown as Project[];

const row = (sessionId: string, extra: Partial<FinishedSession> = {}): FinishedSession => ({
  sessionId,
  projectPath: '/repo',
  title: null,
  summary: null,
  provider: 'claude',
  finishedAt: '2026-11-11T10:00:00Z',
  outcome: 'done',
  state: 'idle',
  ...extra,
});

type Log = {
  read: string[];
  opened: Array<{ session: SessionWithProvider; projectId: string }>;
  settingsClosed: true[];
  sidebar: boolean[];
  home: true[];
};

type HarnessProps = {
  finished?: FinishedSession[];
  awaiting?: string[];
  selectedSessionId?: string | null;
  isSettingsOpen?: boolean;
  sidebarVisible?: boolean;
  log: Log;
};

function Harness({ finished = [], awaiting = [], selectedSessionId = null, isSettingsOpen = false, sidebarVisible = true, log }: HarnessProps) {
  useSidebarShortcuts({
    finished,
    awaitingSessionIds: awaiting,
    projects: PROJECTS,
    selectedSessionId,
    isSettingsOpen,
    onCloseSettings: () => log.settingsClosed.push(true),
    onSessionSelect: (session, projectId) => log.opened.push({ session, projectId }),
    onMarkRead: (sessionId) => log.read.push(sessionId),
    sidebarVisible,
    onSetSidebarVisible: (visible) => log.sidebar.push(visible),
    onGoHome: () => log.home.push(true),
  });
  return <textarea data-testid="composer" />;
}

const setup = (props: Omit<HarnessProps, 'log'> = {}) => {
  const log: Log = { read: [], opened: [], settingsClosed: [], sidebar: [], home: [] };
  const view = render(<Harness {...props} log={log} />);
  return { log, view };
};

// jsdom reports no Mac, so the modifier is Ctrl.
const press = (code: string, extra: KeyboardEventInit = {}, target: Element | Window = window) =>
  fireEvent.keyDown(target, { code, ctrlKey: true, ...extra });

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 200 }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('Ctrl+J opens the top finished session and marks it read, also while typing', () => {
  const { log, view } = setup({ finished: [row('s-known'), row('s-older')] });
  assert.equal(press('KeyJ', {}, view.getByTestId('composer')), false, 'the key is consumed');
  assert.deepEqual(log.read, ['s-known']);
  assert.equal(log.opened.length, 1);
  assert.equal(log.opened[0].projectId, 'p1');
  assert.equal(log.opened[0].session.summary, 'Known session title');
});

test('the session on screen is passed over, so pressing again walks the list', () => {
  const { log } = setup({ finished: [row('s-known'), row('s-older', { title: 'Older' })], selectedSessionId: 's-known' });
  press('KeyJ');
  assert.deepEqual(log.read, ['s-older']);
  assert.equal(log.opened[0].session.summary, 'Older');
});

test('nothing left: the key is still consumed and nothing opens', () => {
  const { log } = setup({ finished: [row('s-known')], selectedSessionId: 's-known' });
  assert.equal(press('KeyJ'), false);
  assert.equal(log.opened.length, 0);
});

test('from Settings, a jump closes it on the way', () => {
  const dialog = document.createElement('div');
  dialog.setAttribute('aria-modal', 'true');
  document.body.appendChild(dialog);
  try {
    const { log } = setup({ finished: [row('s-known')], isSettingsOpen: true });
    press('KeyJ');
    assert.equal(log.settingsClosed.length, 1);
    assert.equal(log.opened.length, 1);
  } finally {
    dialog.remove();
  }
});

test('Ctrl+Shift+J walks the sessions waiting on the user, round again from the top', () => {
  const first = setup({ awaiting: ['s-wait-2', 's-wait-1'] });
  press('KeyJ', { shiftKey: true });
  assert.equal(first.log.opened[0].session.id, 's-wait-1', 'sidebar order, not the order the server lists them');
  assert.equal(first.log.opened[0].projectId, 'p1');
  assert.deepEqual(first.log.read, [], 'a waiting session is not "read" by opening it');
  first.view.unmount();

  assert.equal(nextAwaitingSession(PROJECTS, ['s-wait-1', 's-wait-2'], 's-wait-1')?.session.id, 's-wait-2');
  assert.equal(nextAwaitingSession(PROJECTS, ['s-wait-1', 's-wait-2'], 's-wait-2')?.session.id, 's-wait-1');
  assert.equal(nextAwaitingSession(PROJECTS, ['s-wait-1'], 's-wait-1'), null, 'already there');
  assert.equal(nextAwaitingSession(PROJECTS, [], null), null);
  assert.equal(nextAwaitingSession(PROJECTS, ['not-loaded'], null), null);
});

test('Ctrl+B flips the sidebar, Ctrl+Shift+H goes to the first screen', () => {
  const { log } = setup({ sidebarVisible: true });
  press('KeyB');
  press('KeyH', { shiftKey: true });
  assert.deepEqual(log.sidebar, [false]);
  assert.equal(log.home.length, 1);
});

test('Alt+← and Alt+→ are Back and Forward', () => {
  setup();
  const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
  const forward = vi.spyOn(window.history, 'forward').mockImplementation(() => {});
  press('ArrowLeft', { ctrlKey: false, altKey: true });
  press('ArrowRight', { ctrlKey: false, altKey: true });
  assert.equal(back.mock.calls.length, 1);
  assert.equal(forward.mock.calls.length, 1);
});
