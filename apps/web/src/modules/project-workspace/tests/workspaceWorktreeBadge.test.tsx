import assert from 'node:assert/strict';

import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import type { Project, ProjectSession } from '@/shared/types';

/**
 * naru: the chat header names the git worktree a session is working in, beside
 * the project name, and says nothing when the session is in its project folder.
 */

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) => (options?.name ? `${key}:${options.name}:${options.branch}` : key),
  }),
}));
vi.mock('@/modules/plugins', () => ({ usePlugins: () => ({ plugins: [] }) }));
vi.mock('@/shared/ui', () => ({ LLMProviderLogo: () => null }));

const busy = { ids: new Set<string>() };
vi.mock('@/shared/context/SessionProtectionContext', () => ({ useBusySessionIdSet: () => busy.ids }));

const sessionWorkspace = vi.fn();
vi.mock('@/shared/api', () => ({ api: { providers: { sessionWorkspace: (id: string) => sessionWorkspace(id) } } }));

const { default: WorkspaceTitle } = await import('@/modules/project-workspace/WorkspaceTitle');

const project: Project = {
  projectId: 'p', path: '/repo', fullPath: '/repo', displayName: 'repo', isStarred: false,
  sessions: [], sessionMeta: { hasMore: false, total: 0 },
};
const session: ProjectSession = { id: 's1', summary: 'Title', __provider: 'claude', __projectId: 'p', lastActivity: 't1' };

const respond = (data: unknown) => sessionWorkspace.mockResolvedValue({ ok: true, json: async () => ({ success: true, data }) });

const renderTitle = (selectedSession: ProjectSession = session) => render(
  <WorkspaceTitle activeTab="chat" selectedProject={project} selectedSession={selectedSession}
    shouldShowTasksTab={false} onRenameSession={async () => true} />,
);

beforeEach(() => {
  sessionWorkspace.mockReset();
  busy.ids = new Set();
});

test('shows the worktree name with its branch in the hint', async () => {
  respond({ cwd: '/repo/.claude/worktrees/feature', branch: 'naru/feature', worktree: { name: 'feature', path: '/repo/.claude/worktrees/feature', exists: true } });
  renderTitle();
  const badge = await screen.findByText('feature');
  assert.equal(sessionWorkspace.mock.calls[0][0], 's1');
  assert.equal(badge.closest('[data-naru="session-worktree"]')?.getAttribute('title'), 'mainContent.worktreeBadgeHint:feature:naru/feature');
});

test('a removed worktree is struck through', async () => {
  respond({ cwd: '/x', branch: 'naru/old', worktree: { name: 'old', path: '/x', exists: false } });
  renderTitle();
  const badge = await screen.findByText('old');
  assert.ok(badge.className.includes('line-through'));
});

test('no badge in the project folder', async () => {
  respond({ cwd: '/repo', branch: 'main', worktree: null });
  const { container } = renderTitle();
  await waitFor(() => assert.equal(sessionWorkspace.mock.calls.length, 1));
  assert.equal(container.querySelector('[data-naru="session-worktree"]'), null);
});

test('new activity rechecks, so a move into a worktree shows up', async () => {
  respond({ cwd: '/repo', branch: 'main', worktree: null });
  const { rerender } = renderTitle();
  await waitFor(() => assert.equal(sessionWorkspace.mock.calls.length, 1));
  respond({ cwd: '/w', branch: 'b', worktree: { name: 'moved', path: '/w', exists: true } });
  rerender(
    <WorkspaceTitle activeTab="chat" selectedProject={project} selectedSession={{ ...session, lastActivity: 't2' }}
      shouldShowTasksTab={false} onRenameSession={async () => true} />,
  );
  await screen.findByText('moved');
  assert.equal(sessionWorkspace.mock.calls.length, 2);
});

test('while a turn runs, the header keeps rechecking until the move shows up', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    busy.ids = new Set(['s1']);
    respond({ cwd: '/repo', branch: 'main', worktree: null });
    renderTitle();
    await waitFor(() => assert.equal(sessionWorkspace.mock.calls.length, 1));
    respond({ cwd: '/w', branch: 'b', worktree: { name: 'mid-turn', path: '/w', exists: true } });
    await vi.advanceTimersByTimeAsync(5000);
    await screen.findByText('mid-turn');
    assert.equal(sessionWorkspace.mock.calls.length, 2);
  } finally {
    vi.useRealTimers();
  }
});

test('an idle session is not polled', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    respond({ cwd: '/repo', branch: 'main', worktree: null });
    renderTitle();
    await waitFor(() => assert.equal(sessionWorkspace.mock.calls.length, 1));
    await vi.advanceTimersByTimeAsync(20000);
    assert.equal(sessionWorkspace.mock.calls.length, 1);
  } finally {
    vi.useRealTimers();
  }
});

test('the worktree reads as a tinted chip, and its own branch wins in the hint', async () => {
  respond({ cwd: '/repo', branch: 'main', worktree: { name: 'vector', path: '/repo-vector', exists: true, branch: 'codex/vector' } });
  renderTitle();
  const chip = (await screen.findByText('vector')).closest('[data-naru="session-worktree"]');
  assert.ok(chip?.className.includes('bg-primary/10') && chip.className.includes('text-primary'));
  assert.equal(chip?.getAttribute('title'), 'mainContent.worktreeBadgeHint:vector:codex/vector');
});

test('the original of a repository with worktrees says so; a plain folder says nothing', async () => {
  respond({ cwd: '/repo', branch: 'main', worktree: null, inOriginal: true });
  const view = renderTitle();
  await waitFor(() => assert.ok(document.querySelector('[data-naru="session-original"]')));
  assert.ok(document.querySelector('[data-naru="session-original"]')?.textContent?.includes('mainContent.originalBadge'));
  view.unmount();

  respond({ cwd: '/repo', branch: 'main', worktree: null });
  renderTitle();
  await waitFor(() => assert.equal(sessionWorkspace.mock.calls.length, 2));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(document.querySelector('[data-naru="session-original"]'), null);
  assert.equal(document.querySelector('[data-naru="session-worktree"]'), null);
});
