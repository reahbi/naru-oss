import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import type { Project, ProjectSession, SessionWithProvider, SidebarProjectListProps } from '@/shared/types';

/**
 * naru: a git worktree's conversations are drawn inside the repository's
 * session list, under the worktree's own heading.
 */

vi.mock('@/modules/sidebar/SidebarSessionItem', () => ({
  default: ({ session, project, hideWorkTree, isEditing }: { session: SessionWithProvider; project: Project; hideWorkTree?: boolean; isEditing: boolean }) =>
    React.createElement('div', {
      'data-session': session.id,
      'data-project': project.projectId,
      'data-hide-worktree': String(Boolean(hideWorkTree)),
      'data-editing': String(isEditing),
    }, String(session.summary)),
}));

const status = vi.fn();
const remove = vi.fn();
vi.mock('@/shared/api', () => ({
  api: {
    worktrees: {
      status: (projectId: string) => status(projectId),
      remove: (...args: unknown[]) => remove(...args),
    },
  },
}));
const respond = (data: Record<string, unknown>) => status.mockResolvedValue({
  ok: true,
  json: async () => ({ success: true, data: { linked: true, ahead: 0, behind: 0, uncommittedCount: 0, changedFileCount: 0, merged: false, ...data } }),
});

const { default: SidebarWorktreeGroup } = await import('@/modules/sidebar/SidebarWorktreeGroup');

const t = ((key: string, options?: Record<string, unknown>) => (
  options?.name ? `${key}:${options.name}` : options?.count !== undefined ? `${key}:${options.count}` : key
)) as unknown as SidebarProjectListProps['t'];
const noop = () => {};

const WORKTREE = {
  projectId: 'wt', displayName: 'repo · 메뉴 개선', fullPath: '/work/repo-worktrees/wt-1',
  sessionMeta: { total: 2, hasMore: false }, worktreeOf: { projectId: 'repo', branch: 'wt/1' },
} as unknown as Project;
const SESSIONS = [
  { id: 's1', summary: '오른쪽 클릭 메뉴', __provider: 'claude' },
  { id: 's2', summary: '테스트 작성', __provider: 'claude' },
] as unknown as SessionWithProvider[];

const REPOSITORY = { projectId: 'repo', displayName: 'repo', fullPath: '/work/repo' } as unknown as Project;

const renderGroup = (overrides: Record<string, unknown> = {}) => {
  const handlers = { onNewSession: vi.fn(), onProjectSelect: vi.fn(), onNewSessionInWorktree: vi.fn() };
  const view = render(
    React.createElement(SidebarWorktreeGroup, {
      project: WORKTREE,
      repository: REPOSITORY,
      path: WORKTREE.fullPath,
      label: '메뉴 개선',
      rows: SESSIONS.map((session) => ({ session, project: WORKTREE })),
      selectedSession: null,
      initialSessionsLoaded: true,
      hasMoreSessions: false,
      isLoadingMoreSessions: false,
      activeSessions: new Set<string>(),
      backgroundSessionIds: new Set<string>(),
      attentionSessionIds: new Set<string>(),
      currentTime: new Date('2026-11-11T10:00:00.000Z'),
      rename: null,
      onRenameDraftChange: noop,
      onStartEditingSession: noop,
      onCancelEditingSession: noop,
      onSaveEditingSession: noop,
      onSessionSelect: noop,
      onDeleteSession: noop,
      onArchiveSession: noop,
      onLoadMoreSessions: noop,
      onToggleSessionSelected: noop,
      t,
      ...handlers,
      ...overrides,
    }),
  );
  return { ...view, ...handlers };
};

beforeEach(() => {
  status.mockReset();
  remove.mockReset();
  remove.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: {} }) });
  respond({});
});

test('the heading says how many files differ from the original', async () => {
  respond({ uncommittedCount: 1, changedFileCount: 4 });
  renderGroup();

  assert.ok(await screen.findByText('worktrees.changed:4'));
  assert.deepEqual(status.mock.calls[0], ['wt']);
});

test('the heading says when the work has all been merged', async () => {
  respond({ merged: true });
  const { container } = renderGroup();

  assert.ok(await screen.findByText('worktrees.merged'));
  assert.equal(container.querySelector('[data-naru-worktree-status="changed"]'), null);
});

test('a folded worktree is not asked about', async () => {
  renderGroup();
  await screen.findByText('메뉴 개선');
  const asked = status.mock.calls.length;

  fireEvent.click(screen.getByRole('button', { expanded: true }));
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(status.mock.calls.length, asked);
  assert.equal(document.querySelector('[data-naru-worktree-status]'), null);
});

test('the heading names the worktree and its rows belong to the worktree project', () => {
  const { container } = renderGroup();

  assert.ok(screen.getByText('메뉴 개선'));
  assert.deepEqual(
    [...container.querySelectorAll('[data-session]')].map((row) => `${row.getAttribute('data-session')}@${row.getAttribute('data-project')}`),
    ['s1@wt', 's2@wt'],
  );
});

test('the plus starts a new conversation in the worktree, not in the repository', () => {
  const { onNewSession, onProjectSelect } = renderGroup();

  fireEvent.click(screen.getByRole('button', { name: 'worktrees.newSession:메뉴 개선' }));

  assert.deepEqual(onProjectSelect.mock.calls, [[WORKTREE]]);
  assert.deepEqual(onNewSession.mock.calls, [[WORKTREE]]);
});

test('the heading folds the conversations away', () => {
  const { container } = renderGroup();
  const heading = screen.getByRole('button', { expanded: true });

  fireEvent.click(heading);

  assert.equal(container.querySelectorAll('[data-session]').length, 0);
  assert.equal(heading.getAttribute('aria-expanded'), 'false');
});

test('the open conversation is never folded out of sight', () => {
  const { container } = renderGroup({ selectedSession: { id: 's2' } as ProjectSession });

  fireEvent.click(screen.getByRole('button', { expanded: true }));

  assert.equal(container.querySelectorAll('[data-session]').length, 2);
});

test('a conversation of the repository working here is listed with its own project and no repeated tag', () => {
  const { container } = renderGroup({
    rows: [
      { session: SESSIONS[0], project: WORKTREE },
      { session: { id: 'r1', summary: '원본에서 분기한 대화', __provider: 'claude' }, project: REPOSITORY },
    ],
    rename: { projectId: 'repo', id: 'r1', draft: '새 이름' },
  });

  assert.deepEqual(
    [...container.querySelectorAll('[data-session]')].map((row) =>
      `${row.getAttribute('data-session')}@${row.getAttribute('data-project')}:${row.getAttribute('data-hide-worktree')}:${row.getAttribute('data-editing')}`),
    ['s1@wt:true:false', 'r1@repo:true:true'],
  );
  // The worktree's own total plus the one that joined.
  assert.ok(screen.getByText('3'));
});

test('a worktree Claude made by itself is not polled for status, but can be deleted from its heading', async () => {
  const rows = [
    { session: { id: 'r1', summary: '악보 벡터화', __provider: 'claude', workTree: { name: 'vector', path: '/work/repo-vector', branch: 'codex/vector' } }, project: REPOSITORY },
    { session: { id: 'r2', summary: '검수 완료 확인', __provider: 'claude' }, project: REPOSITORY },
  ];
  const { container } = renderGroup({ project: null, path: '/work/repo-vector', label: 'vector', rows });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.ok(screen.getByText('vector'));
  assert.equal(status.mock.calls.length, 0);
  const removeBtn = container.querySelector('[data-naru="worktree-group-remove"]') as HTMLElement | null;
  assert.ok(removeBtn);
  assert.equal(container.querySelector('[data-naru-worktree-kind="claude"]')?.getAttribute('data-naru-worktree'), '/work/repo-vector');
  assert.ok(screen.getByText('2'));

  fireEvent.click(removeBtn);
  const branchCheckbox = container.querySelector('[data-naru="worktree-group-remove-branch"]') as HTMLInputElement;
  assert.ok(branchCheckbox);
  assert.equal(branchCheckbox.checked, false);
  fireEvent.click(branchCheckbox);
  fireEvent.click(await screen.findByRole('button', { name: 'worktrees.removeYes' }));
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(remove.mock.calls, [['repo', '/work/repo-vector', { force: true, deleteBranch: true }]]);
});

// 2026-11-19, user: "클로드가 만들어도 앱워크트리로 되어야".
test('the plus on a worktree Claude made starts a conversation there through the repository', () => {
  const rows = [
    { session: { id: 'r1', summary: '악보 벡터화', __provider: 'claude', workTree: { name: 'vector', path: '/work/repo-vector', branch: 'codex/vector' } }, project: REPOSITORY },
    { session: { id: 'r2', summary: '검수 완료 확인', __provider: 'claude' }, project: REPOSITORY },
  ];
  const { onNewSessionInWorktree, onNewSession } = renderGroup({ project: null, path: '/work/repo-vector', label: 'vector', rows });

  fireEvent.click(screen.getByRole('button', { name: 'worktrees.newSession:vector' }));

  assert.deepEqual(onNewSessionInWorktree.mock.calls, [[REPOSITORY, { name: 'vector', path: '/work/repo-vector', branch: 'codex/vector' }]]);
  assert.equal(onNewSession.mock.calls.length, 0);
});

const openRemoval = async () => {
  fireEvent.click(document.querySelector('[data-naru="worktree-group-remove"]') as HTMLElement);
  return screen.findByRole('button', { name: 'worktrees.removeYes' });
};

test('deleting asks first, then removes the folder and the branch when nothing is left unmerged', async () => {
  respond({ merged: true });
  renderGroup();

  const yes = await openRemoval();
  assert.ok(await screen.findByText('worktrees.removeConfirm'));
  assert.equal(remove.mock.calls.length, 0);

  fireEvent.click(yes);
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(remove.mock.calls, [['wt', '/work/repo-worktrees/wt-1', { force: true, deleteBranch: true }]]);
  assert.equal(document.querySelector('[data-naru="worktree-group-remove-confirm"]'), null);
});

test('work not merged keeps its branch by default, and deletes it when the checkbox is ticked', async () => {
  respond({ ahead: 2 });
  renderGroup();

  fireEvent.click(await openRemoval().then(async (yes) => {
    await screen.findByText('worktrees.removeConfirmUnmerged');
    return yes;
  }));
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(remove.mock.calls[0][2], { force: true, deleteBranch: false });

  remove.mockClear();
  const yes2 = await openRemoval();
  const checkbox = document.querySelector('[data-naru="worktree-group-remove-branch"]') as HTMLInputElement;
  assert.ok(checkbox);
  fireEvent.click(checkbox);
  fireEvent.click(yes2);
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(remove.mock.calls[0][2], { force: true, deleteBranch: true });
});

test('unsaved edits are counted in the confirmation', async () => {
  respond({ uncommittedCount: 3, changedFileCount: 3 });
  renderGroup();

  await openRemoval();
  assert.ok(await screen.findByText('worktrees.removeConfirmUnsaved:3'));
});

test('"keep it" closes the question without deleting', async () => {
  renderGroup();
  await openRemoval();

  fireEvent.click(screen.getByRole('button', { name: 'worktrees.keep' }));

  assert.equal(remove.mock.calls.length, 0);
  assert.equal(document.querySelector('[data-naru="worktree-group-remove-confirm"]'), null);
});

test('a worktree with a conversation working in it offers no delete', () => {
  renderGroup({ activeSessions: new Set(['s1']) });

  assert.equal(document.querySelector('[data-naru="worktree-group-remove"]'), null);
});

test('deleting the worktree of the open conversation goes back to the repository', async () => {
  respond({ merged: true });
  const { onProjectSelect } = renderGroup({ selectedSession: { id: 's2' } as ProjectSession });

  fireEvent.click(await openRemoval());
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(onProjectSelect.mock.calls, [[REPOSITORY]]);
});

test('a refused delete says why', async () => {
  remove.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: { message: 'busy' } }) });
  renderGroup();

  fireEvent.click(await openRemoval());

  assert.ok(await screen.findByText('worktrees.removeFailed'));
});

const { default: SidebarProjectSessions } = await import('@/modules/sidebar/SidebarProjectSessions');

test('when every conversation sits under a worktree heading, "original" says 0 and adds no "no sessions" line', () => {
  const { container } = render(React.createElement(SidebarProjectSessions, {
    project: { ...REPOSITORY, sessionMeta: { total: 2, hasMore: false } } as unknown as Project,
    isExpanded: true,
    sessions: [],
    selectedSession: null,
    initialSessionsLoaded: true,
    hasMoreSessions: false,
    isLoadingMoreSessions: false,
    activeSessions: new Set<string>(),
    backgroundSessionIds: new Set<string>(),
    attentionSessionIds: new Set<string>(),
    currentTime: new Date('2026-11-17T10:00:00.000Z'),
    sessionRenameId: null,
    sessionRenameDraft: '',
    onRenameDraftChange: noop,
    onStartEditingSession: noop,
    onCancelEditingSession: noop,
    onSaveEditingSession: noop,
    onProjectSelect: noop,
    onSessionSelect: noop,
    onDeleteSession: noop,
    onArchiveSession: noop,
    onLoadMoreSessions: noop,
    onNewSession: noop,
    selectedSessionIds: null,
    onSetSessionSelection: noop,
    onToggleSessionSelected: noop,
    onCancelSessionSelection: noop,
    onDeleteSelectedSessions: noop,
    worktreeGroups: React.createElement('div', { 'data-groups': true }),
    movedSessionCount: 2,
    t,
  }));

  assert.equal(container.querySelector('[data-naru-worktree-original]')?.textContent?.replace(/\s+/g, ''), 'worktrees.original0');
  assert.equal(screen.queryByText('sessions.noSessions'), null);
  assert.ok(container.querySelector('[data-groups]'));
});
