import { Check, GitBranch, Globe, Plus, RefreshCw, Search, Sparkles, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ConfirmationRequest, GitLocalBranchInfo, GitRemoteStatus } from '@/shared/types';
import NewBranchModal from '@/modules/git-panel/modals/NewBranchModal';

type BranchesViewProps = {
  isMobile: boolean;
  isLoading: boolean;
  currentBranch: string;
  localBranches: string[];
  remoteBranches: string[];
  branchDetails?: GitLocalBranchInfo[];
  remoteStatus: GitRemoteStatus | null;
  isCreatingBranch: boolean;
  isPruningRemotes?: boolean;
  onSwitchBranch: (branchName: string) => Promise<boolean>;
  onCreateBranch: (branchName: string) => Promise<boolean>;
  onDeleteBranch: (branchName: string, force?: boolean) => Promise<boolean>;
  onDeleteBranches?: (branchNames: string[], force?: boolean) => Promise<boolean>;
  onPruneRemotes?: () => Promise<void>;
  onRequestConfirmation: (request: ConfirmationRequest) => void;
};

// ---------------------------------------------------------------------------
// Branch row
// ---------------------------------------------------------------------------

type BranchRowProps = {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  isMerged: boolean;
  inWorktree: boolean;
  aheadCount: number;
  behindCount: number;
  isMobile: boolean;
  onSwitch: () => void;
  onDelete: () => void;
};

function BranchRow({ name, isCurrent, isRemote, isMerged, inWorktree, aheadCount, behindCount, isMobile, onSwitch, onDelete }: BranchRowProps) {
  const { t } = useTranslation();
  return (
    <div
      className={`group flex items-center gap-3 border-b border-border/40 px-4 transition-colors hover:bg-accent/40 ${
        isMobile ? 'py-2.5' : 'py-3'
      } ${isCurrent ? 'bg-primary/5' : ''}`}
    >
      {/* Branch icon */}
      <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${
        isCurrent
          ? 'border-primary/30 bg-primary/10 text-primary'
          : isRemote
          ? 'border-border bg-muted text-muted-foreground'
          : 'border-border bg-muted/50 text-muted-foreground'
      }`}>
        {isRemote ? <Globe className="h-3.5 w-3.5" /> : <GitBranch className="h-3.5 w-3.5" />}
      </div>

      {/* Name + pills */}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-center gap-2">
          <span className={`truncate text-sm font-medium ${isCurrent ? 'text-foreground' : 'text-foreground/80'}`}>
            {name}
          </span>
          {isCurrent && (
            <span className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 text-xs font-semibold text-primary">
              {t('git:branches.current')}
            </span>
          )}
          {!isCurrent && !isRemote && inWorktree && (
            <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
              {t('git:branches.inWorktreeBadge', { defaultValue: 'worktree' })}
            </span>
          )}
          {!isCurrent && !isRemote && !inWorktree && isMerged && (
            <span className="shrink-0 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-xs text-emerald-700 dark:text-emerald-300">
              {t('git:branches.mergedBadge', { defaultValue: 'merged' })}
            </span>
          )}
          {isRemote && !isCurrent && (
            <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
              {t('git:branches.remoteBadge')}
            </span>
          )}
        </div>
        {/* Ahead/behind — only meaningful for the current branch */}
        {isCurrent && (aheadCount > 0 || behindCount > 0) && (
          <div className="flex items-center gap-2 text-xs">
            {aheadCount > 0 && (
              <span className="text-green-600 dark:text-green-400">{t('git:branches.ahead', { n: aheadCount })}</span>
            )}
            {behindCount > 0 && (
              <span className="text-primary">{t('git:branches.behind', { n: behindCount })}</span>
            )}
          </div>
        )}
      </div>

      {/* Actions */}
      <div className={`flex shrink-0 items-center gap-1 ${isCurrent ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'} transition-opacity`}>
        {isCurrent ? (
          <Check className="h-4 w-4 text-primary" />
        ) : !isRemote ? (
          <>
            <button
              onClick={onSwitch}
              disabled={inWorktree}
              className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
              title={inWorktree ? t('git:branches.inWorktreeHint', { defaultValue: 'Checked out in another worktree' }) : t('git:branches.switchTo', { name })}
            >
              {t('git:branches.switch')}
            </button>
            <button
              onClick={onDelete}
              disabled={inWorktree}
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40"
              title={inWorktree ? t('git:branches.deleteWorktreeFirst', { defaultValue: 'Remove its worktree first' }) : t('git:branches.deleteTo', { name })}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Section header
// ---------------------------------------------------------------------------

function SectionHeader({ label, count, action }: { label: string; count: number; action?: React.ReactNode }) {
  return (
    <div className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-background/95 px-4 py-2 backdrop-blur-sm">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{count}</span>
      </div>
      {action}
    </div>
  );
}

// ---------------------------------------------------------------------------
// BranchesView
// ---------------------------------------------------------------------------

/** Rendered by GitPanel for the Branches tab, listing local and remote branches with switch/create/delete actions. */
export default function BranchesView({
  isMobile,
  isLoading,
  currentBranch,
  localBranches,
  remoteBranches,
  branchDetails = [],
  remoteStatus,
  isCreatingBranch,
  isPruningRemotes = false,
  onSwitchBranch,
  onCreateBranch,
  onDeleteBranch,
  onDeleteBranches,
  onPruneRemotes,
  onRequestConfirmation,
}: BranchesViewProps) {
  const { t } = useTranslation();
  const [showNewBranchModal, setShowNewBranchModal] = useState(false);
  const [branchSearchQuery, setBranchSearchQuery] = useState('');

  const aheadCount = remoteStatus?.ahead ?? 0;
  const behindCount = remoteStatus?.behind ?? 0;

  const detailByName = useMemo(() => {
    const map = new Map<string, GitLocalBranchInfo>();
    for (const detail of branchDetails) {
      map.set(detail.name, detail);
    }
    return map;
  }, [branchDetails]);

  const cleanableMergedBranches = useMemo(
    () => branchDetails.filter((detail) => !detail.isCurrent && detail.isMerged && !detail.worktreePath).map((detail) => detail.name),
    [branchDetails],
  );

  const normalizedQuery = branchSearchQuery.trim().toLowerCase();
  const filteredLocalBranches = useMemo(
    () => (normalizedQuery ? localBranches.filter((branch) => branch.toLowerCase().includes(normalizedQuery)) : localBranches),
    [localBranches, normalizedQuery],
  );
  const filteredRemoteBranches = useMemo(
    () => (normalizedQuery ? remoteBranches.filter((branch) => branch.toLowerCase().includes(normalizedQuery)) : remoteBranches),
    [normalizedQuery, remoteBranches],
  );

  const requestSwitch = (branch: string) => {
    onRequestConfirmation({
      type: 'commit', // reuse neutral type for switch
      message: t('git:branches.confirmSwitch', { branch }),
      onConfirm: () => void onSwitchBranch(branch),
    });
  };

  const requestDelete = (branch: string) => {
    onRequestConfirmation({
      type: 'deleteBranch',
      message: t('git:branches.confirmDelete', { branch }),
      onConfirm: () => void onDeleteBranch(branch),
      alternateConfirmation: {
        label: t('git:branches.forceDeleteLabel'),
        description: t('git:branches.forceDeleteDescription'),
        actionLabel: t('git:branches.forceDelete'),
        onConfirm: () => void onDeleteBranch(branch, true),
      },
    });
  };

  const requestCleanMerged = () => {
    if (!onDeleteBranches || cleanableMergedBranches.length === 0) return;
    onRequestConfirmation({
      type: 'deleteBranch',
      message: t('git:branches.confirmCleanMerged', {
        count: cleanableMergedBranches.length,
        branches: cleanableMergedBranches.join(', '),
        defaultValue: 'Delete {{count}} branches already merged into the current branch?\n{{branches}}',
      }),
      onConfirm: () => void onDeleteBranches(cleanableMergedBranches, false),
    });
  };

  if (isLoading && localBranches.length === 0) {
    return (
      <div className="flex h-32 items-center justify-center">
        <RefreshCw className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* Create & cleanup buttons */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 px-4 py-2.5">
        <span className="text-sm text-muted-foreground">
          {remoteBranches.length > 0
            ? t('git:branches.summaryLocalRemote', { local: localBranches.length, remote: remoteBranches.length })
            : t('git:branches.summaryLocal', { n: localBranches.length })}
        </span>
        <div className="flex items-center gap-1.5">
          {onDeleteBranches && cleanableMergedBranches.length > 0 && (
            <button
              onClick={requestCleanMerged}
              className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {t('git:branches.cleanMerged', {
                count: cleanableMergedBranches.length,
                defaultValue: 'Clean {{count}} merged',
              })}
            </button>
          )}
          <button
            onClick={() => setShowNewBranchModal(true)}
            className="flex items-center gap-1.5 rounded-lg bg-primary/10 px-3 py-1.5 text-sm font-medium text-primary transition-colors hover:bg-primary/20"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('git:branches.newBranch')}
          </button>
        </div>
      </div>

      {/* Branch search */}
      <div className="flex items-center gap-2 border-b border-border/40 px-4 py-2">
        <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <input
          type="text"
          value={branchSearchQuery}
          onChange={(event) => setBranchSearchQuery(event.target.value)}
          placeholder={t('git:branches.searchBranches')}
          className="w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
        {branchSearchQuery && (
          <button
            onClick={() => setBranchSearchQuery('')}
            className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
            title={t('git:branches.clearSearch')}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Branch list */}
      <div className="flex-1 overflow-y-auto">
        {filteredLocalBranches.length > 0 && (
          <>
            <SectionHeader label={t('git:branches.localSection')} count={filteredLocalBranches.length} />
            {filteredLocalBranches.map((branch) => {
              const detail = detailByName.get(branch);
              return (
                <BranchRow
                  key={`local:${branch}`}
                  name={branch}
                  isCurrent={branch === currentBranch}
                  isRemote={false}
                  isMerged={Boolean(detail?.isMerged)}
                  inWorktree={Boolean(detail?.worktreePath)}
                  aheadCount={branch === currentBranch ? aheadCount : 0}
                  behindCount={branch === currentBranch ? behindCount : 0}
                  isMobile={isMobile}
                  onSwitch={() => requestSwitch(branch)}
                  onDelete={() => requestDelete(branch)}
                />
              );
            })}
          </>
        )}

        {filteredRemoteBranches.length > 0 && (
          <>
            <SectionHeader
              label={t('git:branches.remoteSection')}
              count={filteredRemoteBranches.length}
              action={onPruneRemotes ? (
                <button
                  onClick={() => void onPruneRemotes()}
                  disabled={isPruningRemotes}
                  className="flex items-center gap-1 rounded px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${isPruningRemotes ? 'animate-spin' : ''}`} />
                  {t('git:branches.pruneRemotes', { defaultValue: 'Prune stale' })}
                </button>
              ) : undefined}
            />
            {filteredRemoteBranches.map((branch) => (
              <BranchRow
                key={`remote:${branch}`}
                name={branch}
                isCurrent={false}
                isRemote={true}
                isMerged={false}
                inWorktree={false}
                aheadCount={0}
                behindCount={0}
                isMobile={isMobile}
                onSwitch={() => requestSwitch(branch)}
                onDelete={() => requestDelete(branch)}
              />
            ))}
          </>
        )}

        {filteredLocalBranches.length === 0 && filteredRemoteBranches.length === 0 && (
          <div className="flex h-32 flex-col items-center justify-center gap-2 text-muted-foreground">
            <GitBranch className="h-10 w-10 opacity-30" />
            <p className="text-sm">{normalizedQuery ? t('git:branches.noMatch') : t('git:branches.noneFound')}</p>
          </div>
        )}
      </div>

      <NewBranchModal
        isOpen={showNewBranchModal}
        currentBranch={currentBranch}
        isCreatingBranch={isCreatingBranch}
        onClose={() => setShowNewBranchModal(false)}
        onCreateBranch={onCreateBranch}
      />
    </div>
  );
}
