import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import type { Project } from '@/shared/types';

const listWorktrees = vi.fn();
const removeWorktree = vi.fn();
const listBranches = vi.fn();
const deleteBranch = vi.fn();
const deleteBranches = vi.fn();
const fetchRemotes = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    worktrees: {
      list: (...args: unknown[]) => listWorktrees(...args),
      remove: (...args: unknown[]) => removeWorktree(...args),
    },
    git: {
      branches: (...args: unknown[]) => listBranches(...args),
      deleteBranch: (...args: unknown[]) => deleteBranch(...args),
      deleteBranches: (...args: unknown[]) => deleteBranches(...args),
      fetch: (...args: unknown[]) => fetchRemotes(...args),
    },
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (options?.defaultValue && typeof options.defaultValue === 'string') {
        let text = options.defaultValue;
        for (const [k, v] of Object.entries(options)) {
          if (k !== 'defaultValue') {
            text = text.replace(`{{${k}}}`, String(v));
          }
        }
        return text;
      }
      return key;
    },
  }),
}));

const { default: WorktreeCleanupDialog, SingleWorktreeRemoveDialog } = await import('@/modules/sidebar/WorktreeCleanupDialog');

const PROJECT = {
  projectId: 'repo-1',
  displayName: 'mainbridge',
  fullPath: '/work/repo',
  isGitRoot: true,
} as unknown as Project;

beforeEach(() => {
  listWorktrees.mockReset();
  removeWorktree.mockReset();
  listBranches.mockReset();
  deleteBranch.mockReset();
  deleteBranches.mockReset();
  fetchRemotes.mockReset();

  listWorktrees.mockResolvedValue({
    ok: true,
    json: async () => ({
      success: true,
      data: {
        repositoryRoot: '/work/repo',
        baseBranch: 'main',
        worktrees: [
          {
            path: '/work/repo',
            branch: 'main',
            headSha: '1111',
            isMain: true,
            isCurrent: true,
            isLocked: false,
            isDetached: false,
            changedFileCount: 0,
            ahead: 0,
            behind: 0,
            lastCommitSubject: 'Main',
            lastCommitDate: null,
            linkedProjectId: 'repo-1',
            linkedProjectArchived: false,
          },
          {
            path: '/work/repo-worktrees/i18n',
            branch: 'i18n-en-ko',
            headSha: '2222',
            isMain: false,
            isCurrent: false,
            isLocked: false,
            isDetached: false,
            changedFileCount: 0,
            ahead: 1,
            behind: 0,
            lastCommitSubject: 'Translate',
            lastCommitDate: null,
            linkedProjectId: null,
            linkedProjectArchived: false,
          },
          {
            path: '/work/repo-worktrees/busy',
            branch: 'wt/busy',
            headSha: '3333',
            isMain: false,
            isCurrent: false,
            isLocked: false,
            isDetached: false,
            changedFileCount: 2,
            ahead: 0,
            behind: 0,
            lastCommitSubject: 'Running',
            lastCommitDate: null,
            linkedProjectId: null,
            linkedProjectArchived: false,
          },
        ],
      },
    }),
  });

  listBranches.mockResolvedValue({
    ok: true,
    json: async () => ({
      localBranches: ['main', 'i18n-en-ko', 'merged-old', 'wip-old'],
      remoteBranches: ['stale-remote'],
      branchDetails: [
        { name: 'main', isCurrent: true, isMerged: false, worktreePath: null, lastCommitDate: null, lastCommitSubject: 'Main' },
        { name: 'i18n-en-ko', isCurrent: false, isMerged: false, worktreePath: '/work/repo-worktrees/i18n', lastCommitDate: null, lastCommitSubject: 'Translate' },
        { name: 'merged-old', isCurrent: false, isMerged: true, worktreePath: null, lastCommitDate: null, lastCommitSubject: 'Merged change' },
        { name: 'wip-old', isCurrent: false, isMerged: false, worktreePath: null, lastCommitDate: null, lastCommitSubject: 'Unmerged idea' },
      ],
    }),
  });

  removeWorktree.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: {} }) });
  deleteBranch.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
  deleteBranches.mockResolvedValue({ ok: true, json: async () => ({ success: true, deleted: ['merged-old'], failed: [] }) });
  fetchRemotes.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
});

test('WorktreeCleanupDialog lists open worktrees and remaining branches, locks busy ones, and bulk-cleans merged branches', async () => {
  render(
    React.createElement(WorktreeCleanupDialog, {
      project: PROJECT,
      busyWorktreePaths: new Set(['/work/repo-worktrees/busy']),
      onClose: () => {},
    }),
  );

  // Linked worktrees appear, and the busy one is locked ("Working").
  await screen.findByText('wt/busy');
  assert.ok(screen.getByText('Working'));

  // The branch attached to a worktree tells the user to remove the worktree first.
  assert.ok(screen.getByText('Remove worktree first'));

  // Bulk cleanup button removes merged-only branches.
  fireEvent.click(screen.getByRole('button', { name: /Clean 1 merged/i }));
  fireEvent.click(document.querySelector('[data-naru="cleanup-merged-bulk-confirm"]') as HTMLElement);

  await waitFor(() => {
    assert.deepEqual(deleteBranches.mock.calls, [['repo-1', ['merged-old'], false]]);
  });
});

test('WorktreeCleanupDialog confirms unmerged branch deletion with force=true', async () => {
  render(
    React.createElement(WorktreeCleanupDialog, {
      project: PROJECT,
      onClose: () => {},
    }),
  );

  await screen.findByText('wip-old');
  const wipRow = document.querySelector('[data-naru-cleanup-branch="wip-old"]') as HTMLElement;
  fireEvent.click(wipRow.querySelector('[data-naru="cleanup-delete-branch"]') as HTMLElement);
  fireEvent.click(wipRow.querySelector('[data-naru="cleanup-delete-branch-confirm"]') as HTMLElement);

  await waitFor(() => {
    assert.deepEqual(deleteBranch.mock.calls, [['repo-1', 'wip-old', true]]);
  });
});

test('SingleWorktreeRemoveDialog deletes the single-session worktree with optional branch deletion', async () => {
  const onClose = vi.fn();
  render(
    React.createElement(SingleWorktreeRemoveDialog, {
      target: {
        repository: PROJECT,
        place: { name: 'i18n', path: '/work/repo-worktrees/i18n', branch: 'i18n-en-ko' },
      },
      onClose,
    }),
  );

  const checkbox = document.querySelector('[data-naru="single-worktree-remove-branch"]') as HTMLInputElement;
  assert.ok(checkbox);
  assert.equal(checkbox.checked, false);
  fireEvent.click(checkbox);
  fireEvent.click(document.querySelector('[data-naru="single-worktree-remove-yes"]') as HTMLElement);

  await waitFor(() => {
    assert.deepEqual(removeWorktree.mock.calls, [['repo-1', '/work/repo-worktrees/i18n', { force: true, deleteBranch: true }]]);
    assert.equal(onClose.mock.calls.length, 1);
  });
});
