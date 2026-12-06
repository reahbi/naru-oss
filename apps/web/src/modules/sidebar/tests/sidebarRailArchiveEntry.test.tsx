import assert from 'node:assert/strict';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { ArchivedSessionListItem, Project, SidebarProjectListProps, SidebarSearchMode } from '@/shared/types';
import { RAIL_ALL } from '@/modules/sidebar/utils/projectRail';

vi.mock('@/modules/schedules/useRefreshOnTurnEnd', () => ({
  useRefreshSchedulesWhenTurnsEnd: () => {},
}));

vi.mock('@/modules/schedules/SchedulesButton', () => ({
  default: () => null,
}));

vi.mock('@/modules/sidebar/ComputerSwitcher', () => ({
  default: () => null,
}));

vi.mock('@/modules/sidebar/SidebarFooter', () => ({
  default: () => null,
}));

vi.mock('@/modules/sidebar/SidebarProjectList', () => ({
  default: ({ filteredProjects }: { filteredProjects: Project[] }) => (
    <div data-testid="mock-project-list">
      {filteredProjects.map((project) => project.projectId).join(',')}
    </div>
  ),
}));

vi.mock('@/shared/context/UiStyleContext', () => ({
  useScenes: () => ({ wordmark: 'plain' }),
  useThemeArt: () => ({ character: 'ink' }),
  useThemeIcon: () => null,
}));

vi.mock('@/shared/shortcuts', () => ({
  useShortcutLabel: () => null,
}));

import SidebarContent from '@/modules/sidebar/SidebarContent';

const t = ((key: string, ...rest: unknown[]) => {
  const defaultString = rest.find((value): value is string => typeof value === 'string');
  const options = rest.find((value): value is { defaultValue?: string; count?: number } => typeof value === 'object' && value !== null);
  const template = options?.defaultValue ?? defaultString ?? key;
  return template.replace('{{count}}', String(options?.count ?? ''));
}) as unknown as TFunction;

const NOW = new Date('2026-12-04T10:00:00.000Z');

const makeProject = (projectId: string, extra: Partial<Project> = {}): Project => ({
  projectId,
  displayName: projectId,
  fullPath: `/work/${projectId}`,
  isStarred: false,
  sessions: [],
  sessionMeta: { hasMore: false, total: 0, archivedTotal: 1 },
  ...extra,
}) as Project;

const makeArchivedSession = (sessionId: string, projectId: string, title: string): ArchivedSessionListItem => ({
  sessionId,
  provider: 'claude',
  projectId,
  projectPath: `/work/${projectId}`,
  projectDisplayName: projectId,
  sessionTitle: title,
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-01T09:00:00.000Z',
  lastActivity: '2026-12-01T09:00:00.000Z',
  isProjectArchived: false,
});

const PROJECTS: Project[] = [
  makeProject('mainbridge'),
  makeProject('bookshop'),
  makeProject('remote:pc-2:tools', { displayName: 'tools', computerId: 'pc-2', computerName: 'Work PC' }),
];

const ARCHIVED_SESSIONS: ArchivedSessionListItem[] = [
  makeArchivedSession('arch-mb-1', 'mainbridge', 'mainbridge archived task'),
  makeArchivedSession('arch-bs-1', 'bookshop', 'bookshop archived task'),
];

function Harness({
  isMobile = false,
  selectedProject = null,
  selectedSession = null,
}: {
  isMobile?: boolean;
  selectedProject?: Project | null;
  selectedSession?: SidebarProjectListProps['selectedSession'];
}) {
  const [searchMode, setSearchMode] = useState<SidebarSearchMode>('projects');
  const [searchFilter, setSearchFilter] = useState('');

  const projectListProps = {
    projects: PROJECTS,
    filteredProjects: PROJECTS,
    selectedProject,
    selectedSession,
    isLoading: false,
    searchFilter,
    isProjectExpanded: () => true,
    deletingProjects: new Set<string>(),
    isProjectStarred: () => false,
    activeRename: null,
    initialSessionsLoaded: new Set<string>(),
    loadingMoreProjects: new Set<string>(),
    currentTime: NOW,
    tasksEnabled: false,
    mcpServerStatus: null,
    onRenameDraftChange: () => {},
    onToggleProject: () => {},
    onProjectSelect: () => {},
    onToggleStarProject: () => {},
    onStartEditingProject: () => {},
    onCancelEditingProject: () => {},
    onSaveProjectName: () => {},
    onDeleteProject: () => {},
    onSessionSelect: () => {},
    onDeleteSession: () => {},
    onArchiveSession: () => {},
    onForkSession: () => {},
    onLoadMoreSessions: () => {},
    activeSessions: new Set<string>(),
    backgroundSessionIds: new Set<string>(),
    attentionSessionIds: new Set<string>(),
    onNewSession: () => {},
    onStartEditingSession: () => {},
    onCancelEditingSession: () => {},
    onSaveEditingSession: () => {},
    sessionSelection: null,
    onSetSessionSelection: () => {},
    onToggleSessionSelected: () => {},
    onCancelSessionSelection: () => {},
    onDeleteSelectedSessions: () => {},
    t,
  } as unknown as SidebarProjectListProps;

  return (
    <SidebarContent
      isPWA={false}
      isMobile={isMobile}
      isLoading={false}
      projects={PROJECTS}
      runningSessionsCount={0}
      archivedProjects={[]}
      archivedSessions={ARCHIVED_SESSIONS}
      archivedSessionsCount={ARCHIVED_SESSIONS.length}
      isArchivedSessionsLoading={false}
      recentConversations={[]}
      recentConversationsTotal={0}
      recentConversationsHasMore={false}
      isRecentConversationsLoading={false}
      isLoadingMoreRecentConversations={false}
      recentConversationsError={false}
      searchFilter={searchFilter}
      onSearchFilterChange={setSearchFilter}
      onClearSearchFilter={() => setSearchFilter('')}
      searchMode={searchMode}
      onSearchModeChange={setSearchMode}
      conversationResults={null}
      isSearching={false}
      searchProgress={null}
      onRestoreArchivedProject={() => {}}
      onLoadMoreRecentConversations={() => {}}
      onRetryRecentConversations={() => {}}
      onArchivedSessionClick={() => {}}
      onRestoreArchivedSession={() => {}}
      onDeleteArchivedSession={() => {}}
      onConversationResultClick={() => {}}
      onRefresh={() => {}}
      isRefreshing={false}
      onCreateProject={() => {}}
      onCollapseSidebar={() => {}}
      updateAvailable={false}
      restartRequired={false}
      releaseInfo={null}
      latestVersion={null}
      onShowVersionModal={() => {}}
      projectListProps={projectListProps}
      computerStatus={{
        sessionsRunning: [],
        sessionsAwaitingApproval: [],
        sessionsFinishedUnread: [],
        pendingApprovals: 0,
        runningSessions: 0,
        markRead: () => {},
      }}
      t={t}
    />
  );
}

const archiveGroupKeys = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-naru-archive-group]')].map((el) => el.getAttribute('data-naru-archive-group'));

const clickArchiveTab = () => {
  const buttons = screen.getAllByRole('button', { name: 'Archive only' });
  fireEvent.click(buttons[0]);
};

const clickProjectsTab = () => {
  const buttons = screen.getAllByRole('button', { name: 'search.modeProjects' });
  fireEvent.click(buttons[0]);
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

test('selecting a project in the left rail without clicking a session opens that project archive immediately', async () => {
  const { container } = render(<Harness />);

  await act(async () => {
    fireEvent.click(container.querySelector('[data-naru-rail="bookshop"]')!);
  });
  assert.equal(screen.getByTestId('mock-project-list').textContent, 'bookshop');

  await act(async () => {
    clickArchiveTab();
  });

  assert.deepEqual(archiveGroupKeys(container), ['bookshop']);
  assert.ok(screen.getByText('bookshop archived task'));
  assert.equal(screen.queryByText('mainbridge archived task'), null);
  assert.ok(container.querySelector('[data-naru-archive-all]'));
});

test('selecting another project in the left rail while a different session is open opens the rail project archive', async () => {
  const { container } = render(
    <Harness
      selectedProject={PROJECTS[0]}
      selectedSession={{ id: 's-mb-1', __provider: 'claude' } as SidebarProjectListProps['selectedSession']}
    />,
  );

  await act(async () => {
    fireEvent.click(container.querySelector('[data-naru-rail="bookshop"]')!);
  });

  await act(async () => {
    clickArchiveTab();
  });

  assert.deepEqual(archiveGroupKeys(container), ['bookshop']);
  assert.ok(screen.getByText('bookshop archived task'));
  assert.equal(screen.queryByText('mainbridge archived task'), null);

  // Clearing focus shows all projects; leaving and re-entering Archive follows the rail again.
  await act(async () => {
    fireEvent.click(container.querySelector('[data-naru-archive-all]')!);
  });
  assert.deepEqual(archiveGroupKeys(container), ['mainbridge', 'bookshop']);

  await act(async () => {
    clickProjectsTab();
  });
  await act(async () => {
    clickArchiveTab();
  });
  assert.deepEqual(archiveGroupKeys(container), ['bookshop']);
});

test('selecting All or a remote project in the left rail opens the full local archive', async () => {
  const { container } = render(
    <Harness
      selectedProject={PROJECTS[0]}
      selectedSession={{ id: 's-mb-1', __provider: 'claude' } as SidebarProjectListProps['selectedSession']}
    />,
  );

  await act(async () => {
    fireEvent.click(container.querySelector(`[data-naru-rail="${RAIL_ALL}"]`)!);
  });
  await act(async () => {
    clickArchiveTab();
  });
  assert.deepEqual(archiveGroupKeys(container), ['mainbridge', 'bookshop']);
  assert.equal(container.querySelector('[data-naru-archive-all]'), null);

  await act(async () => {
    clickProjectsTab();
  });
  await act(async () => {
    fireEvent.click(container.querySelector('[data-naru-rail="remote:pc-2:tools"]')!);
  });
  await act(async () => {
    clickArchiveTab();
  });
  assert.deepEqual(archiveGroupKeys(container), ['mainbridge', 'bookshop']);
  assert.equal(container.querySelector('[data-naru-archive-all]'), null);
});

test('mobile without the project rail still focuses the open session project in archive', async () => {
  const { container } = render(
    <Harness
      isMobile
      selectedProject={PROJECTS[1]}
      selectedSession={{ id: 's-bs-1', __provider: 'claude' } as SidebarProjectListProps['selectedSession']}
    />,
  );

  await act(async () => {
    clickArchiveTab();
  });

  assert.deepEqual(archiveGroupKeys(container), ['bookshop']);
  assert.ok(screen.getByText('bookshop archived task'));
});
