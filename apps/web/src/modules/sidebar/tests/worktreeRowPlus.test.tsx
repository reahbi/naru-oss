import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import type { Project, SessionWithProvider, SidebarProjectListProps } from '@/shared/types';

/**
 * naru (2026-11-19, user: "한 개만 있는 워크트리에서도 +버튼이 활성화되어야 해 …
 * 눈동자 표시 왼쪽으로 +"): a conversation working in a worktree Claude made
 * shows a "+" left of its hide button, which starts a new conversation in
 * that worktree — after making it one of the app's, so it gets its own group,
 * merge and delete.
 */

const open = vi.fn();
vi.mock('@/shared/api', () => ({ api: { worktrees: { open: (...args: unknown[]) => open(...args) } } }));
vi.mock('@/shared/hooks/useProviderCapabilities', () => ({ useSessionForkingProviders: () => new Set(['claude']) }));

const { default: SidebarSessionItem } = await import('@/modules/sidebar/SidebarSessionItem');
const { adoptWorktree } = await import('@/modules/sidebar/utils/worktreeActions');
const { PROJECTS_CHANGED_EVENT } = await import('@/shared/naruComputer');

const t = ((key: string, options?: Record<string, unknown>) => (
  options?.name ? `${key}:${options.name}` : key
)) as unknown as SidebarProjectListProps['t'];
const noop = () => {};
const REPOSITORY = {
  projectId: 'repo', displayName: 'budget-sheet', fullPath: '/p/budget-sheet', isGitRoot: true, worktreeOf: null,
  computerId: 'rm', computerName: 'RM',
} as unknown as Project;
const WORK_TREE = { name: 'vector-score-p0', path: '/p/budget-sheet-vector-score-p0', branch: 'codex/vector-score-p0' };

const renderRow = (overrides: Record<string, unknown> = {}, session: Record<string, unknown> = {}) => render(
  React.createElement(SidebarSessionItem, {
    project: REPOSITORY,
    session: { id: 's1', summary: 'session one', __provider: 'claude', workTree: WORK_TREE, ...session } as unknown as SessionWithProvider,
    selectedSession: null,
    isProcessing: false,
    hasBackgroundWork: false,
    needsAttention: false,
    currentTime: new Date(2026, 10, 19, 10, 0),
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
    isSelecting: false,
    isChecked: false,
    onToggleSessionSelected: noop,
    t,
    ...overrides,
  }),
);

beforeEach(() => {
  open.mockReset();
});

test('the plus sits left of the hide button and asks for a session in that worktree', () => {
  const onNewSessionInWorktree = vi.fn();
  const onSessionSelect = vi.fn();
  const row = renderRow({ onNewSessionInWorktree, onSessionSelect });

  const plus = screen.getByRole('button', { name: 'worktrees.newSession:vector-score-p0' });
  const hide = row.container.querySelector('button[aria-label^="sessions.hide"]');
  assert.ok(hide);
  assert.ok(plus.compareDocumentPosition(hide) & Node.DOCUMENT_POSITION_FOLLOWING, 'plus comes first');

  fireEvent.click(plus);
  assert.deepEqual(onNewSessionInWorktree.mock.calls, [[REPOSITORY, WORK_TREE]]);
  assert.equal(onSessionSelect.mock.calls.length, 0, 'the row itself is not opened');
});

test('no plus on a row in the original, under a worktree heading, or of an unsupported provider', () => {
  const onNewSessionInWorktree = vi.fn();
  const name = { name: /worktrees\.newSession/ };

  const home = renderRow({ onNewSessionInWorktree }, { workTree: null });
  assert.equal(screen.queryByRole('button', name), null);
  home.unmount();

  const grouped = renderRow({ onNewSessionInWorktree, hideWorkTree: true });
  assert.equal(screen.queryByRole('button', name), null);
  grouped.unmount();

  const cursor = renderRow({ onNewSessionInWorktree }, { __provider: 'cursor' });
  assert.equal(screen.queryByRole('button', name), null);
  cursor.unmount();

  renderRow();
  assert.equal(screen.queryByRole('button', name), null, 'nothing to call, nothing shown');
});

test('Codex and Gemini rows working in a worktree also get the plus button', () => {
  const onNewSessionInWorktree = vi.fn();
  const name = { name: /worktrees\.newSession/ };

  for (const provider of ['codex', 'gemini'] as const) {
    const view = renderRow({ onNewSessionInWorktree }, { __provider: provider });
    assert.ok(screen.getByRole('button', name), provider);
    view.unmount();
  }
});

test('a worktree Claude made is registered under the name the sidebar showed, linked to its repository', async () => {
  open.mockResolvedValue({
    ok: true,
    json: async () => ({ success: true, data: { project: { projectId: 'wt', fullPath: WORK_TREE.path, displayName: 'budget-sheet · vector-score-p0' } } }),
  });
  const changed = vi.fn();
  window.addEventListener(PROJECTS_CHANGED_EVENT, changed);

  const project = await adoptWorktree(REPOSITORY, WORK_TREE);
  window.removeEventListener(PROJECTS_CHANGED_EVENT, changed);

  assert.deepEqual(open.mock.calls, [['repo', WORK_TREE.path, 'budget-sheet · vector-score-p0']]);
  assert.equal(project.projectId, 'wt');
  assert.equal(project.isGitRoot, true);
  assert.deepEqual(project.worktreeOf, { projectId: 'repo', branch: 'codex/vector-score-p0' });
  assert.equal(project.computerId, 'rm', 'a worktree lives on its repository’s computer');
  assert.equal(changed.mock.calls.length, 1, 'the list is asked for again');
});

test('a refused registration says why', async () => {
  open.mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: { message: 'not a worktree of this repository' } }) });

  await assert.rejects(adoptWorktree(REPOSITORY, WORK_TREE), /not a worktree of this repository/);
});
