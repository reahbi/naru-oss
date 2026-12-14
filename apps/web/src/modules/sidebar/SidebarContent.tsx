import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Archive, Folder, MessageSquare, RotateCcw, Search } from 'lucide-react';
import type { TFunction } from 'i18next';

import { LLMProviderLogo, ScrollArea } from '@/shared/ui';
import { cn } from '@/shared/utils';
import type { ArchivedProjectListItem, ArchivedSessionListItem, ConversationSearchResults, Project, RecentConversationListItem, ReleaseInfo, SearchProgress, SidebarProjectListProps, SidebarSearchMode } from '@/shared/types';
import { formatCompactAge, getAllSessions } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import SidebarFooter from '@/modules/sidebar/SidebarFooter';
import SidebarHeader from '@/modules/sidebar/SidebarHeader';
import SidebarWorkingNow from '@/modules/sidebar/SidebarWorkingNow';
import SidebarFinished from '@/modules/sidebar/SidebarFinished';
import SidebarRecentDone from '@/modules/sidebar/SidebarRecentDone';
import SidebarProjectRail from '@/modules/sidebar/SidebarProjectRail';
import { useProjectRail } from '@/modules/sidebar/hooks/useProjectRail';
import { useDragResize } from '@/modules/sidebar/hooks/useDragResize';
import type { ComputerStatus } from '@/modules/sidebar/hooks/useComputerStatus';
import { useRefreshSchedulesWhenTurnsEnd } from '@/modules/schedules/useRefreshOnTurnEnd';
import SidebarProjectList from '@/modules/sidebar/SidebarProjectList';
import SidebarRecentConversations from '@/modules/sidebar/SidebarRecentConversations';
import SidebarSearchResults from '@/modules/sidebar/SidebarSearchResults';
import SidebarArchiveGroups from '@/modules/sidebar/SidebarArchiveGroups';
import { resolveArchiveFocusKey } from '@/modules/sidebar/utils/archiveGroups';

type SidebarContentProps = {
  isPWA: boolean;
  isMobile: boolean;
  isLoading: boolean;
  projects: Project[];
  runningSessionsCount: number;
  archivedProjects: ArchivedProjectListItem[];
  archivedSessions: ArchivedSessionListItem[];
  archivedSessionsCount: number;
  isArchivedSessionsLoading: boolean;
  recentConversations: RecentConversationListItem[];
  recentConversationsTotal: number;
  recentConversationsHasMore: boolean;
  isRecentConversationsLoading: boolean;
  isLoadingMoreRecentConversations: boolean;
  recentConversationsError: boolean;
  searchFilter: string;
  onSearchFilterChange: (value: string) => void;
  onClearSearchFilter: () => void;
  searchMode: SidebarSearchMode;
  onSearchModeChange: (mode: SidebarSearchMode) => void;
  conversationResults: ConversationSearchResults | null;
  isSearching: boolean;
  searchError?: boolean;
  onRetrySearch?: () => void;
  onSearchProjectIdChange?: (projectId: string | null) => void;
  searchProgress: SearchProgress | null;
  onRestoreArchivedProject: (projectId: string) => void;
  onLoadMoreRecentConversations: () => void;
  onRetryRecentConversations: () => void;
  onArchivedSessionClick: (session: ArchivedSessionListItem) => void;
  onRestoreArchivedSession: (sessionId: string) => void;
  onDeleteArchivedSession: (session: ArchivedSessionListItem) => void;
  // Conversation result clicks pass back the DB projectId (or null when the
  // server couldn't resolve it). Consumers must handle the null case.
  onConversationResultClick: (projectId: string | null, sessionId: string, provider: string, messageTimestamp?: string | null, messageSnippet?: string | null) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  onCreateProject: () => void;
  onCollapseSidebar: () => void;
  onGoHome?: () => void;
  updateAvailable: boolean;
  restartRequired: boolean;
  releaseInfo: ReleaseInfo | null;
  latestVersion: string | null;
  onShowVersionModal: () => void;
  projectListProps: SidebarProjectListProps;
  /** naru: what is running and what finished unread, polled by the sidebar. */
  computerStatus: ComputerStatus & { markRead: (sessionId: string) => void };
  /** naru (2026-11-27): the project rail as narrow seals or as a column of names (Settings > Screen). */
  railStyle?: 'seals' | 'names';
  t: TFunction;
};

/** Rendered by Sidebar as the expanded panel body: header, project list, conversation/archive search results, recent conversations and footer. */
export default function SidebarContent({
  isPWA,
  isMobile,
  isLoading,
  projects,
  runningSessionsCount,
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
  searchFilter,
  onSearchFilterChange,
  onClearSearchFilter,
  searchMode,
  onSearchModeChange,
  conversationResults,
  isSearching,
  searchError = false,
  onRetrySearch,
  onSearchProjectIdChange,
  searchProgress,
  onRestoreArchivedProject,
  onLoadMoreRecentConversations,
  onRetryRecentConversations,
  onArchivedSessionClick,
  onRestoreArchivedSession,
  onDeleteArchivedSession,
  onConversationResultClick,
  onRefresh,
  isRefreshing,
  onCreateProject,
  onCollapseSidebar,
  onGoHome,
  updateAvailable,
  restartRequired,
  releaseInfo,
  latestVersion,
  onShowVersionModal,
  projectListProps,
  computerStatus,
  railStyle = 'seals',
  t,
}: SidebarContentProps) {
  // naru (M11 W6): a turn ending on any computer may have set or sent a schedule.
  useRefreshSchedulesWhenTurnsEnd(computerStatus.sessionsRunning);
  const selectedSessionId = projectListProps.selectedSession?.id ? String(projectListProps.selectedSession.id) : null;
  const showConversationSearch = searchMode === 'conversations' && searchFilter.trim().length >= 2;
  const hasSearchResults = Boolean(
    conversationResults
    && (conversationResults.titleResults.length > 0 || conversationResults.results.length > 0),
  );
  const visibleArchivedItemsCount = archivedProjects.length + archivedSessions.length;
  // naru (2026-11-27): the projects tab is a rail of projects beside one
  // project's sessions, with "Working now" and "Recently finished" pinned above
  // them. A search, the other tabs and the phone layout keep the full list.
  const railMode = searchMode === 'projects' && searchFilter.trim().length === 0 && !isMobile;
  const rail = useProjectRail({
    projects: projectListProps.projects,
    sortedProjects: projectListProps.filteredProjects,
    selectedProject: projectListProps.selectedProject,
    selectedSessionId,
    activeSessions: projectListProps.activeSessions,
    status: computerStatus,
    enabled: railMode,
  });
  const railProjects = useMemo(() => (rail.railProject ? [rail.railProject] : []), [rail.railProject]);
  // naru: the project the project row's archive button opened the Archive tab on.
  // Leaving the tab lets it go. (2026-12-03, updated 2026-12-04) Opening the tab
  // any other way focuses the project currently selected on the left project rail
  // (or the open session's project on mobile), so clicking a project in the rail
  // is enough without opening one of its sessions first; "All" or a remote
  // computer's project opens the full local archive.
  const [archiveFocusKey, setArchiveFocusKey] = useState<string | null>(null);
  const [previousSearchMode, setPreviousSearchMode] = useState(searchMode);
  if (previousSearchMode !== searchMode) {
    setPreviousSearchMode(searchMode);
    if (searchMode !== 'archived') {
      setArchiveFocusKey(null);
    } else if (archiveFocusKey === null) {
      setArchiveFocusKey(resolveArchiveFocusKey({
        isMobile,
        railProject: rail.railProject,
        selectedProject: projectListProps.selectedProject,
      }));
    }
  }
  const activeProjectIds = useMemo(() => new Set(projects.map((project) => project.projectId)), [projects]);
  // Stable, so the memoized project rows it is handed to do not re-render with
  // every sidebar render (the two callbacks it calls are new each time).
  const tabCallbacksRef = useRef({ onClearSearchFilter, onSearchModeChange });
  useEffect(() => {
    tabCallbacksRef.current = { onClearSearchFilter, onSearchModeChange };
  });
  const showProjectArchive = useCallback((projectId: string) => {
    setArchiveFocusKey(projectId);
    tabCallbacksRef.current.onClearSearchFilter();
    tabCallbacksRef.current.onSearchModeChange('archived');
  }, []);

  useEffect(() => {
    onSearchProjectIdChange?.(searchMode === 'archived' ? archiveFocusKey : null);
  }, [archiveFocusKey, onSearchProjectIdChange, searchMode]);

  // naru: the Archive tab searches its sessions' messages the way the
  // Conversations tab does. Its own list already shows the title matches, so
  // only the content matches are rendered under it.
  const showArchiveSearch = searchMode === 'archived' && searchFilter.trim().length >= 2;
  const showMinQueryHint = searchMode === 'conversations' && searchFilter.trim().length === 1;
  const hasArchiveContentResults = Boolean(conversationResults && conversationResults.results.length > 0);
  const hasArchivedListRows = archivedProjects.length > 0 || archivedSessions.length > 0 || archiveFocusKey !== null;
  const isRenamingOnMobile = isMobile && projectListProps.activeRename !== null;
  const alwaysExpanded = useCallback(() => true, []);
  // naru (2026-11-27): the two dividers inside the sidebar — the names rail's
  // width and the pinned area's height — can be dragged (double-click resets).
  const layoutRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef<HTMLDivElement>(null);
  const railResize = useDragResize({
    name: 'projectRailWidth',
    axis: 'x',
    min: 110,
    // The sessions keep at least 240px beside it.
    getMax: useCallback(() => (layoutRef.current?.clientWidth ?? 460) - 240, []),
    getCurrent: useCallback(() => rail.railRef.current?.getBoundingClientRect().width ?? 150, [rail.railRef]),
  });
  const pinnedResize = useDragResize({
    name: 'railPinnedHeight',
    axis: 'y',
    min: 56,
    // The session list keeps at least 120px under it.
    getMax: useCallback(() => (columnRef.current?.clientHeight ?? 600) - 120, []),
    getCurrent: useCallback(() => pinnedRef.current?.getBoundingClientRect().height ?? 200, []),
  });
  const resizeHint = t('rail.resizeHint', { defaultValue: 'Drag to resize · double-click to reset' });
  const keepOpen = useCallback(() => {}, []);

  return (
    <div
      // naru: the screenshot checks scope their clicks to the panel; on a phone
      // it is an overlay, and the project name in the chat header behind it is
      // otherwise the first thing a text match lands on.
      data-naru="sidebar"
      className="flex h-full flex-col bg-background/80 backdrop-blur-sm md:w-full md:select-none"
      style={{}}
    >
      <SidebarHeader
        isPWA={isPWA}
        isMobile={isMobile}
        isLoading={isLoading}
        projectsCount={projects.length}
        runningSessionsCount={runningSessionsCount}
        archivedSessionsCount={archivedSessionsCount}
        isArchivedSessionsLoading={isArchivedSessionsLoading}
        searchFilter={searchFilter}
        onSearchFilterChange={onSearchFilterChange}
        onClearSearchFilter={onClearSearchFilter}
        searchMode={searchMode}
        onSearchModeChange={onSearchModeChange}
        onRefresh={onRefresh}
        isRefreshing={isRefreshing}
        onCreateProject={onCreateProject}
        onCollapseSidebar={onCollapseSidebar}
        onGoHome={onGoHome}
        t={t}
      />

      {railMode ? (
        <div ref={layoutRef} className="flex min-h-0 flex-1" data-naru="project-rail-layout">
          <SidebarProjectRail
            starred={rail.starred}
            rest={rail.rest}
            selectedKey={rail.selectedKey}
            activity={rail.activity}
            unreadTotal={rail.unreadTotal}
            liftedId={rail.liftedId}
            railRef={rail.railRef}
            variant={railStyle}
            width={railStyle === 'names' ? railResize.size : null}
            onSelect={rail.select}
            onCreateProject={onCreateProject}
            t={t}
          />
          {railStyle === 'names' && (
            <div
              {...railResize.handleProps}
              aria-label={resizeHint}
              title={resizeHint}
              data-naru="rail-resize"
              className="relative z-10 -mx-[3px] w-[6px] shrink-0 cursor-col-resize transition-colors hover:bg-primary/20 focus-visible:bg-primary/30 focus-visible:outline-none"
            />
          )}
          <div
            ref={columnRef}
            className="flex min-w-0 flex-1 flex-col [&:has([data-naru=rail-pinned]:empty)_[data-naru=pinned-resize]]:hidden"
          >
            <div
              ref={pinnedRef}
              className={cn(
                'shrink-0 overflow-y-auto overscroll-contain border-b border-border/60 pb-1 pt-2 empty:hidden',
                pinnedResize.size === null && 'max-h-[45%]',
              )}
              style={pinnedResize.size !== null ? { height: pinnedResize.size } : undefined}
              data-naru="rail-pinned"
            >
              <SidebarWorkingNow
                projects={projectListProps.projects}
                activeSessions={projectListProps.activeSessions}
                backgroundSessionIds={projectListProps.backgroundSessionIds}
                status={computerStatus}
                selectedSessionId={selectedSessionId}
                currentTime={projectListProps.currentTime}
                onSessionSelect={projectListProps.onSessionSelect}
                compact
                t={t}
              />
              <SidebarRecentDone
                projects={projectListProps.projects}
                finished={computerStatus.sessionsFinishedUnread}
                busySessionIds={rail.busyIds}
                currentTime={projectListProps.currentTime}
                selectedSessionId={selectedSessionId}
                onSessionSelect={projectListProps.onSessionSelect}
                onMarkRead={computerStatus.markRead}
                t={t}
              />
            </div>
            <div
              {...pinnedResize.handleProps}
              aria-label={resizeHint}
              title={resizeHint}
              data-naru="pinned-resize"
              className="relative z-10 -my-[3px] h-[6px] shrink-0 cursor-row-resize transition-colors hover:bg-primary/20 focus-visible:bg-primary/30 focus-visible:outline-none"
            />
            <ScrollArea className="flex-1 overflow-y-auto overscroll-contain px-1 py-2" data-naru="rail-panel">
              {rail.railProject ? (
                <SidebarProjectList
                  {...projectListProps}
                  filteredProjects={railProjects}
                  isProjectExpanded={alwaysExpanded}
                  onToggleProject={keepOpen}
                  alwaysOpen
                  onShowArchived={() => onSearchModeChange('archived')}
                  onShowProjectArchive={showProjectArchive}
                />
              ) : (
                <SidebarProjectList {...projectListProps} onShowArchived={() => onSearchModeChange('archived')} onShowProjectArchive={showProjectArchive} />
              )}
            </ScrollArea>
          </div>
        </div>
      ) : (
      <ScrollArea className="flex-1 overflow-y-auto overscroll-contain md:px-1.5 md:py-2">
        {showConversationSearch ? (
          <SidebarSearchResults
            conversationResults={conversationResults}
            isSearching={isSearching}
            searchError={searchError}
            onRetrySearch={onRetrySearch}
            searchProgress={searchProgress}
            currentTime={projectListProps.currentTime}
            onConversationResultClick={onConversationResultClick}
            t={t}
          />
        ) : searchMode === 'conversations' ? (
          <>
            {showMinQueryHint && (
              <div
                data-naru="search-min-query-hint"
                className="mx-2 mb-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5 text-[11px] text-muted-foreground"
              >
                {t('search.minQueryHint', 'Type at least 2 characters to search conversations')}
              </div>
            )}
            <SidebarRecentConversations
              conversations={recentConversations}
              total={recentConversationsTotal}
              hasMore={recentConversationsHasMore}
              isLoading={isRecentConversationsLoading}
              isLoadingMore={isLoadingMoreRecentConversations}
              hasError={recentConversationsError}
              selectedSession={projectListProps.selectedSession}
              currentTime={projectListProps.currentTime}
              sessionActions={projectListProps}
              onConversationSelect={onConversationResultClick}
              onLoadMore={onLoadMoreRecentConversations}
              onRetry={onRetryRecentConversations}
              t={t}
            />
          </>
        ) : searchMode === 'running' ? (
          projectListProps.filteredProjects.length === 0 ? (
            <div className="px-4 py-12 text-center md:py-8">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg border border-border/70 bg-muted/50 md:mb-3">
                <Activity className="h-6 w-6 text-muted-foreground" />
              </div>
              <h3 className="mb-2 text-base font-medium text-foreground md:mb-1">
                {t('running.emptyTitle', 'No sessions running')}
              </h3>
              <p className="text-sm text-muted-foreground">
                {runningSessionsCount > 0
                  ? t('running.noMatchingSessions', 'No running sessions match this search.')
                  : t('running.emptyDescription', 'Active work will appear here while a provider is processing.')}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="mx-2 flex items-center justify-between rounded-lg border border-border/60 bg-card/50 px-3 py-2 shadow-sm">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                    <Activity className="h-3.5 w-3.5" />
                  </span>
                  <span className="truncate text-xs font-normal text-foreground">
                    {t('running.title', 'Running now')}
                  </span>
                </div>
                <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-normal text-emerald-700 dark:text-emerald-300">
                  {runningSessionsCount}
                </span>
              </div>
              <SidebarProjectList {...projectListProps} onShowArchived={() => onSearchModeChange('archived')} onShowProjectArchive={showProjectArchive} />
            </div>
          )
        ) : searchMode === 'archived' ? (
          isArchivedSessionsLoading ? (
            <div className="space-y-2 px-2 py-1" aria-live="polite" aria-busy="true">
              <div className="flex items-center gap-2 px-1 py-2">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-muted/70">
                  <div className="h-3.5 w-3.5 animate-spin rounded-full border-[1.5px] border-muted-foreground/40 border-t-muted-foreground" />
                </div>
                <div>
                  <h3 className="text-xs font-medium text-foreground">
                    {t('archived.loadingTitle', 'Loading archive...')}
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    {t('archived.loadingDescription', 'Fetching hidden workspaces and sessions you can restore later.')}
                  </p>
                </div>
              </div>
              {[0, 1].map((skeleton) => (
                <div key={skeleton} className="animate-pulse rounded-xl border border-border/50 bg-card/40 p-3">
                  <div className="flex items-center gap-2.5">
                    <div className="h-8 w-8 rounded-lg bg-muted" />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="h-3 w-2/3 rounded bg-muted" />
                      <div className="h-2.5 w-5/6 rounded bg-muted/70" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <>
            {!hasArchivedListRows ? (
            showArchiveSearch ? null : (
            <div className="px-3 py-8 text-center">
              <div className="mx-auto max-w-[240px] rounded-2xl border border-dashed border-border/80 bg-muted/20 px-5 py-7">
                <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-border/70 bg-background shadow-sm">
                  <Archive className="h-[18px] w-[18px] text-muted-foreground" />
                </div>
                <h3 className="text-sm font-medium text-foreground">
                  {archivedSessionsCount > 0
                    ? t('archived.noMatchingSessions', 'No matching archived items')
                    : t('archived.emptyTitle', 'No archived items')}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  {archivedSessionsCount > 0
                    ? t('archived.tryDifferentSearch', 'Try a different search term.')
                    : t('archived.emptyDescription', 'Archived workspaces and sessions will appear here when you hide them from the active list.')}
                </p>
              </div>
            </div>
            )
            ) : (
            <div className="space-y-2.5 px-2 pb-3">
              <div className="flex items-center justify-between px-1 pb-0.5 pt-0.5">
                <div className="flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
                    <Archive className="h-3.5 w-3.5" />
                  </span>
                  <div>
                    <h2 className="text-xs font-medium leading-none text-foreground">
                      {t('archived.title', 'Archive')}
                    </h2>
                    <p className="mt-1 text-[10px] leading-none text-muted-foreground">
                      {t('archived.restoreHint', 'Restore items whenever you need them')}
                    </p>
                  </div>
                </div>
                <span
                  className="rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground"
                  title={visibleArchivedItemsCount !== archivedSessionsCount
                    ? `${visibleArchivedItemsCount} of ${archivedSessionsCount}`
                    : undefined}
                >
                  {visibleArchivedItemsCount !== archivedSessionsCount
                    ? `${visibleArchivedItemsCount}/${archivedSessionsCount}`
                    : archivedSessionsCount}
                </span>
              </div>
              {!archiveFocusKey && archivedProjects.map((project) => {
                const projectSessions = getAllSessions(project);

                return (
                  <section
                    key={project.projectId}
                    className="group/archive overflow-hidden rounded-xl border border-border/70 bg-card/45 shadow-[0_1px_0_hsl(var(--border)/0.2)] transition-colors hover:border-border"
                  >
                    <div className="flex items-center gap-2.5 px-2.5 py-2.5">
                      <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/45 text-muted-foreground">
                        <Folder className="h-4 w-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <h3 className="truncate text-[13px] font-medium text-foreground">
                            {project.displayName}
                          </h3>
                          {project.computerName && (
                            <span className="flex-shrink-0 rounded bg-muted px-1 py-0.5 text-[9px] text-muted-foreground">
                              {project.computerName}
                            </span>
                          )}
                          {projectSessions.length > 0 && (
                            <span className="flex-shrink-0 rounded-md bg-muted/60 px-1.5 py-0.5 text-[9px] tabular-nums text-muted-foreground">
                              {projectSessions.length}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-muted-foreground/70" title={project.fullPath}>
                          {project.fullPath}
                        </p>
                      </div>
                      <button
                        className="flex h-7 flex-shrink-0 items-center gap-1.5 rounded-lg border border-emerald-600/15 bg-emerald-500/10 px-2 text-[10px] font-medium text-emerald-700 transition-all hover:border-emerald-600/25 hover:bg-emerald-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 dark:text-emerald-300"
                        onClick={() => onRestoreArchivedProject(project.projectId)}
                        title={t('archived.restoreProject', 'Restore workspace')}
                        aria-label={`${t('archived.restoreProject', 'Restore workspace')}: ${project.displayName}`}
                      >
                        <RotateCcw className="h-3 w-3" />
                        {t('archived.restoreAction', 'Restore')}
                      </button>
                    </div>
                    {projectSessions.length > 0 && (
                      <div className="border-t border-border/45 bg-muted/[0.08]">
                        {projectSessions.map((session) => (
                          <button
                            key={String(session.id)}
                            className="flex w-full items-center gap-2.5 border-b border-border/35 px-2.5 py-2 text-left transition-colors last:border-b-0 hover:bg-accent/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            onClick={() => onArchivedSessionClick({
                              sessionId: String(session.id),
                              provider: session.__provider,
                              projectId: project.projectId,
                              projectPath: project.fullPath,
                              projectDisplayName: project.displayName,
                              sessionTitle:
                                (typeof session.summary === 'string' && session.summary.trim().length > 0
                                  ? session.summary
                                  : typeof session.name === 'string' && session.name.trim().length > 0
                                    ? session.name
                                    : String(session.id)),
                              createdAt: typeof session.created_at === 'string' ? session.created_at : null,
                              updatedAt: typeof session.updated_at === 'string' ? session.updated_at : null,
                              lastActivity:
                                typeof session.lastActivity === 'string'
                                  ? session.lastActivity
                                  : typeof session.updated_at === 'string'
                                    ? session.updated_at
                                    : typeof session.created_at === 'string'
                                      ? session.created_at
                                      : null,
                              isProjectArchived: true,
                            })}
                          >
                            <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md bg-background/70">
                              <LLMProviderLogo provider={session.__provider} className="h-3.5 w-3.5" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-xs text-foreground">
                                {(typeof session.summary === 'string' && session.summary.trim().length > 0
                                  ? session.summary
                                  : typeof session.name === 'string' && session.name.trim().length > 0
                                    ? session.name
                                    : String(session.id))}
                              </p>
                              <div className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground/70">
                                <span className="uppercase tracking-wide">{session.__provider}</span>
                                <span aria-hidden>·</span>
                                <span className="tabular-nums">
                                  {formatCompactAge(
                                    typeof session.lastActivity === 'string'
                                      ? session.lastActivity
                                      : typeof session.updated_at === 'string'
                                        ? session.updated_at
                                        : typeof session.created_at === 'string'
                                          ? session.created_at
                                          : null,
                                    projectListProps.currentTime,
                                  )}
                                </span>
                              </div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
              <SidebarArchiveGroups
                sessions={archivedSessions}
                activeProjectIds={activeProjectIds}
                focusKey={archiveFocusKey}
                onClearFocus={() => setArchiveFocusKey(null)}
                isFiltering={searchFilter.trim().length > 0}
                suppressEmptyFocusMessage={showArchiveSearch && (isSearching || hasArchiveContentResults || searchError)}
                currentTime={projectListProps.currentTime}
                onSessionClick={onArchivedSessionClick}
                onRestoreSession={onRestoreArchivedSession}
                onDeleteSession={onDeleteArchivedSession}
                t={t}
              />
            </div>
            )}
            {showArchiveSearch && (
              <SidebarSearchResults
                conversationResults={conversationResults}
                isSearching={isSearching}
                searchError={searchError}
                onRetrySearch={onRetrySearch}
                searchProgress={searchProgress}
                currentTime={projectListProps.currentTime}
                onConversationResultClick={onConversationResultClick}
                includeTitleResults={false}
                showEmptyState={!hasArchivedListRows}
                t={t}
              />
            )}
            </>
          )
        ) : (
          <>
            {searchFilter.trim().length === 0 && (
              <>
                <SidebarWorkingNow
                  projects={projectListProps.projects}
                  activeSessions={projectListProps.activeSessions}
                  backgroundSessionIds={projectListProps.backgroundSessionIds}
                  status={computerStatus}
                  selectedSessionId={selectedSessionId}
                  currentTime={projectListProps.currentTime}
                  onSessionSelect={projectListProps.onSessionSelect}
                  t={t}
                />
                <SidebarFinished
                  projects={projectListProps.projects}
                  finished={computerStatus.sessionsFinishedUnread}
                  currentTime={projectListProps.currentTime}
                  selectedSessionId={selectedSessionId}
                  onSessionSelect={projectListProps.onSessionSelect}
                  onMarkRead={computerStatus.markRead}
                  t={t}
                />
              </>
            )}
            <SidebarProjectList {...projectListProps} onShowArchived={() => onSearchModeChange('archived')} onShowProjectArchive={showProjectArchive} />
          </>
        )}
      </ScrollArea>
      )}

      {!isRenamingOnMobile && (
        <SidebarFooter
          updateAvailable={updateAvailable}
          restartRequired={restartRequired}
          releaseInfo={releaseInfo}
          latestVersion={latestVersion}
          onShowVersionModal={onShowVersionModal}
          t={t}
        />
      )}
    </div>
  );
}
