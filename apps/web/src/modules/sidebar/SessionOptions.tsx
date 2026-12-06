import { useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import { Check, Edit2, EyeOff, GitBranch, GitFork, MoreHorizontal, Plus, Trash2, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { ActionMenu, Tooltip } from '@/shared/ui';
import { cn } from '@/shared/utils';
import type { LLMProvider } from '@/shared/types';
import { useSessionForkingProviders } from '@/shared/hooks/useProviderCapabilities';
import { useCompactSidebar } from '@/modules/sidebar/hooks/useCompactSidebar';
import { useProviderSessionIdCopy } from '@/modules/sidebar/hooks/useProviderSessionIdCopy';
import { PROVIDER_LABELS } from '@/modules/sidebar/utils/sidebarProjectFormatting';

type SessionOptionsProps = {
  sessionId: string;
  sessionName: string;
  provider: LLMProvider;
  /**
   * The project that owns the session. Null where the row does not know it, in
   * which case rename is withheld rather than guessed — it is keyed by project.
   */
  projectId: string | null;
  /** A running session cannot be deleted or forked, matching the Projects row. */
  isProcessing: boolean;
  isEditing: boolean;
  renameDraft: string;
  onRenameDraftChange: (draft: string) => void;
  onStartEditingSession: (projectId: string, sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectId: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  onDeleteSession: (sessionId: string, sessionTitle: string) => void;
  /** naru: hides the session on one click. Withheld where the row has nowhere to send it (the archive's own rows). */
  onArchiveSession?: (sessionId: string, sessionTitle: string) => void;
  /** Bound by the caller, which owns the session object the fork needs. */
  onFork?: () => void;
  /** naru: continues a copy of the conversation in a git worktree of its own. */
  onForkToWorktree?: () => void;
  /** naru: starts a new conversation in the worktree this one works in; shown left of "hide". */
  onNewInWorktree?: () => void;
  /** Its tooltip, naming the worktree. */
  newInWorktreeLabel?: string;
  /** naru: deletes the linked worktree this single-session row works in (from its "…" menu). */
  onRemoveWorktree?: () => void;
  /** Menu label naming the worktree to delete. */
  removeWorktreeLabel?: string;
  /** naru: lets the row open this menu where it was right-clicked. */
  menuOpenAtRef?: MutableRefObject<((point: { x: number; y: number }) => void) | null>;
  /** Withheld where the row has nowhere to send a delete. */
  canDelete?: boolean;
  className?: string;
  t: TFunction;
};

/**
 * A session row's controls: the options menu, and the inline rename that
 * replaces it while a rename is open.
 *
 * Shared by the Projects list and the Conversations list so the two rows cannot
 * drift — the first cut of the Conversations row copied this markup, which is
 * how two rows end up diverging one fix at a time. Callers keep only what is
 * genuinely theirs: where the controls sit, and whether deleting is offered.
 */
export default function SessionOptions({
  sessionId,
  sessionName,
  provider,
  projectId,
  isProcessing,
  isEditing,
  renameDraft,
  onRenameDraftChange,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  onDeleteSession,
  onArchiveSession,
  onFork,
  onForkToWorktree,
  onNewInWorktree,
  newInWorktreeLabel,
  onRemoveWorktree,
  removeWorktreeLabel,
  menuOpenAtRef,
  canDelete = true,
  className,
  t,
}: SessionOptionsProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // There is no hover on a phone, so the control cannot hide behind one: the
  // Conversations list shows these same rows at every width.
  const isCompact = useCompactSidebar();
  const providerLabel = PROVIDER_LABELS[provider];
  const { copyState, copyLabel, setOptionsOpen, handleCopyAction, isCopyPending, CopyStateIcon } =
    useProviderSessionIdCopy(sessionId, providerLabel, t);

  // Read from the backend capability matrix rather than branching on the
  // provider id here; the request is cached module-side, so every row shares one.
  const forkableProviders = useSessionForkingProviders();
  const canFork = Boolean(onFork) && forkableProviders.has(provider) && !isProcessing;
  // A running session is not hidden from under its own output, the same rule
  // the menu's delete entry applies.
  const canArchive = canDelete && !isProcessing;

  // While editing, dismiss only when the click lands outside the rename panel,
  // matching Escape and the cancel button.
  useEffect(() => {
    if (!isEditing) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      const container = containerRef.current;
      if (container && !container.contains(event.target as Node)) {
        onCancelEditingSession();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [isEditing, onCancelEditingSession]);

  const saveRename = () => {
    if (projectId === null) {
      onCancelEditingSession();
      return;
    }
    onSaveEditingSession(projectId, sessionId, renameDraft, provider);
  };

  return (
    <div ref={containerRef} className={cn('flex items-center gap-1', className)}>
      {isEditing ? (
        <>
          <input
            type="text"
            value={renameDraft}
            onChange={(event) => onRenameDraftChange(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter') {
                saveRename();
              } else if (event.key === 'Escape') {
                onCancelEditingSession();
              }
            }}
            onClick={(event) => event.stopPropagation()}
            className="w-32 rounded border border-border bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
            autoFocus
          />
          <button
            className="flex h-6 w-6 items-center justify-center rounded bg-green-50 hover:bg-green-100 dark:bg-green-900/20 dark:hover:bg-green-900/40"
            onClick={(event) => {
              event.stopPropagation();
              saveRename();
            }}
            title={t('tooltips.save')}
          >
            <Check className="h-3 w-3 text-green-600 dark:text-green-400" />
          </button>
          <button
            className="flex h-6 w-6 items-center justify-center rounded bg-gray-50 hover:bg-gray-100 dark:bg-gray-900/20 dark:hover:bg-gray-900/40"
            onClick={(event) => {
              event.stopPropagation();
              onCancelEditingSession();
            }}
            title={t('tooltips.cancel')}
          >
            <X className="h-3 w-3 text-gray-600 dark:text-gray-400" />
          </button>
        </>
      ) : (
        <>
          {onNewInWorktree && (
            <Tooltip content={newInWorktreeLabel ?? ''} position="top">
              <button
                type="button"
                aria-label={newInWorktreeLabel}
                data-naru="session-row-worktree-new"
                className={cn(
                  'flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-opacity',
                  'hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isCompact ? 'opacity-70' : 'opacity-0 group-hover:opacity-70 hover:opacity-100',
                )}
                onClick={(event) => {
                  // The row underneath is a link to the session; this opens a new one instead.
                  event.preventDefault();
                  event.stopPropagation();
                  onNewInWorktree();
                }}
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          )}
          {canArchive && onArchiveSession && (
            <Tooltip content={t('sessions.hide', 'Hide from naru')} position="top">
              <button
                type="button"
                aria-label={`${t('sessions.hide', 'Hide from naru')}: ${sessionName}`}
                className={cn(
                  'flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-opacity',
                  'hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isCompact ? 'opacity-70' : 'opacity-0 group-hover:opacity-70 hover:opacity-100',
                )}
                onClick={(event) => {
                  // The row underneath is a link to the session; hiding it must
                  // not also open it on the way out.
                  event.preventDefault();
                  event.stopPropagation();
                  onArchiveSession(sessionId, sessionName);
                }}
              >
                <EyeOff className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          )}
          <ActionMenu
            label="Session options"
            ariaLabel={`Session options for ${sessionName}`}
            icon={MoreHorizontal}
            iconOnly
            portal
            variant="ghost"
            size="icon"
            onOpenChange={setOptionsOpen}
            openAtRef={menuOpenAtRef}
            triggerClassName="h-7 w-7 text-muted-foreground opacity-70 hover:bg-muted hover:opacity-100"
            menuClassName="w-[260px] rounded-xl p-1.5 shadow-xl"
            header={(
              <div className="mb-1 border-b border-border px-3 py-2">
                <p className="truncate text-xs font-medium text-foreground" title={sessionName}>
                  {sessionName}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {providerLabel} {t('sessions.menu.sessionWord', 'session')}
                </p>
              </div>
            )}
            items={[
              ...(projectId !== null ? [{
                key: 'rename',
                label: t('sessions.menu.rename', 'Rename session'),
                icon: Edit2,
                onSelect: () => onStartEditingSession(projectId, sessionId, sessionName),
              }] : []),
              {
                key: 'copy',
                label: copyLabel,
                description: copyState === 'error' ? t('sessions.copyId.retry', 'Click to try again.') : undefined,
                icon: CopyStateIcon,
                loading: isCopyPending,
                closeOnSelect: false,
                onSelect: handleCopyAction,
              },
              ...(canFork && onFork ? [{
                key: 'fork',
                label: t('sessions.menu.fork', 'Fork session'),
                description: t('sessions.menu.forkDescription', 'Continue from a copy, leaving this one untouched.'),
                icon: GitFork,
                onSelect: onFork,
              }] : []),
              ...(canFork && onForkToWorktree ? [{
                key: 'fork-worktree',
                label: t('sessions.menu.forkToWorktree', 'Split off into a worktree'),
                description: t(
                  'sessions.menu.forkToWorktreeDescription',
                  'Continue a copy in a worktree. This conversation stays as it is.',
                ),
                icon: GitBranch,
                onSelect: onForkToWorktree,
              }] : []),
              ...(onRemoveWorktree && !isProcessing ? [{
                key: 'remove-worktree',
                label: removeWorktreeLabel ?? t('worktrees.remove', 'Delete worktree'),
                icon: Trash2,
                isDanger: true,
                showDividerBefore: true,
                onSelect: onRemoveWorktree,
              }] : []),
              ...(canDelete && !isProcessing ? [{
                key: 'delete',
                label: t('sessions.menu.delete', 'Archive or delete session'),
                icon: Trash2,
                isDanger: true,
                showDividerBefore: !(onRemoveWorktree && !isProcessing),
                onSelect: () => onDeleteSession(sessionId, sessionName),
              }] : []),
            ]}
          />
        </>
      )}
    </div>
  );
}
