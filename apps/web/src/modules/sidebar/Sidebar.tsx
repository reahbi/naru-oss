import { memo, useCallback, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useDeviceSettings } from '@/shared/hooks/useDeviceSettings';
import { useVersionCheck } from '@/shared/hooks/useVersionCheck';
import { useUiPreferences, useSetUiPreference } from '@/shared/context/UiPreferencesContext';
import { useSidebarController } from '@/modules/sidebar/hooks/useSidebarController';
import { useComputerStatus } from '@/modules/sidebar/hooks/useComputerStatus';
import { useAltWheelFinishedSwitch } from '@/modules/sidebar/hooks/useAltWheelFinishedSwitch';
import { useCtrlWheelProjectSwitch } from '@/modules/sidebar/hooks/useCtrlWheelProjectSwitch';
import { useSidebarShortcuts } from '@/modules/sidebar/hooks/useSidebarShortcuts';
import { useTaskMaster, useTasksSettings } from '@/modules/task-master';
import { usePaletteOps } from '@/modules/command-palette';
import { useBackgroundSessionIdSet, useBusySessionIdSet } from '@/shared/context/SessionProtectionContext';
import type { LLMProvider, LoadingProgress, MCPServerStatus, Project, ProjectSession, SidebarProjectListProps } from '@/shared/types';
import SidebarCollapsed from '@/modules/sidebar/SidebarCollapsed';
import SidebarContent from '@/modules/sidebar/SidebarContent';
import SidebarModals from '@/modules/sidebar/SidebarModals';
import SidebarUndoToast from '@/modules/sidebar/SidebarUndoToast';
import { SidebarCommandsContext } from '@/modules/sidebar/sidebarCommands';
import { OPEN_NEW_PROJECT_EVENT } from '@/shared/naruEvents';

type SidebarProps = {
  projects: Project[];
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  attentionSessionIds: ReadonlySet<string>;
  onProjectSelect: (project: Project) => void;
  onSessionSelect: (session: ProjectSession) => void;
  onNewSession: (project: Project) => void;
  /** `archived`: the session went to the archive rather than away (naru: the project's archive count grows). */
  onSessionDelete?: (sessionId: string, options?: { archived?: boolean }) => void;
  onLoadMoreSessions?: (projectId: string) => Promise<void> | void;
  // `projectId` is the DB identifier; the sidebar hands it back to the parent
  // when the delete flow completes.
  onProjectDelete?: (projectId: string) => void;
  /** naru: the wordmark's click — back to the first screen. */
  onGoHome?: () => void;
  isLoading: boolean;
  loadingProgress: LoadingProgress | null;
  onRefresh: () => Promise<void> | void;
  showSettings: boolean;
  settingsInitialTab: string;
  onCloseSettings: () => void;
  isMobile: boolean;
};

type TaskMasterSidebarContext = {
  setCurrentProject: (project: Project) => void;
  mcpServerStatus: MCPServerStatus;
};

/** Exported through the sidebar barrel; the project-workspace module renders it as the app's project and session navigation panel. */
function Sidebar({
  projects,
  selectedProject,
  selectedSession,
  attentionSessionIds,
  onProjectSelect,
  onSessionSelect,
  onNewSession,
  onSessionDelete,
  onLoadMoreSessions,
  onProjectDelete,
  onGoHome,
  isLoading,
  loadingProgress,
  onRefresh,
  showSettings,
  settingsInitialTab,
  onCloseSettings,
  isMobile,
}: SidebarProps) {
  const { t } = useTranslation(['sidebar', 'common']);
  const { isPWA } = useDeviceSettings({ trackMobile: false });
  const { updateAvailable, restartRequired, latestVersion, currentVersion, releaseInfo, installMode } = useVersionCheck(
    'siteboon',
    'claudecodeui',
  );
  const preferences = useUiPreferences();
  const setPreference = useSetUiPreference();
  const { sidebarVisible } = preferences;
  const { setCurrentProject, mcpServerStatus } = useTaskMaster() as TaskMasterSidebarContext;
  const { tasksEnabled } = useTasksSettings();
  const paletteOps = usePaletteOps();
  // Only membership is rendered here, so subscribing to the full activity map
  // would re-render the whole tree on every provider status frame.
  const activeSessions = useBusySessionIdSet();
  const backgroundSessionIds = useBackgroundSessionIdSet();

  const {
    isSidebarCollapsed,
    isProjectExpanded,
    activeRename,
    showNewProject,
    initialSessionsLoaded,
    currentTime,
    isRefreshing,
    searchFilter,
    searchMode,
    setSearchMode,
    conversationResults,
    isSearching,
    searchError,
    searchProgress,
    retrySearch,
    setSearchProjectId,
    clearConversationResults,
    runningSessionsCount,
    deletingProjects,
    pendingDeletion,
    showVersionModal,
    sortedProjects,
    filteredProjects,
    archivedProjects,
    archivedSessions,
    archivedSessionsCount,
    isArchivedSessionsLoading,
    recentConversations,
    recentConversationsTotal,
    recentConversationsHasMore,
    isRecentConversationsLoading,
    isLoadingMoreRecentConversations,
    recentConversationsError,
    reloadRecentConversations,
    loadMoreRecentConversations,
    toggleProject,
    handleSessionClick,
    toggleStarProject,
    isProjectStarred,
    getProjectSessions,
    loadingMoreProjects,
    loadMoreSessionsForProject,
    startEditingProject,
    startEditingSession,
    updateRenameDraft,
    cancelRename,
    saveProjectName,
    showDeleteSessionConfirmation,
    confirmDeleteSession,
    archiveSessionNow,
    archiveUndo,
    undoArchiveSession,
    dismissArchiveUndo,
    sessionSelection,
    setProjectSessionSelection,
    toggleSessionSelected,
    cancelSessionSelection,
    showDeleteSelectedSessionsConfirmation,
    confirmDeleteSessions,
    requestProjectDelete,
    confirmDeleteProject,
    handleProjectSelect,
    openArchivedSession,
    restoreArchivedProject,
    restoreArchivedSession,
    refreshProjects,
    updateSessionSummary,
    forkSession,
    collapseSidebar: handleCollapseSidebar,
    expandSidebar: handleExpandSidebar,
    setShowNewProject,
    setSearchFilter,
    setPendingDeletion,
    setShowVersionModal,
  } = useSidebarController({
    projects,
    selectedProject,
    selectedSession,
    activeSessions,
    backgroundSessionIds,
    isLoading,
    isMobile,
    t,
    onRefresh,
    onProjectSelect,
    onSessionSelect,
    onSessionDelete,
    onLoadMoreSessions,
    onProjectDelete,
    setCurrentProject,
    setSidebarVisible: (visible) => setPreference('sidebarVisible', visible),
    sidebarVisible,
    keepProjectsExpanded: preferences.keepProjectsExpanded,
  });

  // naru (landing review): the first screen's first-steps card asks for the folder picker.
  useEffect(() => {
    const open = () => setShowNewProject(true);
    window.addEventListener(OPEN_NEW_PROJECT_EVENT, open);
    return () => window.removeEventListener(OPEN_NEW_PROJECT_EVENT, open);
  }, [setShowNewProject]);

  useCtrlWheelProjectSwitch({
    projects: sortedProjects,
    selectedProject,
    selectedSession,
    isSettingsOpen: showSettings,
    onCloseSettings,
    onSessionSelect: handleSessionClick,
  });

  // naru: polled here rather than in the list, so the keys that jump to a
  // finished or a waiting session also work while the sidebar is collapsed.
  const computerStatus = useComputerStatus();
  useSidebarShortcuts({
    finished: computerStatus.sessionsFinishedUnread,
    awaitingSessionIds: computerStatus.sessionsAwaitingApproval,
    projects,
    selectedSessionId: selectedSession?.id ? String(selectedSession.id) : null,
    isSettingsOpen: showSettings,
    onCloseSettings,
    onSessionSelect: handleSessionClick,
    onMarkRead: computerStatus.markRead,
    sidebarVisible,
    onSetSidebarVisible: (visible) => setPreference('sidebarVisible', visible),
    onGoHome,
  });
  // naru: Alt + wheel walks the sessions in the order their last turn ended, read or not.
  useAltWheelFinishedSwitch({
    projects,
    selectedSession,
    busySessionIds: [...computerStatus.sessionsRunning, ...computerStatus.sessionsAwaitingApproval],
    isSettingsOpen: showSettings,
    onCloseSettings,
    onSessionSelect: handleSessionClick,
  });

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    document.documentElement.classList.toggle('pwa-mode', isPWA);
    document.body.classList.toggle('pwa-mode', isPWA);
  }, [isPWA]);

  const handleProjectCreated = () => {
    void paletteOps.refreshProjects();
  };

  // Stable so memo() on the row components can bail out; an inline arrow here
  // would give every row a new callback on each sidebar render.
  const handleSaveProjectName = useCallback((projectId: string, nextName: string) => {
    void saveProjectName(projectId, nextName);
  }, [saveProjectName]);

  const handleSaveSessionName = useCallback(
    (projectName: string, sessionId: string, summary: string, provider: LLMProvider) => {
      void updateSessionSummary(projectName, sessionId, summary, provider);
    },
    [updateSessionSummary],
  );

  const projectListProps: SidebarProjectListProps = {
    projects,
    filteredProjects,
    isFiltering: searchFilter.trim().length > 0,
    selectedProject,
    selectedSession,
    isLoading,
    loadingProgress,
    isProjectExpanded,
    activeRename,
    initialSessionsLoaded,
    currentTime,
    deletingProjects,
    tasksEnabled,
    mcpServerStatus,
    getProjectSessions,
    loadingMoreProjects,
    activeSessions,
    backgroundSessionIds,
    attentionSessionIds,
    isProjectStarred,
    onRenameDraftChange: updateRenameDraft,
    onToggleProject: toggleProject,
    onProjectSelect: handleProjectSelect,
    onToggleStarProject: toggleStarProject,
    onStartEditingProject: startEditingProject,
    onCancelEditingProject: cancelRename,
    onSaveProjectName: handleSaveProjectName,
    onDeleteProject: requestProjectDelete,
    onSessionSelect: handleSessionClick,
    onDeleteSession: showDeleteSessionConfirmation,
    onArchiveSession: archiveSessionNow,
    onForkSession: forkSession,
    onLoadMoreSessions: loadMoreSessionsForProject,
    onNewSession,
    onStartEditingSession: startEditingSession,
    onCancelEditingSession: cancelRename,
    onSaveEditingSession: handleSaveSessionName,
    sessionSelection,
    onSetSessionSelection: setProjectSessionSelection,
    onToggleSessionSelected: toggleSessionSelected,
    onCancelSessionSelection: cancelSessionSelection,
    onDeleteSelectedSessions: showDeleteSelectedSessionsConfirmation,
    t,
  };

  const sidebarCommands = useMemo(() => ({ projects, selectedProject, onNewSession }), [projects, selectedProject, onNewSession]);

  return (
    <SidebarCommandsContext.Provider value={sidebarCommands}>
        <SidebarModals
          projects={projects}
        showSettings={showSettings}
        settingsInitialTab={settingsInitialTab}
        onCloseSettings={onCloseSettings}
        showNewProject={showNewProject}
        onCloseNewProject={() => setShowNewProject(false)}
        onProjectCreated={handleProjectCreated}
        pendingDeletion={pendingDeletion}
        onCancelDeletion={() => setPendingDeletion(null)}
        onConfirmDeleteProject={confirmDeleteProject}
        onConfirmDeleteSession={confirmDeleteSession}
        onConfirmDeleteSessions={confirmDeleteSessions}
        showVersionModal={showVersionModal}
        onCloseVersionModal={() => setShowVersionModal(false)}
        releaseInfo={releaseInfo}
        currentVersion={currentVersion}
        latestVersion={latestVersion}
        installMode={installMode}
        t={t}
      />

      {isSidebarCollapsed ? (
        <SidebarCollapsed
          onExpand={handleExpandSidebar}
          updateAvailable={updateAvailable}
          restartRequired={restartRequired}
          onShowVersionModal={() => setShowVersionModal(true)}
          t={t}
        />
      ) : (
        <>
        <SidebarContent
            isPWA={isPWA}
            isMobile={isMobile}
            isLoading={isLoading}
            projects={projects}
            runningSessionsCount={runningSessionsCount}
            archivedProjects={archivedProjects}
            archivedSessions={archivedSessions}
            archivedSessionsCount={archivedSessionsCount}
            isArchivedSessionsLoading={isArchivedSessionsLoading}
            recentConversations={recentConversations}
            recentConversationsTotal={recentConversationsTotal}
            recentConversationsHasMore={recentConversationsHasMore}
            isRecentConversationsLoading={isRecentConversationsLoading}
            isLoadingMoreRecentConversations={isLoadingMoreRecentConversations}
            recentConversationsError={recentConversationsError}
            searchFilter={searchFilter}
            onSearchFilterChange={setSearchFilter}
            onClearSearchFilter={() => setSearchFilter('')}
            searchMode={searchMode}
            onSearchModeChange={(mode) => {
              setSearchMode(mode);
              // naru: the Archive tab runs the same content search, so results
              // from the tab being left would otherwise show under the new one
              // until its own search came back.
              clearConversationResults();
            }}
            conversationResults={conversationResults}
            isSearching={isSearching}
            searchError={searchError}
            onRetrySearch={retrySearch}
            onSearchProjectIdChange={setSearchProjectId}
            searchProgress={searchProgress}
            onRestoreArchivedProject={restoreArchivedProject}
            onLoadMoreRecentConversations={loadMoreRecentConversations}
            onRetryRecentConversations={reloadRecentConversations}
            onArchivedSessionClick={openArchivedSession}
            onRestoreArchivedSession={restoreArchivedSession}
            onDeleteArchivedSession={(session) => {
              showDeleteSessionConfirmation(
                session.sessionId,
                session.sessionTitle,
                { isArchived: true },
              );
            }}
            onConversationResultClick={(projectId: string | null, sessionId: string, provider: string, messageTimestamp?: string | null, messageSnippet?: string | null) => {
              // `projectId` (DB key) is the canonical identifier post-migration.
              // The server emits null when it can't resolve a project row for
              // the search hit; treat that as "no project" and still navigate
              // to the session so the user can open it from the URL.
              const resolvedProvider = (provider || 'claude') as LLMProvider;
              const project = projectId
                ? (projects.find(p => p.projectId === projectId)
                  ?? archivedProjects.find(p => p.projectId === projectId)
                  ?? null)
                : null;
              const searchTarget = { __searchTargetTimestamp: messageTimestamp || null, __searchTargetSnippet: messageSnippet || null };
              const sessionObj = {
                id: sessionId,
                __provider: resolvedProvider,
                __projectId: projectId ?? undefined,
                ...searchTarget,
              };
              if (project) {
                handleProjectSelect(project);
                const sessions = getProjectSessions(project);
                const existing = sessions.find(s => s.id === sessionId);
                if (existing) {
                  handleSessionClick({ ...existing, ...searchTarget }, project.projectId);
                } else {
                  handleSessionClick(sessionObj, project.projectId);
                }
              } else {
                handleSessionClick(sessionObj, projectId ?? '');
              }
            }}
            onRefresh={() => {
              void refreshProjects();
            }}
            isRefreshing={isRefreshing}
            onCreateProject={() => setShowNewProject(true)}
            onCollapseSidebar={handleCollapseSidebar}
            onGoHome={onGoHome}
            updateAvailable={updateAvailable}
            restartRequired={restartRequired}
            releaseInfo={releaseInfo}
            latestVersion={latestVersion}
            onShowVersionModal={() => setShowVersionModal(true)}
            projectListProps={projectListProps}
            computerStatus={computerStatus}
            railStyle={preferences.sidebarRailNames ? 'names' : 'seals'}
            t={t}
          />
        </>
      )}

      <SidebarUndoToast
        undo={archiveUndo}
        onUndo={() => {
          void undoArchiveSession();
        }}
        onDismiss={dismissArchiveUndo}
        t={t}
      />

    </SidebarCommandsContext.Provider>
  );
}

export default memo(Sidebar);
