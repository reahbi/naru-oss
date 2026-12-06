import { memo, useEffect, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { Archive, Check, CheckSquare, ChevronDown, ChevronRight, Edit3, GitBranch, GripVertical, MoreHorizontal, Plus, SlidersHorizontal, Star, Trash2, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { ActionMenu, Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { LOCAL_COMPUTER_ID } from '@/shared/naruComputer';
import { projectColorClass, projectIconFor } from '@/modules/sidebar/utils/projectIcons';
import type { LLMProvider, MCPServerStatus, Project, ProjectSession, SessionWithProvider, SessionWorkTree, SidebarSessionSelection } from '@/shared/types';
import { getTaskIndicatorStatus } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import TaskIndicator from '@/modules/sidebar/TaskIndicator';
import SidebarProjectSessions from '@/modules/sidebar/SidebarProjectSessions';
import { useCompactSidebar } from '@/modules/sidebar/hooks/useCompactSidebar';
import ComputerChip from '@/modules/hub/ComputerChip';
import { MailboxProjectBadge, MailboxProjectButton } from '@/modules/mailbox';

type SidebarProjectItemProps = {
  project: Project;
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  isExpanded: boolean;
  isDeleting: boolean;
  isStarred: boolean;
  /** Resolved for this row: only the project being renamed re-renders on a keystroke. */
  isEditing: boolean;
  renameDraft: string;
  sessions: SessionWithProvider[];
  initialSessionsLoaded: boolean;
  isLoadingMoreSessions: boolean;
  currentTime: Date;
  /** The session being renamed, when it belongs to this project. */
  sessionRenameId: string | null;
  sessionRenameDraft: string;
  tasksEnabled: boolean;
  mcpServerStatus: MCPServerStatus;
  onRenameDraftChange: (name: string) => void;
  onToggleProject: (projectId: string) => void;
  onProjectSelect: (project: Project) => void;
  onToggleStarProject: (projectId: string) => void;
  onStartEditingProject: (project: Project) => void;
  onCancelEditingProject: () => void;
  onSaveProjectName: (projectId: string, nextName: string) => void;
  onDeleteProject: (project: Project) => void;
  onSessionSelect: (session: SessionWithProvider, projectName: string) => void;
  onDeleteSession: (sessionId: string, sessionTitle: string) => void;
  /** naru: hides one session on a single click, with an undo offer. */
  onArchiveSession: (sessionId: string, sessionTitle: string) => void;
  onForkSession?: (session: SessionWithProvider, options?: { worktree?: boolean }) => void;
  onLoadMoreSessions: (projectId: string) => void;
  activeSessions: ReadonlySet<string>;
  backgroundSessionIds: ReadonlySet<string>;
  attentionSessionIds: ReadonlySet<string>;
  onNewSession: (project: Project) => void;
  /** naru: a new conversation in the worktree a row's conversation works in (its "+"). */
  onNewSessionInWorktree?: (repository: Project, place: SessionWorkTree) => void;
  /** naru: removes the worktree a single-session row works in (from its "…" menu). */
  onRemoveWorktree?: (repository: Project, place: SessionWorkTree) => void;
  /** naru: opens the sidebar worktree & branch cleanup dialog for a git repository. */
  onCleanupWorktrees?: (project: Project) => void;
  onStartEditingSession: (projectId: string, sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectName: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  /** The sessions ticked in this project's list, or null when it is not the one selecting. */
  selectedSessionIds: ReadonlySet<string> | null;
  onSetSessionSelection: (selection: SidebarSessionSelection) => void;
  onToggleSessionSelected: (projectId: string, sessionId: string) => void;
  onCancelSessionSelection: () => void;
  onDeleteSelectedSessions: (sessionIds: string[]) => void;
  /** naru (M3): open the sidebar display dialog (section, order, icon). */
  onEditDisplay?: (project: Project) => void;
  /** naru: opens the Archive tab on this project's archived sessions; shown while it has any. */
  onShowArchive?: (projectId: string) => void;
  /** naru: this project can be moved inside its section (grip shown). */
  isReorderable?: boolean;
  /** naru: this is the row being dragged. */
  isReordering?: boolean;
  onReorderPointerDown?: (projectId: string, event: ReactPointerEvent) => void;
  onReorderKeyDown?: (projectId: string, event: ReactKeyboardEvent) => void;
  /** naru: this repository's git worktrees, drawn at the end of its session list. */
  worktreeGroups?: ReactNode;
  worktreeCount?: number;
  /** naru: this project's conversations drawn under a worktree heading instead of "original". */
  movedSessionCount?: number;
  /** naru (project rail): the panel shows this one project, always open — no fold arrow. */
  alwaysOpen?: boolean;
  t: TFunction;
};

const getSessionCountDisplay = (project: Project, sessions: SessionWithProvider[]): string => {
  const total = Number(project.sessionMeta?.total ?? sessions.length);
  return String(total);
};

/** Rendered by SidebarProjectList for one project row, including its expand, rename, star and delete controls. */
function SidebarProjectItem({
  project,
  selectedProject,
  selectedSession,
  isExpanded,
  isDeleting,
  isStarred,
  isEditing,
  renameDraft,
  sessions,
  initialSessionsLoaded,
  isLoadingMoreSessions,
  currentTime,
  sessionRenameId,
  sessionRenameDraft,
  tasksEnabled,
  mcpServerStatus,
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
  onLoadMoreSessions,
  activeSessions,
  backgroundSessionIds,
  attentionSessionIds,
  onNewSession,
  onNewSessionInWorktree,
  onRemoveWorktree,
  onCleanupWorktrees,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  selectedSessionIds,
  onSetSessionSelection,
  onToggleSessionSelected,
  onCancelSessionSelection,
  onDeleteSelectedSessions,
  onEditDisplay,
  onShowArchive,
  isReorderable = false,
  isReordering = false,
  onReorderPointerDown,
  onReorderKeyDown,
  worktreeGroups,
  worktreeCount = 0,
  movedSessionCount = 0,
  alwaysOpen = false,
  t,
}: SidebarProjectItemProps) {
  // naru: the Archive tab holds this computer's sessions only, so another
  // computer's project gets no way there.
  const archivedTotal = Number(project.sessionMeta?.archivedTotal ?? 0);
  const showArchiveButton = Boolean(onShowArchive)
    && archivedTotal > 0
    && (!project.computerId || project.computerId === LOCAL_COMPUTER_ID);
  // naru (M3): the project's chosen icon, shown before its name.
  const ProjectIcon = projectIconFor(project.icon);
  const projectIconNode = ProjectIcon ? (
    <ProjectIcon className={cn('h-3.5 w-3.5 shrink-0', projectColorClass(project.color))} aria-hidden />
  ) : null;
  // Project identity is tracked by the DB-assigned `projectId` everywhere
  // after the projectName → projectId migration.
  const isSelected = selectedProject?.projectId === project.projectId;
  const totalSessionCount = Number(project.sessionMeta?.total ?? sessions.length);
  const sessionCountDisplay = getSessionCountDisplay(project, sessions);
  const sessionCountLabel = `${sessionCountDisplay} session${totalSessionCount === 1 ? '' : 's'}`;
  // The folder the project sits in, for the row's second line. Both separators
  // appear because a project registered on a Windows computer is listed on the
  // Mac, and the path arrives in that computer's spelling.
  const parentFolderLabel = project.fullPath.split(/[\\/]/).filter(Boolean).slice(-1)[0] ?? project.fullPath;
  const taskStatus = getTaskIndicatorStatus(project, mcpServerStatus);
  const mobileRenameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isEditing || !mobileRenameInputRef.current) {
      return;
    }

    let animationFrame = 0;
    const revealInput = () => {
      window.cancelAnimationFrame(animationFrame);
      animationFrame = window.requestAnimationFrame(() => {
        mobileRenameInputRef.current?.scrollIntoView({ block: 'center', inline: 'nearest' });
      });
    };

    revealInput();
    window.visualViewport?.addEventListener('resize', revealInput);

    return () => {
      window.cancelAnimationFrame(animationFrame);
      window.visualViewport?.removeEventListener('resize', revealInput);
    };
  }, [isEditing]);

  const isCompact = useCompactSidebar();

  // naru: the grip that moves this project inside its section. `touch-action:
  // none` is what keeps a drag started here from scrolling the sidebar instead,
  // so a phone needs no long press, and the arrow keys do the same move without
  // a pointer at all. The row's own click is suppressed by the hook.
  const reorderLabel = t('tooltips.reorderProject', { defaultValue: 'Drag to reorder, or use the arrow keys' });
  const reorderGrip = isReorderable && onReorderPointerDown ? (
    <div
      role="button"
      tabIndex={0}
      aria-label={reorderLabel}
      title={reorderLabel}
      data-naru-project-grip={project.projectId}
      className={cn(
        'flex touch-none select-none cursor-grab items-center justify-center rounded text-muted-foreground',
        // Unlike the other row actions this one stays visible: it is the only
        // thing that says a project can be moved at all, and a handle you have
        // to find by hovering is a handle nobody finds.
        isCompact
          ? 'h-8 w-6 active:bg-accent'
          : 'h-7 w-6 opacity-40 transition-all duration-200 hover:bg-accent focus:opacity-100 group-hover:opacity-100',
        isReordering && 'cursor-grabbing text-foreground opacity-100',
      )}
      onPointerDown={(event) => onReorderPointerDown(project.projectId, event)}
      onKeyDown={(event) => onReorderKeyDown?.(project.projectId, event)}
      onClick={(event) => event.stopPropagation()}
    >
      <GripVertical className={isCompact ? 'h-4 w-4' : 'h-3 w-3'} aria-hidden />
    </div>
  ) : null;

  const toggleProject = () => onToggleProject(project.projectId);
  const toggleStarProject = () => onToggleStarProject(project.projectId);

  const saveProjectName = () => {
    onSaveProjectName(project.projectId, renameDraft);
  };

  const selectAndToggleProject = () => {
    // naru: collapsing leaves the selection alone. Selecting here re-ran the
    // auto-expand for the newly selected project, so the first click on an
    // open project that wasn't selected only moved focus and it stayed open.
    if (!isExpanded && selectedProject?.projectId !== project.projectId) {
      onProjectSelect(project);
    }

    toggleProject();
  };

  return (
    <div className={cn('md:space-y-1', isDeleting && 'opacity-50 pointer-events-none')}>
      <div className="sticky top-0 z-10 md:group group">
        {isCompact && (
        <div className="bg-background">
          <div
            className={cn(
              'p-3 mx-3 my-1 rounded-lg bg-card border border-border/50 active:scale-[0.98] transition-all duration-150',
              isSelected && 'bg-primary/5 border-primary/20',
              isStarred &&
                !isSelected &&
                'bg-yellow-50/50 dark:bg-yellow-900/5 border-yellow-200/30 dark:border-yellow-800/30',
            )}
            // naru: the screenshot checks open a project by name, and every
            // other row that carries one (Working now, Finished) is a button too.
            data-naru-project={project.projectId}
            onClick={toggleProject}
          >
            <div className="flex items-center justify-between">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <button
                  className={cn(
                    'w-8 h-8 rounded-lg flex items-center justify-center active:scale-90 transition-all duration-150 border',
                    isStarred
                      ? 'bg-yellow-500/10 dark:bg-yellow-900/30 border-yellow-200 dark:border-yellow-800'
                      : 'bg-gray-500/10 dark:bg-gray-900/30 border-gray-200 dark:border-gray-800',
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleStarProject();
                  }}
                  title={isStarred ? t('tooltips.removeFromFavorites') : t('tooltips.addToFavorites')}
                >
                  <Star
                    className={cn(
                      'w-4 h-4 transition-colors',
                      isStarred
                        ? 'text-yellow-600 dark:text-yellow-400 fill-current'
                        : 'text-gray-600 dark:text-gray-400',
                    )}
                  />
                </button>

                <div className="min-w-0 flex-1">
                  {isEditing ? (
                    <input
                      ref={mobileRenameInputRef}
                      type="text"
                      value={renameDraft}
                      onChange={(event) => onRenameDraftChange(event.target.value)}
                      className="w-full rounded-lg border-2 border-primary/40 bg-background px-3 py-2 text-sm text-foreground shadow-sm transition-all duration-200 focus:border-primary focus:shadow-md focus:outline-none"
                      placeholder={t('projects.projectNamePlaceholder')}
                      autoFocus
                      autoComplete="off"
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          saveProjectName();
                        }

                        if (event.key === 'Escape') {
                          // Cancelling the rename must not also close the code editor.
                          event.stopPropagation();
                          onCancelEditingProject();
                        }
                      }}
                      style={{
                        fontSize: '16px',
                        WebkitAppearance: 'none',
                        borderRadius: '8px',
                      }}
                    />
                  ) : (
                    <>
                      <div className="flex min-w-0 flex-1 items-center justify-between">
                        <h3 className="flex min-w-0 items-center gap-1.5 font-heading text-sm font-normal text-foreground">
                          {projectIconNode}
                          <span className="truncate">{project.displayName}</span>
                        </h3>
                        {tasksEnabled && (
                          <TaskIndicator
                            status={taskStatus}
                            size="xs"
                            className="ml-2 hidden flex-shrink-0 md:inline-flex"
                          />
                        )}
                      </div>
                      <p className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                        <ComputerChip name={project.computerName} />
                        <span className="truncate">{sessionCountLabel}</span>
                        <MailboxProjectBadge projectPath={project.fullPath} />
                      </p>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1">
                {isEditing ? (
                  <>
                    <button
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-green-500 shadow-sm transition-all duration-150 active:scale-90 active:shadow-none dark:bg-green-600"
                      onClick={(event) => {
                        event.stopPropagation();
                        saveProjectName();
                      }}
                    >
                      <Check className="h-4 w-4 text-white" />
                    </button>
                    <button
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-gray-500 shadow-sm transition-all duration-150 active:scale-90 active:shadow-none dark:bg-gray-600"
                      onClick={(event) => {
                        event.stopPropagation();
                        onCancelEditingProject();
                      }}
                    >
                      <X className="h-4 w-4 text-white" />
                    </button>
                  </>
                ) : (
                  <>
                    {reorderGrip}
                    {onCleanupWorktrees && project.isGitRoot && !project.worktreeOf && (
                      <button
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-muted/40 active:scale-90"
                        aria-label={t('cleanup.menuLabel', { defaultValue: 'Clean up worktrees & branches' })}
                        onClick={(event) => {
                          event.stopPropagation();
                          onCleanupWorktrees(project);
                        }}
                      >
                        <GitBranch className="h-4 w-4 text-muted-foreground" />
                      </button>
                    )}
                    {onEditDisplay && (
                      <button
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-muted/40 active:scale-90"
                        aria-label={t('tooltips.projectDisplay', { defaultValue: 'Sidebar display' })}
                        onClick={(event) => {
                          event.stopPropagation();
                          onEditDisplay(project);
                        }}
                      >
                        <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
                      </button>
                    )}
                    <button
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 bg-red-500/10 active:scale-90 dark:border-red-800 dark:bg-red-900/30"
                      onClick={(event) => {
                        event.stopPropagation();
                        onDeleteProject(project);
                      }}
                    >
                      <Trash2 className="h-4 w-4 text-red-600 dark:text-red-400" />
                    </button>

                    <button
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 active:scale-90 dark:border-primary/30 dark:bg-primary/20"
                      onClick={(event) => {
                        event.stopPropagation();
                        onStartEditingProject(project);
                      }}
                    >
                      <Edit3 className="h-4 w-4 text-primary" />
                    </button>

                    <div className="flex h-6 w-6 items-center justify-center rounded-md bg-muted/30">
                      {isExpanded ? (
                        <ChevronDown className="h-3 w-3 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-3 w-3 text-muted-foreground" />
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
        )}

        {!isCompact && alwaysOpen && !isEditing && (
          // naru (2026-11-27, project rail): the panel's one-line head — star, name,
          // computer, counts, a small "New session" and the rest in a ⋯ menu.
          <div
            className="sticky top-0 z-10 flex w-full items-center gap-1.5 bg-background px-1.5 pb-1.5 pt-1"
            data-naru-project={project.projectId}
            data-naru-project-head="rail"
          >
            <button
              type="button"
              className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-accent', !isStarred && 'opacity-50 hover:opacity-100')}
              onClick={toggleStarProject}
              title={isStarred ? t('tooltips.removeFromFavorites') : t('tooltips.addToFavorites')}
            >
              <Star className={cn('h-3.5 w-3.5', isStarred ? 'fill-current text-yellow-600 dark:text-yellow-400' : 'text-muted-foreground')} />
            </button>
            <h3 className="flex min-w-0 items-center gap-1.5 font-heading text-[17px] font-normal leading-tight text-foreground" title={project.fullPath}>
              {projectIconNode}
              <span className="truncate">{project.displayName}</span>
            </h3>
            <ComputerChip name={project.computerName} />
            <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
              {sessionCountDisplay}
              {worktreeCount > 0 && (
                <span className="inline-flex items-center gap-0.5" title={t('worktrees.count', { count: worktreeCount, defaultValue: '{{count}} worktrees' })} data-naru-worktree-count>
                  <GitBranch className="h-3 w-3" aria-hidden />
                  {worktreeCount}
                </span>
              )}
            </span>
            <MailboxProjectBadge projectPath={project.fullPath} />
            <span className="flex-1" />
            <MailboxProjectButton projectPath={project.fullPath} remote={Boolean(project.computerName)} />
            <Button
              size="sm"
              className="h-7 w-7 shrink-0 p-0"
              onClick={() => {
                onProjectSelect(project);
                onNewSession(project);
              }}
              title={t('sessions.newSession')}
              aria-label={t('sessions.newSession')}
              data-naru="rail-new-session"
            >
              <Plus className="h-3.5 w-3.5" />
            </Button>
            <ActionMenu
              label={t('projects.menu.label', { defaultValue: 'Project options' })}
              ariaLabel={t('projects.menu.label', { defaultValue: 'Project options' })}
              icon={MoreHorizontal}
              iconOnly
              portal
              variant="ghost"
              size="icon"
              triggerClassName="h-7 w-7 text-muted-foreground hover:bg-muted"
              menuClassName="w-[220px] rounded-xl p-1.5 shadow-xl"
              items={[
                {
                  key: 'select',
                  label: t('sessions.select'),
                  icon: CheckSquare,
                  onSelect: () => onSetSessionSelection({ projectId: project.projectId, sessionIds: new Set() }),
                },
                ...(showArchiveButton ? [{
                  key: 'archive',
                  label: t('archived.openForProject', { count: archivedTotal, defaultValue: 'Archived sessions ({{count}})' }),
                  icon: Archive,
                  onSelect: () => onShowArchive?.(project.projectId),
                }] : []),
                ...(onCleanupWorktrees && project.isGitRoot && !project.worktreeOf ? [{
                  key: 'cleanup-worktrees',
                  label: t('cleanup.menuLabel', { defaultValue: 'Clean up worktrees & branches' }),
                  icon: GitBranch,
                  onSelect: () => onCleanupWorktrees(project),
                }] : []),
                ...(onEditDisplay ? [{
                  key: 'display',
                  label: t('tooltips.projectDisplay', { defaultValue: 'Sidebar display' }),
                  icon: SlidersHorizontal,
                  onSelect: () => onEditDisplay(project),
                }] : []),
                {
                  key: 'rename',
                  label: t('tooltips.renameProject'),
                  icon: Edit3,
                  onSelect: () => onStartEditingProject(project),
                },
                {
                  key: 'delete',
                  label: t('tooltips.deleteProject'),
                  icon: Trash2,
                  isDanger: true,
                  showDividerBefore: true,
                  onSelect: () => onDeleteProject(project),
                },
              ]}
            />
          </div>
        )}

        {!isCompact && !(alwaysOpen && !isEditing) && (
        <Button
          variant="ghost"
          className={cn(
            'sticky top-0 z-10 flex w-full justify-between p-2 h-auto font-normal hover:bg-accent/50',
            isSelected
              ? 'bg-accent text-accent-foreground'
              : isStarred
                ? 'bg-background hover:bg-accent/50'
                : 'bg-background',
            isStarred &&
              !isSelected &&
              'bg-yellow-50/50 dark:bg-yellow-900/10 hover:bg-yellow-100/50 dark:hover:bg-yellow-900/20',
          )}
          data-naru-project={project.projectId}
          onClick={selectAndToggleProject}
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div
              className={cn(
                'w-6 h-6 flex items-center justify-center rounded cursor-pointer transition-all duration-200',
                isStarred
                  ? 'hover:bg-yellow-50 dark:hover:bg-yellow-900/20'
                  : 'opacity-40 hover:opacity-100 hover:bg-accent',
              )}
              onClick={(event) => {
                event.stopPropagation();
                toggleStarProject();
              }}
              title={isStarred ? t('tooltips.removeFromFavorites') : t('tooltips.addToFavorites')}
            >
              <Star
                className={cn(
                  'w-3 h-3 transition-colors',
                  isStarred
                    ? 'text-yellow-600 dark:text-yellow-400 fill-current'
                    : 'text-muted-foreground',
                )}
              />
            </div>
            <div className="min-w-0 flex-1 text-left">
              {isEditing ? (
                <div className="space-y-1">
                  <input
                    type="text"
                    value={renameDraft}
                    onChange={(event) => onRenameDraftChange(event.target.value)}
                    className="w-full rounded border border-border bg-background px-2 py-1 text-sm text-foreground focus:ring-2 focus:ring-primary/20"
                    placeholder={t('projects.projectNamePlaceholder')}
                    autoFocus
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        saveProjectName();
                      }
                      if (event.key === 'Escape') {
                        // Cancelling the rename must not also close the code editor.
                        event.stopPropagation();
                        onCancelEditingProject();
                      }
                    }}
                  />
                  <div className="truncate text-xs text-muted-foreground" title={project.fullPath}>
                    {project.fullPath}
                  </div>
                </div>
              ) : (
                <div>
                  <div className="flex min-w-0 items-center gap-1.5 font-heading text-sm font-normal text-foreground" title={project.displayName}>
                    {projectIconNode}
                    <span className="truncate">{project.displayName}</span>
                  </div>
                  <div className="flex min-w-0 items-center gap-1 overflow-hidden text-xs text-muted-foreground">
                    <ComputerChip name={project.computerName} />
                    {sessionCountDisplay}
                    {/* naru (M16): new mailbox to-dos, on the count line so the name keeps its room. */}
                    <MailboxProjectBadge projectPath={project.fullPath} className="ml-1" />
                    {worktreeCount > 0 && (
                      <span
                        className="ml-1 inline-flex flex-shrink-0 items-center gap-0.5"
                        title={t('worktrees.count', { count: worktreeCount, defaultValue: '{{count}} worktrees' })}
                        data-naru-worktree-count
                      >
                        <GitBranch className="h-3 w-3" aria-hidden />
                        {worktreeCount}
                      </span>
                    )}
                    {/* The folder, not the whole path: stock clipped the front
                        ("...-test-repos/mainbridge"), which is the unreadable
                        half, and the untruncated span ran under the row's drag
                        handle. The full path is still in the tooltip. */}
                    {parentFolderLabel !== project.displayName && (
                      <span className="ml-1 truncate opacity-60" title={project.fullPath}>
                        {' - '}
                        {parentFolderLabel}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-shrink-0 items-center gap-1">
            {isEditing ? (
              <>
                <div
                  className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-green-600 transition-colors hover:bg-green-50 hover:text-green-700 dark:hover:bg-green-900/20"
                  onClick={(event) => {
                    event.stopPropagation();
                    saveProjectName();
                  }}
                >
                  <Check className="h-3 w-3" />
                </div>
                <div
                  className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-gray-500 transition-colors hover:bg-gray-50 hover:text-gray-700 dark:hover:bg-gray-800"
                  onClick={(event) => {
                    event.stopPropagation();
                    onCancelEditingProject();
                  }}
                >
                  <X className="h-3 w-3" />
                </div>
              </>
            ) : (
              <>
                {reorderGrip}
                <MailboxProjectButton projectPath={project.fullPath} remote={Boolean(project.computerName)} />
                {showArchiveButton && (
                  <div
                    className="touch:opacity-100 flex h-6 w-6 cursor-pointer items-center justify-center rounded opacity-0 transition-all duration-200 hover:bg-accent group-hover:opacity-100"
                    onClick={(event) => {
                      event.stopPropagation();
                      onShowArchive?.(project.projectId);
                    }}
                    title={t('archived.openForProject', { count: archivedTotal, defaultValue: 'Archived sessions ({{count}})' })}
                    aria-label={t('archived.openForProject', { count: archivedTotal, defaultValue: 'Archived sessions ({{count}})' })}
                    data-naru-project-archive-button
                  >
                    <Archive className="h-3 w-3" />
                  </div>
                )}
                {onCleanupWorktrees && project.isGitRoot && !project.worktreeOf && (
                  <div
                    className="touch:opacity-100 flex h-6 w-6 cursor-pointer items-center justify-center rounded opacity-0 transition-all duration-200 hover:bg-accent group-hover:opacity-100"
                    onClick={(event) => {
                      event.stopPropagation();
                      onCleanupWorktrees(project);
                    }}
                    title={t('cleanup.menuLabel', { defaultValue: 'Clean up worktrees & branches' })}
                    aria-label={t('cleanup.menuLabel', { defaultValue: 'Clean up worktrees & branches' })}
                    data-naru-project-cleanup-button
                  >
                    <GitBranch className="h-3 w-3" />
                  </div>
                )}
                {onEditDisplay && (
                  <div
                    className="touch:opacity-100 flex h-6 w-6 cursor-pointer items-center justify-center rounded opacity-0 transition-all duration-200 hover:bg-accent group-hover:opacity-100"
                    onClick={(event) => {
                      event.stopPropagation();
                      onEditDisplay(project);
                    }}
                    title={t('tooltips.projectDisplay', { defaultValue: 'Sidebar display' })}
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                  </div>
                )}
                <div
                  className="touch:opacity-100 flex h-6 w-6 cursor-pointer items-center justify-center rounded opacity-0 transition-all duration-200 hover:bg-accent group-hover:opacity-100"
                  onClick={(event) => {
                    event.stopPropagation();
                    onStartEditingProject(project);
                  }}
                  title={t('tooltips.renameProject')}
                >
                  <Edit3 className="h-3 w-3" />
                </div>
                <div
                  className="touch:opacity-100 flex h-6 w-6 cursor-pointer items-center justify-center rounded opacity-0 transition-all duration-200 hover:bg-red-50 group-hover:opacity-100 dark:hover:bg-red-900/20"
                  onClick={(event) => {
                    event.stopPropagation();
                    onDeleteProject(project);
                  }}
                  title={t('tooltips.deleteProject')}
                >
                  <Trash2 className="h-3 w-3 text-red-600 dark:text-red-400" />
                </div>
                {alwaysOpen ? null : isExpanded ? (
                  <ChevronDown className="h-4 w-4 text-muted-foreground transition-colors group-hover:text-foreground" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-muted-foreground transition-colors group-hover:text-foreground" />
                )}
              </>
            )}
          </div>
        </Button>
        )}
      </div>

      <SidebarProjectSessions
        project={project}
        isExpanded={isExpanded}
        sessions={sessions}
        selectedSession={selectedSession}
        initialSessionsLoaded={initialSessionsLoaded}
        hasMoreSessions={Boolean(project.sessionMeta?.hasMore)}
        isLoadingMoreSessions={isLoadingMoreSessions}
        activeSessions={activeSessions}
        backgroundSessionIds={backgroundSessionIds}
        attentionSessionIds={attentionSessionIds}
        currentTime={currentTime}
        sessionRenameId={sessionRenameId}
        sessionRenameDraft={sessionRenameDraft}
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
        onNewSessionInWorktree={onNewSessionInWorktree}
        onRemoveWorktree={onRemoveWorktree}
        selectedSessionIds={selectedSessionIds}
        onSetSessionSelection={onSetSessionSelection}
        onToggleSessionSelected={onToggleSessionSelected}
        onCancelSessionSelection={onCancelSessionSelection}
        onDeleteSelectedSessions={onDeleteSelectedSessions}
        worktreeGroups={worktreeGroups}
        movedSessionCount={movedSessionCount}
        railPanel={alwaysOpen && !isCompact}
        t={t}
      />
    </div>
  );
}

/**
 * Memoized: a websocket session delta re-renders the sidebar roughly every
 * 0.5-2s during a run, and a rename keystroke re-renders it per character.
 *
 * Both renames are resolved to scalars by SidebarProjectList and the sorted
 * session array is cached per project, so a keystroke changes props on exactly
 * one row and every other row's compare succeeds. See sidebarRowProps.test.tsx.
 */
export default memo(SidebarProjectItem);
