import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, GitBranch, GitMerge, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import { Button } from '@/shared/ui';
import type { Project } from '@/shared/types';
import { useWorktreeStatus } from '@/shared/hooks/useWorktreeStatus';
import { PROJECTS_CHANGED_EVENT } from '@/shared/naruComputer';

type WorktreeBarProps = {
  /** The worktree, which is the conversation's project. */
  project: Project;
  /** Its name with the repository's prefix taken off. */
  label: string;
  /** A turn is running in this conversation. */
  isProcessing: boolean;
  /** Asks Claude, in this conversation, to merge the worktree into the original. */
  onMerge: () => void;
  /** Opens the source-control tab; omitted where there is none to open. */
  onShowChanges?: () => void;
  /** Called once the worktree is gone, to leave the conversation that lived in it. */
  onRemoved: () => void;
};

/**
 * naru: the strip above a conversation that works in a git worktree.
 *
 * It answers the two questions such a conversation raises — is this work kept
 * apart, and how does it get back — with one line and one button. The button
 * does not merge anything itself: it sends the request into the conversation,
 * where Claude saves the work, reconciles it with the original, checks it and
 * only then merges (see claude-worktree-instructions.ts).
 *
 * Deleting the worktree is the one step kept for the person, behind a second
 * click: it removes the folder this conversation runs in and cannot be undone.
 *
 * Mount it with the worktree's projectId as `key`: its "are you sure" state
 * belongs to one worktree and must not carry over to the next conversation.
 */
export default function WorktreeBar({
  project,
  label,
  isProcessing,
  onMerge,
  onShowChanges,
  onRemoved,
}: WorktreeBarProps) {
  const { t } = useTranslation('chat');
  const { status, reload } = useWorktreeStatus(project.projectId, isProcessing);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  // A worktree is first named after the opening words of the request, and takes
  // the conversation's title once Claude has written one — which is by the end
  // of the first turn. The project list is where the new name arrives.
  const wasProcessingRef = useRef(isProcessing);
  useEffect(() => {
    if (wasProcessingRef.current && !isProcessing) {
      window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT));
    }
    wasProcessingRef.current = isProcessing;
  }, [isProcessing]);

  const removeWorktree = useCallback(async () => {
    setIsRemoving(true);
    setRemoveError(null);
    try {
      const response = await api.worktrees.remove(project.projectId, project.fullPath, { deleteBranch: true });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.error?.message || `HTTP ${response.status}`);
      }
      onRemoved();
    } catch (error) {
      setRemoveError(error instanceof Error ? error.message : String(error));
      setConfirmingRemove(false);
      reload();
    } finally {
      setIsRemoving(false);
    }
  }, [onRemoved, project.fullPath, project.projectId, reload]);

  if (status && !status.linked) {
    return null;
  }

  const changedFileCount = status?.changedFileCount ?? 0;
  const hasWork = Boolean(status) && (status!.ahead > 0 || status!.uncommittedCount > 0);
  const isMerged = Boolean(status?.merged) && !isProcessing;
  const canRemove = Boolean(status) && !isProcessing && !hasWork;

  let statusText: string;
  if (isMerged) {
    statusText = t('worktree.merged', { defaultValue: 'Merged into the original' });
  } else if (changedFileCount > 0) {
    statusText = t('worktree.changed', {
      count: changedFileCount,
      defaultValue: 'Working in a worktree · {{count}} files changed',
    });
  } else if (isProcessing || !status) {
    statusText = t('worktree.working', { defaultValue: 'Working in a worktree' });
  } else {
    statusText = t('worktree.untouched', { defaultValue: 'Working in a worktree · nothing changed yet' });
  }

  return (
    <div
      className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-muted/40 px-4 py-2 text-[13px]"
      data-naru="worktree-bar"
      data-naru-worktree-state={isMerged ? 'merged' : hasWork ? 'changed' : 'untouched'}
    >
      {isMerged
        ? <Check className="h-3.5 w-3.5 flex-shrink-0 text-green-600 dark:text-green-400" aria-hidden />
        : <GitBranch className="h-3.5 w-3.5 flex-shrink-0 text-primary" aria-hidden />}
      <span className="min-w-0 truncate font-semibold text-foreground" title={project.fullPath}>{label}</span>

      {confirmingRemove ? (
        <>
          <span className="min-w-0 flex-1 text-foreground">
            {t('worktree.removeConfirm', {
              defaultValue: 'Delete this worktree? What was merged stays in the original, and its conversations move to the archive.',
            })}
          </span>
          <Button variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={() => setConfirmingRemove(false)} disabled={isRemoving}>
            {t('worktree.keep', { defaultValue: 'Keep it' })}
          </Button>
          <Button variant="destructive" size="sm" className="h-7 gap-1.5 px-2.5 text-xs" onClick={() => void removeWorktree()} disabled={isRemoving}>
            {isRemoving && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
            {t('worktree.remove', { defaultValue: 'Delete' })}
          </Button>
        </>
      ) : (
        <>
          <span className={isMerged ? 'min-w-0 flex-1 text-green-700 dark:text-green-400' : 'min-w-0 flex-1 text-muted-foreground'}>
            {removeError
              ? t('worktree.removeFailed', { message: removeError, defaultValue: 'Could not delete the worktree: {{message}}' })
              : statusText}
          </span>
          {onShowChanges && hasWork && (
            <Button variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={onShowChanges}>
              {t('worktree.showChanges', { defaultValue: 'See changes' })}
            </Button>
          )}
          {canRemove && (
            <Button variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={() => setConfirmingRemove(true)} data-naru="worktree-remove">
              {t('worktree.removeWorktree', { defaultValue: 'Delete worktree' })}
            </Button>
          )}
          {!isMerged && (
            <Button
              variant="default"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={onMerge}
              disabled={isProcessing || !hasWork}
              title={isProcessing ? t('worktree.mergeAfterTurn', { defaultValue: 'Available when this turn ends' }) : undefined}
              data-naru="worktree-merge"
            >
              <GitMerge className="h-3.5 w-3.5" aria-hidden />
              {t('worktree.merge', { defaultValue: 'Merge into the original' })}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
