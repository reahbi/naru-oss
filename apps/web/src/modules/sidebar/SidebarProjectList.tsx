import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

import type { SidebarProjectListProps } from '@/shared/types';
import { useShortcut } from '@/shared/shortcuts';
import { cn, getPageTitle } from '@/shared/utils';
import SidebarProjectItem from '@/modules/sidebar/SidebarProjectItem';
import SidebarWorktreeGroup, { type WorktreeGroupRow } from '@/modules/sidebar/SidebarWorktreeGroup';
import { groupSessionsByWorktree, nestWorktreeProjects, worktreeLabel } from '@/shared/worktreeProjects';
import { useHeldWorkTrees } from '@/modules/sidebar/hooks/useHeldWorkTrees';
import SidebarProjectsState from '@/modules/sidebar/SidebarProjectsState';
import ProjectDisplayDialog from '@/modules/sidebar/ProjectDisplayDialog';
import WorktreeCleanupDialog, { SingleWorktreeRemoveDialog } from '@/modules/sidebar/WorktreeCleanupDialog';
import { getSessionTime, groupProjectsBySection, projectSectionName } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import { readCollapsedSections, writeCollapsedSections } from '@/modules/sidebar/utils/sidebarStoredPreferences';
import { useProjectReorder } from '@/modules/sidebar/hooks/useProjectReorder';
import { revealSessionInSidebar } from '@/modules/sidebar/utils/revealSession';
import type { ReorderGroup } from '@/modules/sidebar/utils/projectReorder';
import type { Project, SessionWithProvider, SessionWorkTree } from '@/shared/types';
import { adoptWorktree } from '@/modules/sidebar/utils/worktreeActions';
import { PROJECTS_CHANGED_EVENT } from '@/shared/naruComputer';

/** One worktree heading inside a repository: the app's (a project) or Claude's own (a folder only). */
type WorktreeGroupLayout = { key: string; project: Project | null; path: string; label: string; rows: WorktreeGroupRow[] };
/** How a repository's conversations are drawn: under "original", then each worktree heading. */
type ProjectSessionLayout = { original: SessionWithProvider[]; groups: WorktreeGroupLayout[]; movedCount: number };

const sessionTimeValue = (session: SessionWithProvider) => Date.parse(getSessionTime(session)) || 0;


/** Rendered by SidebarContent to list the filtered projects, delegating each row to SidebarProjectItem. */
export default function SidebarProjectList({
  alwaysOpen = false,
  projects,
  filteredProjects,
  isFiltering = false,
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
  onLoadMoreSessions,
  loadingMoreProjects,
  activeSessions,
  backgroundSessionIds,
  attentionSessionIds,
  isProjectStarred,
  onRenameDraftChange,
  onToggleProject,
  onProjectSelect,
  onToggleStarProject,
  onStartEditingProject,
  onCancelEditingProject,
  onSaveProjectName,
  onDeleteProject,
  onSessionSelect,
  onDeleteSession,
  onArchiveSession,
  onForkSession,
  onNewSession,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  sessionSelection,
  onSetSessionSelection,
  onToggleSessionSelected,
  onCancelSessionSelection,
  onDeleteSelectedSessions,
  onShowArchived,
  onShowProjectArchive,
  t,
}: SidebarProjectListProps & {
  /** naru (project rail): one project, shown open without a fold arrow. */
  alwaysOpen?: boolean;
}) {
  const pageTitle = getPageTitle(selectedProject, selectedSession);
  const state = (
    <SidebarProjectsState
      isLoading={isLoading}
      loadingProgress={loadingProgress}
      projectsCount={projects.length}
      filteredProjectsCount={filteredProjects.length}
      onShowArchived={onShowArchived}
      t={t}
    />
  );

  useEffect(() => {
    document.title = pageTitle;
  }, [pageTitle]);

  const showProjects = !isLoading && projects.length > 0 && filteredProjects.length > 0;

  // naru (M3): section headers (collapsible) and the display dialog.
  const [displayProject, setDisplayProject] = useState<Project | null>(null);
  // naru: sidebar worktree/branch cleanup dialog and single-row worktree deletion confirmation.
  const [cleanupProject, setCleanupProject] = useState<Project | null>(null);
  const [pendingWorktreeRemove, setPendingWorktreeRemove] = useState<{ repository: Project; place: SessionWorkTree } | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => readCollapsedSections());
  const toggleSection = useCallback((section: string) => {
    setCollapsedSections((previous) => {
      const next = new Set(previous);
      if (next.has(section)) next.delete(section); else next.add(section);
      writeCollapsedSections(next);
      return next;
    });
  }, []);
  // naru: a git worktree is listed inside the repository it was made from.
  // While filtering, keep only matching worktrees nested so unmatched ones do
  // not tag along under a matched repository.
  const worktreeNesting = useMemo(
    () => nestWorktreeProjects(projects, filteredProjects, { isFiltering }),
    [projects, filteredProjects, isFiltering],
  );
  const sectionGroups = useMemo(() => groupProjectsBySection(worktreeNesting.topLevel), [worktreeNesting]);

  // naru (2026-11-19): a new conversation in a worktree Claude made. The
  // worktree becomes the app's first, so the conversation runs in its folder
  // and gets the merge and delete strip. Stable, so the memoized rows keep.
  const newSessionInWorktree = useCallback(async (repository: Project, place: SessionWorkTree) => {
    try {
      onNewSession(await adoptWorktree(repository, place));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[Sidebar] Could not open the worktree:', error);
      alert(t('worktrees.openFailed', { message, defaultValue: 'Could not start a session in this worktree: {{message}}' }));
    }
  }, [onNewSession, t]);

  const requestRemoveRowWorktree = useCallback((repository: Project, place: SessionWorkTree) => {
    setPendingWorktreeRemove({ repository, place });
  }, []);

  const busyWorktreePaths = useMemo(() => {
    const busy = new Set<string>();
    const isRunning = (sessionId: string) => activeSessions.has(sessionId) && !backgroundSessionIds.has(sessionId);
    for (const item of projects) {
      const sessions = getProjectSessions(item);
      if (item.worktreeOf && sessions.some((session) => isRunning(session.id))) {
        busy.add(item.fullPath);
      }
      for (const session of sessions) {
        if (session.workTree?.path && isRunning(session.id)) {
          busy.add(session.workTree.path);
        }
      }
    }
    return busy;
  }, [activeSessions, backgroundSessionIds, getProjectSessions, projects]);
  // that worktree's heading too (specs/worktree-sessions.md §6). Where it is
  // listed is held still while it runs, so a row never jumps mid-turn.
  const heldWorkTreeOf = useHeldWorkTrees();
  const sessionLayoutFor = (project: Project): ProjectSessionLayout => {
    const sessions = getProjectSessions(project);
    const worktrees = worktreeNesting.childrenByParent.get(project.projectId) ?? [];
    const split = groupSessionsByWorktree(sessions, worktrees, (session) =>
      heldWorkTreeOf(session, activeSessions.has(session.id) && !backgroundSessionIds.has(session.id)));
    const asRows = (list: SessionWithProvider[], owner: Project) => list.map((session) => ({ session, project: owner }));
    const groups: WorktreeGroupLayout[] = [
      ...worktrees.map((worktree) => {
        const joined = asRows(split.intoWorktree.get(worktree.projectId) ?? [], project);
        const own = asRows(getProjectSessions(worktree), worktree);
        return {
          key: worktree.projectId,
          project: worktree,
          path: worktree.fullPath,
          label: worktreeLabel(worktree, project),
          rows: joined.length === 0
            ? own
            : [...own, ...joined].sort((a, b) => sessionTimeValue(b.session) - sessionTimeValue(a.session)),
        };
      }),
      ...split.borrowed.map((group) => ({
        key: `claude:${group.path}`,
        project: null,
        path: group.path,
        label: group.label,
        rows: asRows(group.sessions, project),
      })),
    ];
    return { original: split.original, groups, movedCount: sessions.length - split.original.length };
  };

  // Opening a conversation that lives in a worktree opens its repository's row,
  // once: closing it by hand afterwards has to stick.
  const selectedWorktreeParentId = selectedProject?.worktreeOf?.projectId ?? null;
  const isProjectExpandedRef = useRef(isProjectExpanded);
  useEffect(() => {
    isProjectExpandedRef.current = isProjectExpanded;
  }, [isProjectExpanded]);
  const selectedProjectId = selectedProject?.projectId ?? null;
  useEffect(() => {
    if (selectedWorktreeParentId && !isProjectExpandedRef.current(selectedWorktreeParentId)) {
      onToggleProject(selectedWorktreeParentId);
    }
  }, [selectedProjectId, selectedWorktreeParentId, onToggleProject]);

  // naru: drag (or arrow-key) reordering inside one section, saved as `sort_order`.
  // A search filter hides rows, and renumbering a section from what is left
  // would move the rows that are not on screen, so the grips go away while one
  // is active.
  const notifyProjectsChanged = useCallback(() => {
    window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT));
  }, []);
  const reorder = useProjectReorder({
    groups: sectionGroups,
    enabled: !isFiltering && filteredProjects.length === projects.length,
    onSaved: notifyProjectsChanged,
  });
  const groups = reorder.groups;

  // naru (M3): Alt+↑/↓ moves to the previous/next session in sidebar order.
  // Since 2026-11-11 through the shortcut table, so it also works while typing.
  const stepSession = (direction: 1 | -1) => {
    const ordered = groups.flatMap((group) => group.projects)
      // naru: a repository's worktree headings follow its own conversations, as they are drawn.
      .flatMap((project) => {
        const layout = sessionLayoutFor(project);
        return [
          ...layout.original.map((session) => ({ session, projectId: project.projectId })),
          ...layout.groups.flatMap((group) =>
            group.rows.map((row) => ({ session: row.session, projectId: row.project.projectId }))),
        ];
      });
    if (ordered.length === 0) {
      return;
    }
    const currentId = selectedSession?.id ? String(selectedSession.id) : null;
    const index = ordered.findIndex((entry) => String(entry.session.id) === currentId);
    const nextIndex = index < 0
      ? (direction > 0 ? 0 : ordered.length - 1)
      : Math.min(ordered.length - 1, Math.max(0, index + direction));
    if (nextIndex === index) {
      return;
    }
    onSessionSelect(ordered[nextIndex].session, ordered[nextIndex].projectId);
    // Walking down a long list would otherwise leave the highlight below the fold.
    revealSessionInSidebar(String(ordered[nextIndex].session.id), ordered[nextIndex].projectId);
  };
  useShortcut('previousSession', () => stepSession(-1));
  useShortcut('nextSession', () => stepSession(1));
  const knownSections = useMemo(
    () => [...new Set(projects.map((project) => projectSectionName(project)).filter(Boolean))].sort(),
    [projects],
  );

  // naru: where the dragged row would land. The rows themselves stay put — an
  // expanded project is many times taller than a collapsed one, so reordering
  // them under the finger would make the list jump.
  const insertionLine = <div className="mx-2 my-0.5 h-0.5 rounded-full bg-primary" aria-hidden />;

  const renderProject = (project: Project, group: ReorderGroup) => {
              // Both renames are resolved here rather than inside the row, so
              // every other row is handed the same scalars on each keystroke and
              // its memo boundary holds.
              const renamingProject =
                activeRename?.target === 'project' && activeRename.id === project.projectId
                  ? activeRename
                  : null;
              const renamingSession =
                activeRename?.target === 'session' && activeRename.projectId === project.projectId
                  ? activeRename
                  : null;
              // Resolved here for the same reason as the renames: only the
              // project in selection mode sees a set, every other row keeps
              // being handed the same `null` and its memo holds.
              const selectedSessionIds =
                sessionSelection?.projectId === project.projectId ? sessionSelection.sessionIds : null;

              // React key + per-project state lookups all use the DB `projectId`
              // so they remain stable across renames and session changes.
              const isDragging = reorder.drag?.draggedId === project.projectId;
              const layout = sessionLayoutFor(project);
              const sessionRename = activeRename?.target === 'session' ? activeRename : null;
              const worktreeGroups = layout.groups.length > 0 ? layout.groups.map((group) => {
                const renamingHere = sessionRename && group.rows.some((row) =>
                  row.project.projectId === sessionRename.projectId && String(row.session.id) === sessionRename.id)
                  ? { projectId: sessionRename.projectId, id: sessionRename.id, draft: sessionRename.draft }
                  : null;
                return (
                  <SidebarWorktreeGroup
                    key={group.key}
                    project={group.project}
                    repository={project}
                    path={group.path}
                    label={group.label}
                    rows={group.rows}
                    selectedSession={selectedSession}
                    initialSessionsLoaded={group.project ? initialSessionsLoaded.has(group.project.projectId) : true}
                    hasMoreSessions={Boolean(group.project?.sessionMeta?.hasMore)}
                    isLoadingMoreSessions={group.project ? loadingMoreProjects.has(group.project.projectId) : false}
                    activeSessions={activeSessions}
                    backgroundSessionIds={backgroundSessionIds}
                    attentionSessionIds={attentionSessionIds}
                    currentTime={currentTime}
                    rename={renamingHere}
                    onRenameDraftChange={onRenameDraftChange}
                    onStartEditingSession={onStartEditingSession}
                    onCancelEditingSession={onCancelEditingSession}
                    onSaveEditingSession={onSaveEditingSession}
                    onProjectSelect={onProjectSelect}
                    onSessionSelect={onSessionSelect}
                    onDeleteSession={onDeleteSession}
                    onArchiveSession={onArchiveSession}
                    onForkSession={onForkSession}
                    onLoadMoreSessions={onLoadMoreSessions}
                    onNewSession={onNewSession}
                    onNewSessionInWorktree={newSessionInWorktree}
                    onToggleSessionSelected={onToggleSessionSelected}
                    t={t}
                  />
                );
              }) : null;
              return (
              <Fragment key={project.projectId}>
              {reorder.drag?.insertBeforeId === project.projectId ? insertionLine : null}
              <div
                data-naru-project-row={project.projectId}
                data-naru-dragging={isDragging ? 'true' : undefined}
                // The row is carried with the pointer by the hook, which writes
                // the transform straight to this element; these only make it
                // read as lifted off the list.
                className={cn(isDragging && 'rounded-lg bg-background opacity-90 shadow-lg ring-1 ring-primary/40')}
              >
              <SidebarProjectItem
                project={project}
                selectedProject={selectedProject}
                selectedSession={selectedSession}
                isExpanded={isProjectExpanded(project.projectId)}
                isDeleting={deletingProjects.has(project.projectId)}
                isStarred={isProjectStarred(project.projectId)}
                isEditing={renamingProject !== null}
                renameDraft={renamingProject?.draft ?? ''}
                sessions={layout.original}
                initialSessionsLoaded={initialSessionsLoaded.has(project.projectId)}
                isLoadingMoreSessions={loadingMoreProjects.has(project.projectId)}
                currentTime={currentTime}
                sessionRenameId={renamingSession?.id ?? null}
                sessionRenameDraft={renamingSession?.draft ?? ''}
                tasksEnabled={tasksEnabled}
                mcpServerStatus={mcpServerStatus}
                onRenameDraftChange={onRenameDraftChange}
                onToggleProject={onToggleProject}
                onProjectSelect={onProjectSelect}
                onToggleStarProject={onToggleStarProject}
                onStartEditingProject={onStartEditingProject}
                onCancelEditingProject={onCancelEditingProject}
                onSaveProjectName={onSaveProjectName}
                onDeleteProject={onDeleteProject}
                onSessionSelect={onSessionSelect}
                onDeleteSession={onDeleteSession}
                onArchiveSession={onArchiveSession}
                onForkSession={onForkSession}
                onLoadMoreSessions={onLoadMoreSessions}
                activeSessions={activeSessions}
                backgroundSessionIds={backgroundSessionIds}
                attentionSessionIds={attentionSessionIds}
                onNewSession={onNewSession}
                onNewSessionInWorktree={newSessionInWorktree}
                onRemoveWorktree={requestRemoveRowWorktree}
                onCleanupWorktrees={setCleanupProject}
                onStartEditingSession={onStartEditingSession}
                onCancelEditingSession={onCancelEditingSession}
                onSaveEditingSession={onSaveEditingSession}
                selectedSessionIds={selectedSessionIds}
                onSetSessionSelection={onSetSessionSelection}
                onToggleSessionSelected={onToggleSessionSelected}
                onCancelSessionSelection={onCancelSessionSelection}
                onDeleteSelectedSessions={onDeleteSelectedSessions}
                onEditDisplay={setDisplayProject}
                onShowArchive={onShowProjectArchive}
                isReorderable={group.reorderable}
                isReordering={isDragging}
                onReorderPointerDown={reorder.onReorderPointerDown}
                onReorderKeyDown={reorder.onReorderKeyDown}
                worktreeGroups={worktreeGroups}
                worktreeCount={layout.groups.length}
                movedSessionCount={layout.movedCount}
                alwaysOpen={alwaysOpen}
                t={t}
              />
              </div>
              </Fragment>
            );
  };

  /** One group's rows, plus the insertion line when the drop lands past the last one. */
  const renderGroupProjects = (group: ReorderGroup) => {
    const drag = reorder.drag;
    const dropsAtEnd = drag !== null
      && drag.insertBeforeId === null
      && group.projects.some((project) => project.projectId === drag.draggedId);
    return (
      <>
        {group.projects.map((project) => renderProject(project, group))}
        {dropsAtEnd ? insertionLine : null}
      </>
    );
  };

  return (
      <div className="pb-safe-area-inset-bottom md:space-y-1">
        {!showProjects
          ? state
          : groups.map((group) => {
              if (!group.section) {
                return <Fragment key={group.key}>{renderGroupProjects(group)}</Fragment>;
              }
              const collapsed = !isFiltering && collapsedSections.has(group.section);
              return (
                <div key={group.key} data-naru-section={group.section}>
                  <button
                    type="button"
                    onClick={() => toggleSection(group.section as string)}
                    aria-expanded={!collapsed}
                    className="flex w-full items-center gap-1 px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
                  >
                    {collapsed ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                    <span className="truncate">{group.section}</span>
                    <span className="ml-auto font-normal normal-case">{group.projects.length}</span>
                  </button>
                  {!collapsed && renderGroupProjects(group)}
                </div>
              );
            })}
        <ProjectDisplayDialog
          project={displayProject}
          knownSections={knownSections}
          onClose={() => setDisplayProject(null)}
          onSaved={() => { window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT)); }}
        />
        <WorktreeCleanupDialog
          project={cleanupProject}
          busyWorktreePaths={busyWorktreePaths}
          onClose={() => setCleanupProject(null)}
          onWorktreeRemoved={(removedPath) => {
            if (cleanupProject && selectedProject?.fullPath === removedPath) {
              onProjectSelect(cleanupProject);
            }
          }}
        />
        <SingleWorktreeRemoveDialog
          target={pendingWorktreeRemove}
          onClose={() => setPendingWorktreeRemove(null)}
        />
    </div>
  );
}
