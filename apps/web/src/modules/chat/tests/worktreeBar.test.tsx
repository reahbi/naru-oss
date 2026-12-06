import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import type { Project } from '@/shared/types';

/**
 * naru: the strip above a conversation working in a git worktree. Its button
 * asks Claude to merge rather than merging, and deleting the worktree takes a
 * second click.
 */

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options?.count !== undefined ? `${key}:${options.count}` : key),
  }),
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

const { default: WorktreeBar } = await import('@/modules/chat/WorktreeBar');

const project: Project = {
  projectId: 'wt', displayName: 'repo · 메뉴 개선', fullPath: '/work/repo-worktrees/wt-1',
  isGitRoot: true, worktreeOf: { projectId: 'repo', branch: 'wt/1' },
};

const BASE = {
  linked: true, worktreePath: project.fullPath, branch: 'wt/1', baseBranch: 'main',
  ahead: 0, behind: 0, uncommittedCount: 0, changedFileCount: 0, merged: false,
};
const respond = (data: Record<string, unknown>) =>
  status.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { ...BASE, ...data } }) });

const renderBar = (overrides: Partial<React.ComponentProps<typeof WorktreeBar>> = {}) => {
  const handlers = { onMerge: vi.fn(), onShowChanges: vi.fn(), onRemoved: vi.fn() };
  const view = render(<WorktreeBar project={project} label="메뉴 개선" isProcessing={false} {...handlers} {...overrides} />);
  return { ...view, ...handlers };
};

beforeEach(() => {
  status.mockReset();
  remove.mockReset();
});

test('work in the worktree offers the merge, which is only a request', async () => {
  respond({ ahead: 1, uncommittedCount: 2, changedFileCount: 3 });
  const { onMerge } = renderBar();

  await screen.findByText('worktree.changed:3');
  fireEvent.click(screen.getByRole('button', { name: 'worktree.merge' }));

  assert.equal(onMerge.mock.calls.length, 1);
  // Nothing was merged or removed by the strip itself.
  assert.equal(remove.mock.calls.length, 0);
  assert.equal(screen.queryByRole('button', { name: 'worktree.removeWorktree' }), null);
});

test('the merge waits for the turn that is changing files', async () => {
  respond({ ahead: 1, changedFileCount: 1 });
  renderBar({ isProcessing: true });

  await screen.findByText('worktree.changed:1');
  assert.equal((screen.getByRole('button', { name: 'worktree.merge' }) as HTMLButtonElement).disabled, true);
});

test('an untouched worktree has nothing to merge and can be deleted', async () => {
  respond({});
  renderBar();

  await screen.findByText('worktree.untouched');
  assert.equal((screen.getByRole('button', { name: 'worktree.merge' }) as HTMLButtonElement).disabled, true);
  assert.ok(screen.getByRole('button', { name: 'worktree.removeWorktree' }));
});

test('merged work swaps the merge button for deleting, behind a second click', async () => {
  respond({ merged: true });
  remove.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: {} }) });
  const { onRemoved } = renderBar();

  await screen.findByText('worktree.merged');
  assert.equal(screen.queryByRole('button', { name: 'worktree.merge' }), null);

  fireEvent.click(screen.getByRole('button', { name: 'worktree.removeWorktree' }));
  assert.equal(remove.mock.calls.length, 0);
  assert.ok(screen.getByText('worktree.removeConfirm'));

  fireEvent.click(screen.getByRole('button', { name: 'worktree.remove' }));
  await waitFor(() => assert.equal(onRemoved.mock.calls.length, 1));
  assert.deepEqual(remove.mock.calls[0], ['wt', '/work/repo-worktrees/wt-1', { deleteBranch: true }]);
});

test('"keep it" backs out without deleting anything', async () => {
  respond({ merged: true });
  renderBar();

  await screen.findByText('worktree.merged');
  fireEvent.click(screen.getByRole('button', { name: 'worktree.removeWorktree' }));
  fireEvent.click(screen.getByRole('button', { name: 'worktree.keep' }));

  assert.equal(remove.mock.calls.length, 0);
  assert.ok(screen.getByText('worktree.merged'));
});

test('a refused delete is said, and the worktree stays', async () => {
  respond({ merged: true });
  remove.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: { message: 'Worktree has 1 uncommitted change' } }) });
  const { onRemoved } = renderBar();

  await screen.findByText('worktree.merged');
  fireEvent.click(screen.getByRole('button', { name: 'worktree.removeWorktree' }));
  fireEvent.click(screen.getByRole('button', { name: 'worktree.remove' }));

  await screen.findByText('worktree.removeFailed');
  assert.equal(onRemoved.mock.calls.length, 0);
});

test('a project that turns out not to be a worktree shows no strip', async () => {
  status.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { ...BASE, linked: false } }) });
  const { container } = renderBar();

  await waitFor(() => {
    if (container.querySelector('[data-naru="worktree-bar"]')) throw new Error('the strip is still shown');
  });
  assert.equal(status.mock.calls.length, 1);
});

test('the end of a turn asks for the project list again, where the worktree\'s new name arrives', async () => {
  respond({ ahead: 1, changedFileCount: 1 });
  let refreshes = 0;
  const onChanged = () => { refreshes += 1; };
  window.addEventListener('naru:projects-changed', onChanged);
  try {
    const handlers = { onMerge: vi.fn(), onRemoved: vi.fn() };
    const view = render(<WorktreeBar project={project} label="메뉴 개선" isProcessing {...handlers} />);
    await screen.findByText('worktree.changed:1');
    assert.equal(refreshes, 0);

    view.rerender(<WorktreeBar project={project} label="메뉴 개선" isProcessing={false} {...handlers} />);
    await waitFor(() => { if (refreshes !== 1) throw new Error('no refresh yet'); });

    // Staying idle asks for nothing more.
    view.rerender(<WorktreeBar project={project} label="메뉴 개선" isProcessing={false} {...handlers} />);
    assert.equal(refreshes, 1);
  } finally {
    window.removeEventListener('naru:projects-changed', onChanged);
  }
});
