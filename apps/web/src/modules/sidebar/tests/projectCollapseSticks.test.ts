import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { beforeEach, test, vi } from 'vitest';

import type { Project } from '@/shared/types';

/**
 * naru: closing a project in the sidebar takes one click and stays closed.
 * The auto-expand that reveals a newly selected project's sessions ran again
 * every time the selection came back to that project, so moving to another tab
 * and back re-opened the long session list the user had just collapsed — it
 * looked like the close needed a second click after the focus moved.
 */

vi.mock('@/shared/api', () => ({
  api: {
    archivedProjects: () => Promise.resolve({ ok: true, json: async () => ({ data: { projects: [] } }) }),
    getArchivedSessions: () => Promise.resolve({ ok: true, json: async () => ({ data: { sessions: [] } }) }),
    recentConversations: () => Promise.resolve({ ok: true, json: async () => ({ data: { conversations: [] } }) }),
  },
}));

const { useSidebarController } = await import('@/modules/sidebar/hooks/useSidebarController');

const t = ((key: string) => key) as unknown as TFunction;

const buildProject = (projectId: string): Project => ({
  projectId,
  path: `/${projectId}`,
  fullPath: `/${projectId}`,
  displayName: projectId,
  isStarred: false,
  sessions: [{ id: `${projectId}-s0`, __provider: 'claude' as const }],
  sessionMeta: { hasMore: false, total: 1 },
});

const PROJECTS = [buildProject('project-1'), buildProject('project-2')];

const renderController = (keepProjectsExpanded: boolean) => renderHook(
  ({ selectedProject }: { selectedProject: Project | null }) => useSidebarController({
    projects: PROJECTS,
    selectedProject,
    selectedSession: null,
    activeSessions: new Set<string>(),
    backgroundSessionIds: new Set<string>(),
    isLoading: false,
    isMobile: false,
    t,
    onRefresh: vi.fn(),
    onProjectSelect: vi.fn(),
    onSessionSelect: vi.fn(),
    setCurrentProject: vi.fn(),
    setSidebarVisible: vi.fn(),
    sidebarVisible: true,
    keepProjectsExpanded,
  }),
  { initialProps: { selectedProject: PROJECTS[0] as Project | null } },
);

beforeEach(() => {
  localStorage.clear();
});

for (const keepProjectsExpanded of [false, true]) {
  const mode = keepProjectsExpanded ? 'several projects open' : 'one project open';

  test(`a project closed by hand stays closed when the selection returns to it (${mode})`, () => {
    const { result, rerender } = renderController(keepProjectsExpanded);
    assert.equal(result.current.isProjectExpanded('project-1'), true);

    act(() => result.current.toggleProject('project-1'));
    assert.equal(result.current.isProjectExpanded('project-1'), false);

    // Work in another project's tab, then come back to the first one.
    rerender({ selectedProject: PROJECTS[1] });
    rerender({ selectedProject: PROJECTS[0] });
    assert.equal(result.current.isProjectExpanded('project-1'), false);
  });

  test(`opening it again forgets the close (${mode})`, () => {
    const { result, rerender } = renderController(keepProjectsExpanded);

    act(() => result.current.toggleProject('project-1'));
    act(() => result.current.toggleProject('project-1'));
    assert.equal(result.current.isProjectExpanded('project-1'), true);

    rerender({ selectedProject: PROJECTS[1] });
    rerender({ selectedProject: PROJECTS[0] });
    assert.equal(result.current.isProjectExpanded('project-1'), true);
  });

  test(`the close survives a restart (${mode})`, () => {
    const first = renderController(keepProjectsExpanded);
    act(() => first.result.current.toggleProject('project-1'));
    assert.equal(first.result.current.isProjectExpanded('project-1'), false);
    first.unmount();

    // A new sidebar, as after reopening the app: the close is read back from
    // browser-local storage, so switching tabs does not re-open the project.
    const { result, rerender } = renderController(keepProjectsExpanded);
    rerender({ selectedProject: PROJECTS[1] });
    rerender({ selectedProject: PROJECTS[0] });
    assert.equal(result.current.isProjectExpanded('project-1'), false);
  });

  test(`a project the user never closed still opens with its selection (${mode})`, () => {
    const { result, rerender } = renderController(keepProjectsExpanded);

    rerender({ selectedProject: PROJECTS[1] });
    assert.equal(result.current.isProjectExpanded('project-2'), true);
  });
}
