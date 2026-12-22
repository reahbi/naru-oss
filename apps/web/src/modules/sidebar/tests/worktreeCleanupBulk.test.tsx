import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import type { Project, WorktreeInfo } from '@/shared/types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, opts?: { defaultValue?: string; count?: number }) => {
      const base = opts?.defaultValue ?? _key;
      return typeof opts?.count === 'number' ? base.replace('{{count}}', String(opts.count)) : base;
    },
  }),
}));

const listWorktreesMock = vi.fn();
const removeWorktreeMock = vi.fn();
const branchesMock = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    worktrees: {
      list: (...args: unknown[]) => listWorktreesMock(...args),
      remove: (...args: unknown[]) => removeWorktreeMock(...args),
    },
    git: {
      branches: (...args: unknown[]) => branchesMock(...args),
      deleteBranch: vi.fn(),
      deleteBranches: vi.fn(),
      fetch: vi.fn(),
    },
  },
}));

const { default: WorktreeCleanupDialog } = await import('@/modules/sidebar/WorktreeCleanupDialog');

const repo: Project = { projectId: 'repo', displayName: 'repo', fullPath: '/work/repo', isGitRoot: true };

function wt(overrides: Partial<WorktreeInfo>): WorktreeInfo {
  return {
    path: '/work/repo-worktrees/wt-1',
    branch: 'wt/1',
    headSha: 'abc',
    isMain: false,
    isCurrent: false,
    isDetached: false,
    isLocked: false,
    isPrunable: false,
    changedFileCount: 0,
    ahead: 0,
    behind: 0,
    lastCommitSubject: null,
    lastCommitDate: null,
    linkedProjectId: null,
    linkedProjectArchived: false,
    ...overrides,
  };
}

afterEach(() => {
  listWorktreesMock.mockReset();
  removeWorktreeMock.mockReset();
  branchesMock.mockReset();
});

test('bulk clean only targets non-detached, unlocked, live, idle, zero-change worktrees and skips unsafe ones', async () => {
  const safeClean = wt({ path: '/work/repo-worktrees/clean-1', branch: 'wt/clean-1' });
  const detached = wt({ path: '/work/repo-worktrees/detached', branch: null, isDetached: true });
  const locked = wt({ path: '/work/repo-worktrees/locked', branch: 'wt/locked', isLocked: true });
  const prunable = wt({ path: '/work/repo-worktrees/gone', branch: 'wt/gone', isPrunable: true });
  const dirty = wt({ path: '/work/repo-worktrees/dirty', branch: 'wt/dirty', changedFileCount: 2 });
  const unmerged = wt({ path: '/work/repo-worktrees/ahead', branch: 'wt/ahead', ahead: 1 });
  const busy = wt({ path: '/work/repo-worktrees/busy', branch: 'wt/busy' });

  listWorktreesMock.mockResolvedValue({
    ok: true,
    json: async () => ({
      success: true,
      data: {
        repositoryRoot: '/work/repo',
        baseBranch: 'main',
        worktrees: [
          wt({ path: '/work/repo', branch: 'main', isMain: true }),
          safeClean,
          detached,
          locked,
          prunable,
          dirty,
          unmerged,
          busy,
        ],
      },
    }),
  });
  branchesMock.mockResolvedValue({
    ok: true,
    json: async () => ({ branchDetails: [] }),
  });
  removeWorktreeMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

  const view = render(
    <WorktreeCleanupDialog
      project={repo}
      busyWorktreePaths={new Set([busy.path])}
      onClose={() => {}}
    />,
  );

  const bulkButton = await screen.findByText('Clean 1 clean');
  fireEvent.click(bulkButton);
  const confirmButton = await screen.findByText('Clean up');
  fireEvent.click(confirmButton);

  await waitFor(() => {
    assert.equal(removeWorktreeMock.mock.calls.length, 1);
  });
  assert.deepEqual(removeWorktreeMock.mock.calls[0], [
    'repo',
    safeClean.path,
    { force: true, deleteBranch: true },
  ]);
  view.unmount();
});

test('bulk clean button is hidden when repository baseBranch is detached (null)', async () => {
  listWorktreesMock.mockResolvedValue({
    ok: true,
    json: async () => ({
      success: true,
      data: {
        repositoryRoot: '/work/repo',
        baseBranch: null,
        worktrees: [
          wt({ path: '/work/repo', branch: null, isMain: true, isDetached: true }),
          wt({ path: '/work/repo-worktrees/clean-1', branch: 'wt/clean-1' }),
        ],
      },
    }),
  });
  branchesMock.mockResolvedValue({
    ok: true,
    json: async () => ({ branchDetails: [] }),
  });

  const view = render(
    <WorktreeCleanupDialog
      project={repo}
      onClose={() => {}}
    />,
  );

  await screen.findByText('wt/clean-1');
  assert.equal(screen.queryByText(/Clean \d+ clean/), null, 'detached main checkout must never allow bulk delete');
  view.unmount();
});
