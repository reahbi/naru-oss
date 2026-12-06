import assert from 'node:assert/strict';
import test from 'node:test';

import { forkSessionToWorktree } from '@/modules/worktrees/services/worktree-fork-session.service.js';
import type { RemoveWorktreeInput, StartWorktreeInput } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

const WORKTREE = {
  worktreePath: '/home/user/repo-worktrees/wt-1',
  branch: 'wt/1',
  createdBranch: true,
  project: {
    projectId: 'worktree-project',
    path: '/home/user/repo-worktrees/wt-1',
    fullPath: '/home/user/repo-worktrees/wt-1',
    displayName: 'repo · 메뉴 개선',
    isStarred: false,
    sessions: [] as [],
    sessionMeta: { hasMore: false as const, total: 0 as const },
  },
};

function createDependencies(options: { forkFails?: boolean; session?: { projectPath: string | null; name: string | null } | null } = {}) {
  const started: StartWorktreeInput[] = [];
  const removed: RemoveWorktreeInput[] = [];
  const forked: Array<{ sessionId: string; projectPath: string }> = [];
  return {
    started,
    removed,
    forked,
    dependencies: {
      sessions: {
        getSession: () => (options.session === undefined ? { projectPath: '/home/user/repo', name: '메뉴 개선' } : options.session),
        forkSession: async (sessionId: string, forkOptions: { projectPath: string }) => {
          forked.push({ sessionId, projectPath: forkOptions.projectPath });
          if (options.forkFails) throw new AppError('no transcript yet', { code: 'FORK_SOURCE_NOT_READY', statusCode: 409 });
          return { sessionId: 'copy', sessionName: '메뉴 개선 (fork)' };
        },
      },
      start: async (input: StartWorktreeInput) => {
        started.push(input);
        return WORKTREE;
      },
      removeWorktree: async (input: RemoveWorktreeInput) => {
        removed.push(input);
        return { removedPath: input.worktreePath, branch: 'wt/1', branchDeleted: true, archivedProjectId: null, archivalError: null };
      },
    },
  };
}

test('the copy is registered in a worktree named after the conversation', async () => {
  const { dependencies, forked, removed, started } = createDependencies();

  const result = await forkSessionToWorktree({ sessionId: 'source' }, dependencies);

  assert.deepEqual(started, [{ projectPath: '/home/user/repo', label: '메뉴 개선' }]);
  assert.deepEqual(forked, [{ sessionId: 'source', projectPath: '/home/user/repo-worktrees/wt-1' }]);
  assert.equal(result.sessionId, 'copy');
  assert.equal(result.projectId, 'worktree-project');
  assert.deepEqual(removed, []);
});

test('a worktree whose copy failed is removed again', async () => {
  const { dependencies, removed } = createDependencies({ forkFails: true });

  await assert.rejects(
    forkSessionToWorktree({ sessionId: 'source' }, dependencies),
    (error) => error instanceof AppError && error.code === 'FORK_SOURCE_NOT_READY',
  );
  assert.deepEqual(removed, [{
    projectPath: '/home/user/repo',
    worktreePath: '/home/user/repo-worktrees/wt-1',
    force: true,
    deleteBranch: true,
  }]);
});

test('an unknown conversation makes no worktree', async () => {
  const { dependencies, started } = createDependencies({ session: null });

  await assert.rejects(
    forkSessionToWorktree({ sessionId: 'missing' }, dependencies),
    (error) => error instanceof AppError && error.code === 'SESSION_NOT_FOUND',
  );
  assert.deepEqual(started, []);
});
