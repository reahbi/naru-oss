import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { test, vi } from 'vitest';

import type { Project, SessionWithProvider, SidebarProjectListProps } from '@/shared/types';

/**
 * naru: a right-click on a session row opens the row's own menu where the
 * pointer is, and that menu is where a copy is split off into a git worktree.
 */

vi.mock('@/shared/hooks/useProviderCapabilities', () => ({
  useSessionForkingProviders: () => new Set<string>(['claude']),
}));
vi.mock('@/modules/sidebar/hooks/useCompactSidebar', () => ({ useCompactSidebar: () => false }));
vi.mock('@/modules/kanban', () => ({ SessionCardMark: () => null }));

const { default: SidebarSessionItem } = await import('@/modules/sidebar/SidebarSessionItem');

const t = ((key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key)) as unknown as SidebarProjectListProps['t'];
const NOW = new Date('2026-11-11T10:00:00.000Z');
const noop = () => {};

const SESSION = { id: 's1', summary: 'session one', lastActivity: '2026-11-11T09:00:00.000Z', __provider: 'claude' } as unknown as SessionWithProvider;
const project = (overrides: Partial<Project> = {}) => ({
  projectId: 'project-1', displayName: 'repo', fullPath: '/work/repo', sessions: [], isGitRoot: true, ...overrides,
}) as Project;

const renderRow = (overrides: Record<string, unknown> = {}) => {
  const onForkSession = vi.fn();
  render(
    React.createElement(SidebarSessionItem, {
      project: project(),
      session: SESSION,
      selectedSession: null,
      isProcessing: false,
      hasBackgroundWork: false,
      needsAttention: false,
      currentTime: NOW,
      isEditing: false,
      renameDraft: '',
      onRenameDraftChange: noop,
      onStartEditingSession: noop,
      onCancelEditingSession: noop,
      onSaveEditingSession: noop,
      onProjectSelect: noop,
      onSessionSelect: noop,
      onDeleteSession: noop,
      onArchiveSession: noop,
      onForkSession,
      isSelecting: false,
      isChecked: false,
      onToggleSessionSelected: noop,
      t,
      ...overrides,
    }),
  );
  return { onForkSession, row: screen.getByRole('link') };
};

test('a right-click opens the session menu at the pointer instead of the browser\'s', () => {
  const { row } = renderRow();
  assert.equal(screen.queryByRole('menu'), null);

  const notCancelled = fireEvent.contextMenu(row, { clientX: 120, clientY: 80 });

  assert.equal(notCancelled, false, 'the browser menu is suppressed');
  const menu = screen.getByRole('menu');
  assert.equal(menu.style.left, '120px');
  assert.equal(menu.style.top, '80px');
});

test('every line of the menu goes through the translations, the copy-id line included', () => {
  const korean: Record<string, string> = {
    'sessions.menu.rename': '이름 바꾸기',
    'sessions.copyId.loading': '%s 세션 ID 불러오는 중…',
    'sessions.copyId.copy': '%s 세션 ID 복사',
  };
  const translate = ((key: string, fallback?: unknown) => korean[key] ?? (typeof fallback === 'string' ? fallback : key)) as unknown as SidebarProjectListProps['t'];
  const { row } = renderRow({ t: translate });

  fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });

  const labels = screen.getAllByRole('menuitem').map((item) => item.textContent ?? '');
  assert.ok(labels.some((label) => label.includes('이름 바꾸기')));
  // The id is still loading in this test; what matters is that the provider's name was filled in.
  assert.ok(labels.some((label) => /^Claude 세션 ID (불러오는 중…|복사)$/.test(label)), labels.join(' | '));
});

test('a menu opened near the bottom edge is pulled back inside the window', () => {
  const { row } = renderRow();
  // jsdom lays nothing out, so the menu is given a height the way a browser would report it.
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.getAttribute('role') === 'menu' ? 600 : 0; } });
  try {
    // The estimate (about 330px) fits below the pointer; the real menu does not.
    fireEvent.contextMenu(row, { clientX: 40, clientY: window.innerHeight - 400 });

    assert.equal(screen.getByRole('menu').style.top, `${window.innerHeight - 600 - 8}px`);
  } finally {
    if (height) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
  }
});

test('shift + right-click is left to the browser, for "open in new tab"', () => {
  const { row } = renderRow();

  const notCancelled = fireEvent.contextMenu(row, { clientX: 120, clientY: 80, shiftKey: true });

  assert.equal(notCancelled, true);
  assert.equal(screen.queryByRole('menu'), null);
});

test('the menu splits a copy off into a worktree', () => {
  const { onForkSession, row } = renderRow();

  fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
  fireEvent.click(screen.getByRole('menuitem', { name: /Split off into a worktree/ }));

  assert.deepEqual(onForkSession.mock.calls, [[SESSION, { worktree: true }]]);
  assert.equal(screen.queryByRole('menu'), null);
});

test('a conversation already in a worktree, or outside git, is not offered another', () => {
  const inWorktree = renderRow({ project: project({ worktreeOf: { projectId: 'repo', branch: 'wt/1' } }) });
  fireEvent.contextMenu(inWorktree.row, { clientX: 10, clientY: 10 });
  assert.equal(screen.queryByRole('menuitem', { name: /Split off into a worktree/ }), null);
  // The plain fork is still there.
  assert.ok(screen.getByRole('menuitem', { name: /Fork session/ }));
});

test('a folder that is not a git checkout offers no worktree', () => {
  const { row } = renderRow({ project: project({ isGitRoot: false }) });
  fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
  assert.equal(screen.queryByRole('menuitem', { name: /Split off into a worktree/ }), null);
});
