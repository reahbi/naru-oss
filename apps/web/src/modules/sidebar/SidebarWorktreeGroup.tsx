import { useState } from 'react';
import { ChevronDown, ChevronRight, GitBranch, Loader2, Plus, Trash2 } from 'lucide-react';
import type { TFunction } from 'i18next';

import { Button, Tooltip } from '@/shared/ui';
import type { LLMProvider, Project, ProjectSession, SessionWithProvider, SessionWorkTree } from '@/shared/types';
import SidebarSessionItem from '@/modules/sidebar/SidebarSessionItem';
import { useWorktreeStatus } from '@/shared/hooks/useWorktreeStatus';
import { removeWorktreeAtPath, removeWorktreeProject, worktreeRemovalRisk } from '@/modules/sidebar/utils/worktreeActions';

/** One row in the group, with the project it belongs to. */
export type WorktreeGroupRow = { session: SessionWithProvider; project: Project };

type SidebarWorktreeGroupProps = {
  /**
   * The worktree when the app knows it (a project of its own), or null for one
   * Claude went into by itself — then the group only gathers rows of the
   * repository whose work happens there, and has no status of its own until
   * its "+" makes it the app's.
   */
  project: Project | null;
  /** The repository the worktree belongs to. */
  repository: Project;
  /** The worktree's folder, shown on hover. */
  path: string;
  /** Its name with the repository's prefix taken off. */
  label: string;
  /** Rows of the worktree project, then rows of the repository working there, newest first. */
  rows: WorktreeGroupRow[];
  selectedSession: ProjectSession | null;
  initialSessionsLoaded: boolean;
  hasMoreSessions: boolean;
  isLoadingMoreSessions: boolean;
  activeSessions: ReadonlySet<string>;
  backgroundSessionIds: ReadonlySet<string>;
  attentionSessionIds: ReadonlySet<string>;
  currentTime: Date;
  /** The session being renamed, when it is one of these rows. */
  rename: { projectId: string; id: string; draft: string } | null;
  onRenameDraftChange: (draft: string) => void;
  onStartEditingSession: (projectId: string, sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectName: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  onProjectSelect: (project: Project) => void;
  onSessionSelect: (session: SessionWithProvider, projectName: string) => void;
  onDeleteSession: (sessionId: string, sessionTitle: string) => void;
  onArchiveSession: (sessionId: string, sessionTitle: string) => void;
  onForkSession?: (session: SessionWithProvider, options?: { worktree?: boolean }) => void;
  onLoadMoreSessions: (projectId: string) => void;
  onNewSession: (project: Project) => void;
  /** naru: a new conversation in a worktree Claude made, which first becomes the app's. */
  onNewSessionInWorktree: (repository: Project, place: SessionWorkTree) => void;
  onToggleSessionSelected: (projectId: string, sessionId: string) => void;
  t: TFunction;
};

/**
 * naru: one git worktree's conversations, drawn inside the repository's
 * session list.
 *
 * A worktree the app made is a project of its own underneath — its
 * conversations run in its folder exactly as any project's do — so each row
 * here is the ordinary session row, handed its own project. Conversations of
 * the repository that Claude took into a worktree by itself are gathered here
 * too (still the repository's rows), and so is a worktree Claude made, which
 * has no project and therefore no status on its heading; its "+" registers it
 * and so turns it into one of the app's.
 *
 * An app worktree's heading also deletes it, behind a confirmation that says
 * what would be lost (2026-11-19; requirement: an app worktree must be easy to delete too).
 */
export default function SidebarWorktreeGroup({
  project,
  repository,
  path,
  label,
  rows,
  selectedSession,
  initialSessionsLoaded,
  hasMoreSessions,
  isLoadingMoreSessions,
  activeSessions,
  backgroundSessionIds,
  attentionSessionIds,
  currentTime,
  rename,
  onRenameDraftChange,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  onProjectSelect,
  onSessionSelect,
  onDeleteSession,
  onArchiveSession,
  onForkSession,
  onLoadMoreSessions,
  onNewSession,
  onNewSessionInWorktree,
  onToggleSessionSelected,
  t,
}: SidebarWorktreeGroupProps) {
  const [closedByHand, setClosedByHand] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [alsoDeleteBranch, setAlsoDeleteBranch] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  // The open conversation is never folded out of sight.
  const holdsSelectedSession = selectedSession
    ? rows.some((row) => row.session.id === selectedSession.id)
    : false;
  const isOpen = !closedByHand || holdsSelectedSession;
  const ownCount = project ? rows.filter((row) => row.project.projectId === project.projectId).length : 0;
  const total = project ? Number(project.sessionMeta?.total ?? ownCount) + rows.length - ownCount : rows.length;
  // How far the worktree has got, said on its heading: files that differ from
  // the original, or that its work has all been merged. Asked only while the
  // group is open, and followed while one of its conversations is working.
  const isWorking = rows.some(({ session }) => activeSessions.has(session.id) && !backgroundSessionIds.has(session.id));
  // The confirmation says what deleting would lose, so it asks even when folded.
  const { status, reload } = useWorktreeStatus((isOpen || confirmingRemove) && project ? project.projectId : null, isWorking);
  const changedFileCount = status?.changedFileCount ?? 0;
  const newSessionLabel = t('worktrees.newSession', { name: label, defaultValue: 'New session in {{name}}' });
  const removeLabel = t('worktrees.remove', { defaultValue: 'Delete worktree' });
  // A conversation working in the folder is never pulled out from under it.
  // Both app-managed and Claude-created worktree groups can be deleted here.
  const canRemove = !isWorking;
  const removalRisk = project ? worktreeRemovalRisk(status) : 'unknown';
  const branchName = project?.worktreeOf?.branch
    ?? rows.find(({ session }) => session.workTree?.branch)?.session.workTree?.branch
    ?? null;
  const offerDeleteBranchToggle = Boolean(branchName) && (!project || removalRisk === 'unmerged' || removalRisk === 'unknown');

  const startNewSession = () => {
    if (project) {
      onProjectSelect(project);
      onNewSession(project);
      return;
    }
    const branch = rows.find(({ session }) => session.workTree?.branch)?.session.workTree?.branch ?? null;
    onNewSessionInWorktree(repository, { name: label, path, branch });
  };

  const removeWorktree = async () => {
    setIsRemoving(true);
    setRemoveError(null);
    try {
      if (project) {
        await removeWorktreeProject(
          project,
          status,
          offerDeleteBranchToggle ? { deleteBranch: alsoDeleteBranch } : undefined,
        );
      } else {
        await removeWorktreeAtPath(repository, path, { deleteBranch: alsoDeleteBranch });
      }
      setConfirmingRemove(false);
      setAlsoDeleteBranch(false);
      // The open conversation lived in that folder: go back to the repository.
      if (project && selectedSession && rows.some((row) => row.session.id === selectedSession.id && row.project.projectId === project.projectId)) {
        onProjectSelect(repository);
      }
    } catch (error) {
      setRemoveError(error instanceof Error ? error.message : String(error));
      setConfirmingRemove(false);
      if (project) reload();
    } finally {
      setIsRemoving(false);
    }
  };

  return (
    <div data-naru-worktree={project?.projectId ?? path} data-naru-worktree-kind={project ? 'app' : 'claude'}>
      <div className="group/worktree flex items-center gap-1 pt-1.5">
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => setClosedByHand(isOpen)}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-1 text-left text-xs text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {isOpen
            ? <ChevronDown className="h-3 w-3 flex-shrink-0" aria-hidden />
            : <ChevronRight className="h-3 w-3 flex-shrink-0" aria-hidden />}
          <GitBranch className="h-3 w-3 flex-shrink-0 text-primary" aria-hidden />
          <span className="truncate font-medium text-foreground" title={`${label} — ${project?.fullPath ?? path}`}>{label}</span>
          {status?.merged ? (
            <span className="flex-shrink-0 text-green-700 dark:text-green-400" data-naru-worktree-status="merged">
              {t('worktrees.merged', { defaultValue: 'Merged' })}
            </span>
          ) : changedFileCount > 0 ? (
            <span className="flex-shrink-0 rounded bg-muted px-1.5" data-naru-worktree-status="changed">
              {t('worktrees.changed', { count: changedFileCount, defaultValue: '{{count}} changed' })}
            </span>
          ) : null}
          <span className="ml-auto flex-shrink-0 pl-1">{total}</span>
        </button>
        {canRemove && (
          <Tooltip content={removeLabel} position="top">
            <button
              type="button"
              aria-label={`${removeLabel}: ${label}`}
              data-naru="worktree-group-remove"
              onClick={() => {
                setRemoveError(null);
                setAlsoDeleteBranch(false);
                setConfirmingRemove(true);
              }}
              // Takes no room until the heading is pointed at or reached by keyboard, so the name keeps its width.
              className="hidden h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground opacity-70 hover:bg-muted hover:text-destructive hover:opacity-100 focus:outline-none focus-visible:ring-1 focus-visible:ring-ring group-focus-within/worktree:flex group-hover/worktree:flex"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
            </button>
          </Tooltip>
        )}
        <Tooltip content={newSessionLabel} position="top">
          <button
            type="button"
            aria-label={newSessionLabel}
            data-naru="worktree-group-new"
            onClick={startNewSession}
            className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
          </button>
        </Tooltip>
      </div>

      {(confirmingRemove || removeError) && (
        <div className="mx-1 mb-1 mt-0.5 break-keep rounded-md border border-border bg-muted/40 px-2.5 py-2 text-xs" data-naru="worktree-group-remove-confirm">
          {removeError && !confirmingRemove ? (
            <p className="text-destructive">
              {t('worktrees.removeFailed', { message: removeError, defaultValue: 'Could not delete the worktree: {{message}}' })}
            </p>
          ) : (
            <>
              <p className="text-foreground">
                {!project
                  ? t('worktrees.removeConfirmClaude', {
                    defaultValue: 'Delete this worktree folder? Conversations stay in the original project.',
                  })
                  : removalRisk === 'unsaved'
                  ? t('worktrees.removeConfirmUnsaved', {
                    count: status?.uncommittedCount ?? 0,
                    defaultValue: 'Delete this worktree? {{count}} unsaved changes go with it. Its conversations move to the archive.',
                  })
                  : removalRisk === 'unmerged' || removalRisk === 'unknown'
                    ? t('worktrees.removeConfirmUnmerged', {
                      defaultValue: 'Delete this worktree? Work not yet merged stays on its branch. Its conversations move to the archive.',
                    })
                    : t('worktrees.removeConfirm', {
                      defaultValue: 'Delete this worktree? Its conversations move to the archive.',
                    })}
              </p>
              {offerDeleteBranchToggle && (
                <label className="mt-2 flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground">
                  <input
                    type="checkbox"
                    checked={alsoDeleteBranch}
                    onChange={(event) => setAlsoDeleteBranch(event.target.checked)}
                    disabled={isRemoving}
                    data-naru="worktree-group-remove-branch"
                    className="h-3.5 w-3.5 rounded border-border accent-destructive"
                  />
                  <span>
                    {t('worktrees.alsoDeleteBranch', {
                      branch: branchName,
                      defaultValue: 'Also delete branch ({{branch}})',
                    })}
                  </span>
                </label>
              )}
              <div className="mt-2 flex justify-end gap-1.5">
                <Button variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={() => setConfirmingRemove(false)} disabled={isRemoving}>
                  {t('worktrees.keep', { defaultValue: 'Keep it' })}
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  onClick={() => void removeWorktree()}
                  disabled={isRemoving || isWorking}
                  data-naru="worktree-group-remove-yes"
                >
                  {isRemoving && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                  {t('worktrees.removeYes', { defaultValue: 'Delete' })}
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {isOpen && (
        <div className="space-y-1">
          {initialSessionsLoaded && rows.length === 0 && !hasMoreSessions ? (
            <p className="px-3 py-1.5 text-xs text-muted-foreground">{t('sessions.noSessions')}</p>
          ) : (
            rows.map(({ session, project: rowProject }) => (
              <SidebarSessionItem
                key={session.id}
                project={rowProject}
                session={session}
                // The heading already names the worktree.
                hideWorkTree
                selectedSession={selectedSession}
                isProcessing={activeSessions.has(session.id) && !backgroundSessionIds.has(session.id)}
                hasBackgroundWork={backgroundSessionIds.has(session.id)}
                needsAttention={attentionSessionIds.has(session.id)}
                currentTime={currentTime}
                onRenameDraftChange={onRenameDraftChange}
                isEditing={rename?.projectId === rowProject.projectId && rename.id === session.id}
                renameDraft={rename?.projectId === rowProject.projectId && rename.id === session.id ? rename.draft : ''}
                onStartEditingSession={onStartEditingSession}
                onCancelEditingSession={onCancelEditingSession}
                onSaveEditingSession={onSaveEditingSession}
                onProjectSelect={onProjectSelect}
                onSessionSelect={onSessionSelect}
                onDeleteSession={onDeleteSession}
                onArchiveSession={onArchiveSession}
                onForkSession={onForkSession}
                isSelecting={false}
                isChecked={false}
                onToggleSessionSelected={onToggleSessionSelected}
                t={t}
              />
            ))
          )}
          {project && hasMoreSessions && (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-full justify-center text-xs text-muted-foreground hover:text-foreground"
              onClick={() => onLoadMoreSessions(project.projectId)}
              disabled={isLoadingMoreSessions}
            >
              {isLoadingMoreSessions ? t('sessions.loadingSessions') : t('sessions.showMore')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
