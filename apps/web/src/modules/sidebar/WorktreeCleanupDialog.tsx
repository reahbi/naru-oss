import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, Check, GitBranch, GitFork, Loader2, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import { Button, Dialog, DialogContent, DialogTitle } from '@/shared/ui';
import { PROJECTS_CHANGED_EVENT } from '@/shared/naruComputer';
import type {
  GitDeleteBranchesResponse,
  GitLocalBranchInfo,
  GitOperationResponse,
  Project,
  SessionWorkTree,
  WorktreeInfo,
} from '@/shared/types';
import { removeWorktreeAtPath } from '@/modules/sidebar/utils/worktreeActions';

type WorktreeCleanupDialogProps = {
  project: Project | null;
  /** Paths of worktrees that currently have a running conversation (locked from deletion). */
  busyWorktreePaths?: ReadonlySet<string>;
  onClose: () => void;
  /** Called if the currently open worktree was removed, so selection can fall back to the repository. */
  onWorktreeRemoved?: (removedPath: string) => void;
};

type BranchesPayload = {
  error?: string;
  localBranches?: string[];
  remoteBranches?: string[];
  branchDetails?: GitLocalBranchInfo[];
};

type WorktreesPayload = {
  success?: boolean;
  data?: {
    repositoryRoot: string;
    baseBranch: string | null;
    worktrees: WorktreeInfo[];
  };
  error?: { message?: string };
};

function shortPathTail(fullPath: string): string {
  const parts = fullPath.split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join('/') || fullPath;
}

function normalizeComparablePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * naru: sidebar cleanup dialog opened from a project's "…" menu.
 * Lists linked worktrees (both app-created and AI-created) and leftover local
 * branches in one place so users in simple mode (where the Git tab is hidden)
 * can clean up without leaving the sidebar.
 */
export default function WorktreeCleanupDialog({
  project,
  busyWorktreePaths,
  onClose,
  onWorktreeRemoved,
}: WorktreeCleanupDialogProps) {
  const { t } = useTranslation('sidebar');
  const [isLoading, setIsLoading] = useState(false);
  const [baseBranch, setBaseBranch] = useState<string | null>(null);
  const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([]);
  const [branchDetails, setBranchDetails] = useState<GitLocalBranchInfo[]>([]);
  const [remoteBranchCount, setRemoteBranchCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [confirmWorktreePath, setConfirmWorktreePath] = useState<string | null>(null);
  const [deleteWorktreeBranch, setDeleteWorktreeBranch] = useState(false);
  const [confirmCleanWorktreesBulk, setConfirmCleanWorktreesBulk] = useState(false);
  const [confirmBranchName, setConfirmBranchName] = useState<string | null>(null);
  const [confirmMergedBulk, setConfirmMergedBulk] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const normalizedBusyPaths = useMemo(() => {
    const set = new Set<string>();
    if (busyWorktreePaths) {
      for (const item of busyWorktreePaths) {
        set.add(normalizeComparablePath(item));
      }
    }
    return set;
  }, [busyWorktreePaths]);

  const loadData = useCallback(async (target: Project) => {
    setIsLoading(true);
    setError(null);
    try {
      const [wtResponse, brResponse] = await Promise.all([
        api.worktrees.list(target.projectId),
        api.git.branches(target.projectId),
      ]);

      const wtPayload = (await wtResponse.json().catch(() => null)) as WorktreesPayload | null;
      const brPayload = (await brResponse.json().catch(() => null)) as BranchesPayload | null;

      if (wtResponse.ok && wtPayload?.data?.worktrees) {
        setBaseBranch(wtPayload.data.baseBranch ?? null);
        setWorktrees(wtPayload.data.worktrees.filter((entry) => !entry.isMain));
      } else {
        setBaseBranch(null);
        setWorktrees([]);
        if (wtPayload?.error?.message) {
          setError(wtPayload.error.message);
        }
      }

      if (brResponse.ok && brPayload && !brPayload.error) {
        if (Array.isArray(brPayload.branchDetails)) {
          setBranchDetails(brPayload.branchDetails);
        } else {
          const fallback = (brPayload.localBranches ?? []).map((name) => ({
            name,
            isCurrent: false,
            isMerged: false,
            worktreePath: null,
            lastCommitDate: null,
            lastCommitSubject: null,
          }));
          setBranchDetails(fallback);
        }
        setRemoteBranchCount(brPayload.remoteBranches?.length ?? 0);
      } else {
        setBranchDetails([]);
        setRemoteBranchCount(0);
        if (brPayload?.error) {
          setError((prev) => prev ?? brPayload.error ?? null);
        }
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!project) {
      setBaseBranch(null);
      setWorktrees([]);
      setBranchDetails([]);
      setRemoteBranchCount(0);
      setError(null);
      setNotice(null);
      setConfirmWorktreePath(null);
      setConfirmCleanWorktreesBulk(false);
      setConfirmBranchName(null);
      setConfirmMergedBulk(false);
      return;
    }
    setNotice(null);
    setConfirmWorktreePath(null);
    setConfirmCleanWorktreesBulk(false);
    setConfirmBranchName(null);
    setConfirmMergedBulk(false);
    void loadData(project);
  }, [loadData, project]);

  // Strict safety predicate: require a real baseBranch and a non-detached, unlocked,
  // live branch different from baseBranch with zero dirty changes, zero unmerged commits,
  // and no running conversation. Detached HEADs report ahead=0 and are never bulk-deleted.
  const cleanableWorktrees = useMemo(
    () => worktrees.filter((worktree) => (
      Boolean(baseBranch)
      && !worktree.isDetached
      && !worktree.isLocked
      && !worktree.isPrunable
      && Boolean(worktree.branch)
      && worktree.branch !== baseBranch
      && worktree.changedFileCount === 0
      && worktree.ahead === 0
      && !normalizedBusyPaths.has(normalizeComparablePath(worktree.path))
    )),
    [baseBranch, normalizedBusyPaths, worktrees],
  );

  const otherBranches = useMemo(
    () => branchDetails.filter((branch) => !branch.isCurrent),
    [branchDetails],
  );
  const cleanableMergedBranches = useMemo(
    () => otherBranches.filter((branch) => branch.isMerged && !branch.worktreePath),
    [otherBranches],
  );

  const openWorktreeConfirm = (worktree: WorktreeInfo) => {
    setConfirmBranchName(null);
    setConfirmMergedBulk(false);
    setConfirmCleanWorktreesBulk(false);
    setConfirmWorktreePath(worktree.path);
    // Default to deleting the branch only when no unmerged commits or dirty edits remain.
    const isCleanAndMerged = Boolean(baseBranch)
      && !worktree.isDetached
      && worktree.ahead === 0
      && worktree.changedFileCount === 0;
    setDeleteWorktreeBranch(Boolean(worktree.branch) && isCleanAndMerged);
  };

  const handleCleanCleanWorktrees = async () => {
    if (!project || cleanableWorktrees.length === 0) return;
    setBusyKey('bulk:worktrees');
    setError(null);
    setNotice(null);
    let removedCount = 0;
    const failures: string[] = [];
    try {
      for (const worktree of cleanableWorktrees) {
        try {
          const response = await api.worktrees.remove(project.projectId, worktree.path, {
            force: true,
            deleteBranch: true,
          });
          if (!response.ok) {
            const payload = await response.json().catch(() => null);
            throw new Error(payload?.error?.message || payload?.message || `HTTP ${response.status}`);
          }
          removedCount += 1;
          onWorktreeRemoved?.(worktree.path);
        } catch (caught) {
          const name = worktree.branch ?? shortPathTail(worktree.path);
          failures.push(`${name}: ${caught instanceof Error ? caught.message : String(caught)}`);
        }
      }
      setConfirmCleanWorktreesBulk(false);
      if (removedCount > 0) {
        window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT));
        setNotice(t('cleanup.worktreesBulkDone', {
          count: removedCount,
          defaultValue: 'Cleaned up {{count}} clean worktrees.',
        }));
      }
      if (failures.length > 0) {
        setError(failures.join(' / '));
      }
      await loadData(project);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemoveWorktree = async (worktree: WorktreeInfo) => {
    if (!project) return;
    setBusyKey(`wt:${worktree.path}`);
    setError(null);
    setNotice(null);
    try {
      await removeWorktreeAtPath(project, worktree.path, {
        deleteBranch: Boolean(worktree.branch) && deleteWorktreeBranch,
      });
      setConfirmWorktreePath(null);
      onWorktreeRemoved?.(worktree.path);
      setNotice(t('cleanup.worktreeRemoved', {
        name: worktree.branch ?? shortPathTail(worktree.path),
        defaultValue: 'Removed worktree {{name}}.',
      }));
      await loadData(project);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteBranch = async (branch: GitLocalBranchInfo, force: boolean) => {
    if (!project) return;
    setBusyKey(`br:${branch.name}`);
    setError(null);
    setNotice(null);
    try {
      const response = await api.git.deleteBranch(project.projectId, branch.name, force);
      const data = (await response.json().catch(() => null)) as GitOperationResponse | null;
      if (!response.ok || !data?.success) {
        throw new Error(data?.error || `HTTP ${response.status}`);
      }
      setConfirmBranchName(null);
      window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT));
      setNotice(t('cleanup.branchRemoved', {
        name: branch.name,
        defaultValue: 'Deleted branch {{name}}.',
      }));
      await loadData(project);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCleanMergedBranches = async () => {
    if (!project || cleanableMergedBranches.length === 0) return;
    setBusyKey('bulk:merged');
    setError(null);
    setNotice(null);
    try {
      const names = cleanableMergedBranches.map((branch) => branch.name);
      const response = await api.git.deleteBranches(project.projectId, names, false);
      const data = (await response.json().catch(() => null)) as GitDeleteBranchesResponse | null;
      if (!response.ok) {
        throw new Error(data?.error || `HTTP ${response.status}`);
      }
      const deletedCount = data?.deleted?.length ?? 0;
      const failedCount = data?.failed?.length ?? 0;
      setConfirmMergedBulk(false);
      window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT));
      if (deletedCount > 0) {
        setNotice(t('cleanup.mergedBulkDone', {
          count: deletedCount,
          defaultValue: 'Cleaned up {{count}} merged branches.',
        }));
      }
      if (failedCount > 0 && data?.failed) {
        setError(data.failed.map((item) => `${item.branch}: ${item.error}`).join(' / '));
      }
      await loadData(project);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusyKey(null);
    }
  };

  const handlePruneRemotes = async () => {
    if (!project) return;
    setBusyKey('prune:remotes');
    setError(null);
    setNotice(null);
    try {
      const response = await api.git.fetch(project.projectId, { prune: true });
      const data = (await response.json().catch(() => null)) as GitOperationResponse | null;
      if (!response.ok || !data?.success) {
        throw new Error(data?.error || `HTTP ${response.status}`);
      }
      setNotice(t('cleanup.prunedRemotes', {
        defaultValue: 'Cleaned up stale remote branch references.',
      }));
      await loadData(project);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusyKey(null);
    }
  };

  const isEmpty = !isLoading && worktrees.length === 0 && otherBranches.length === 0;

  return (
    <Dialog open={project !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        aria-describedby="worktree-cleanup-dialog-description"
        className="flex max-h-[82vh] max-w-lg flex-col overflow-hidden p-5"
        data-naru="worktree-cleanup-dialog"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <DialogTitle className="not-sr-only flex items-center gap-1.5 text-base font-semibold text-foreground">
              <GitBranch className="h-4 w-4 shrink-0 text-primary" aria-hidden />
              <span>{t('cleanup.title', { defaultValue: 'Clean up worktrees & branches' })}</span>
              {project ? <span className="truncate font-normal text-muted-foreground">· {project.displayName}</span> : null}
            </DialogTitle>
            <p id="worktree-cleanup-dialog-description" className="mt-1 text-xs text-muted-foreground">
              {t('cleanup.description', {
                defaultValue: 'Review open worktrees and leftover branches in this project and remove the ones you no longer need.',
              })}
            </p>
          </div>
          {project && (
            <button
              type="button"
              onClick={() => void loadData(project)}
              disabled={isLoading || busyKey !== null}
              aria-label={t('actions.refresh', { defaultValue: 'Refresh' })}
              title={t('actions.refresh', { defaultValue: 'Refresh' })}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 break-words">{error}</span>
          </div>
        )}

        {notice && (
          <div className="mt-3 flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">{notice}</span>
          </div>
        )}

        <div className="mt-4 min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
          {isLoading && worktrees.length === 0 && otherBranches.length === 0 ? (
            <div className="flex items-center justify-center py-10 text-xs text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
              {t('cleanup.loading', { defaultValue: 'Checking worktrees and branches…' })}
            </div>
          ) : isEmpty ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border px-4 py-8 text-center">
              <Sparkles className="mb-2 h-7 w-7 text-muted-foreground/50" aria-hidden />
              <p className="text-sm font-medium text-foreground">
                {t('cleanup.emptyTitle', { defaultValue: 'Nothing to clean up' })}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t('cleanup.emptyDescription', { defaultValue: 'Only the original branch remains in this project.' })}
              </p>
            </div>
          ) : (
            <>
              {/* Section 1: Linked worktrees */}
              <section>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h4 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                    <GitFork className="h-3.5 w-3.5" aria-hidden />
                    <span>{t('cleanup.worktreesSection', { defaultValue: 'Open worktrees' })}</span>
                    <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-normal">{worktrees.length}</span>
                  </h4>
                  {cleanableWorktrees.length > 0 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1 px-2.5 text-xs"
                      onClick={() => {
                        setConfirmWorktreePath(null);
                        setConfirmBranchName(null);
                        setConfirmMergedBulk(false);
                        setConfirmCleanWorktreesBulk(true);
                      }}
                      disabled={busyKey !== null}
                      data-naru="cleanup-worktrees-bulk"
                    >
                      <Sparkles className="h-3 w-3" aria-hidden />
                      {t('cleanup.cleanWorktreesButton', {
                        count: cleanableWorktrees.length,
                        defaultValue: 'Clean {{count}} clean',
                      })}
                    </Button>
                  )}
                </div>

                {confirmCleanWorktreesBulk && cleanableWorktrees.length > 0 && (
                  <div className="mb-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                    <p className="text-foreground">
                      {t('cleanup.confirmWorktreesBulk', {
                        count: cleanableWorktrees.length,
                        defaultValue: 'Delete {{count}} worktrees with no unsaved edits or unmerged commits, along with their branches?',
                      })}
                    </p>
                    <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                      {cleanableWorktrees.map((item) => item.branch ?? shortPathTail(item.path)).join(', ')}
                    </p>
                    <div className="mt-2 flex justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2.5 text-xs"
                        onClick={() => setConfirmCleanWorktreesBulk(false)}
                        disabled={busyKey === 'bulk:worktrees'}
                      >
                        {t('actions.cancel', { defaultValue: 'Cancel' })}
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="h-7 gap-1.5 px-2.5 text-xs"
                        onClick={() => void handleCleanCleanWorktrees()}
                        disabled={busyKey === 'bulk:worktrees'}
                        data-naru="cleanup-worktrees-bulk-confirm"
                      >
                        {busyKey === 'bulk:worktrees' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                        {t('cleanup.cleanNow', { defaultValue: 'Clean up' })}
                      </Button>
                    </div>
                  </div>
                )}
                {worktrees.length === 0 ? (
                  <p className="rounded-md border border-border/60 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
                    {t('cleanup.noWorktrees', { defaultValue: 'No open worktrees.' })}
                  </p>
                ) : (
                  <div className="divide-y divide-border/60 rounded-lg border border-border/70">
                    {worktrees.map((worktree) => {
                      const isWorktreeBusy = normalizedBusyPaths.has(normalizeComparablePath(worktree.path));
                      const isConfirming = confirmWorktreePath === worktree.path;
                      const isDeleting = busyKey === `wt:${worktree.path}`;
                      const title = worktree.branch ?? shortPathTail(worktree.path);
                      return (
                        <div key={worktree.path} className="px-3 py-2.5" data-naru-cleanup-worktree={worktree.path}>
                          <div className="flex items-center gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-sm font-medium text-foreground">{title}</span>
                                {worktree.isPrunable && (
                                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                                    {t('cleanup.missingFolder', { defaultValue: 'Folder gone' })}
                                  </span>
                                )}
                                {worktree.changedFileCount > 0 && (
                                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                                    {t('worktrees.changed', { count: worktree.changedFileCount, defaultValue: '{{count}} changed' })}
                                  </span>
                                )}
                                {worktree.ahead > 0 && (
                                  <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                    {t('cleanup.unmergedCommits', { count: worktree.ahead, defaultValue: '{{count}} unmerged' })}
                                  </span>
                                )}
                                {!worktree.isPrunable && worktree.ahead === 0 && worktree.changedFileCount === 0 && (
                                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                                    {t('cleanup.cleanWorktree', { defaultValue: 'Clean' })}
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground" title={worktree.path}>
                                {shortPathTail(worktree.path)}
                              </p>
                            </div>
                            {isWorktreeBusy ? (
                              <span className="shrink-0 rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                                {t('cleanup.inUse', { defaultValue: 'Working' })}
                              </span>
                            ) : (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                onClick={() => openWorktreeConfirm(worktree)}
                                disabled={busyKey !== null}
                                data-naru="cleanup-remove-worktree"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                                {t('worktrees.removeYes', { defaultValue: 'Delete' })}
                              </Button>
                            )}
                          </div>

                          {isConfirming && (
                            <div className="mt-2 rounded-md border border-border bg-muted/40 px-2.5 py-2 text-xs">
                              <p className="text-foreground">
                                {worktree.changedFileCount > 0
                                  ? t('cleanup.confirmWorktreeUnsaved', {
                                    count: worktree.changedFileCount,
                                    defaultValue: 'Delete this worktree? {{count}} unsaved changes will be lost.',
                                  })
                                  : worktree.ahead > 0
                                    ? t('cleanup.confirmWorktreeUnmerged', {
                                      defaultValue: 'Delete this worktree? Unmerged commits stay on its branch unless you also delete the branch.',
                                    })
                                    : t('cleanup.confirmWorktreeClean', {
                                      defaultValue: 'Delete this worktree folder?',
                                    })}
                              </p>
                              {worktree.branch && (
                                <label className="mt-2 flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground">
                                  <input
                                    type="checkbox"
                                    checked={deleteWorktreeBranch}
                                    onChange={(event) => setDeleteWorktreeBranch(event.target.checked)}
                                    disabled={isDeleting}
                                    className="h-3.5 w-3.5 rounded border-border accent-destructive"
                                  />
                                  <span>
                                    {t('worktrees.alsoDeleteBranch', {
                                      branch: worktree.branch,
                                      defaultValue: 'Also delete branch ({{branch}})',
                                    })}
                                  </span>
                                </label>
                              )}
                              <div className="mt-2 flex justify-end gap-1.5">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-7 px-2.5 text-xs"
                                  onClick={() => setConfirmWorktreePath(null)}
                                  disabled={isDeleting}
                                >
                                  {t('worktrees.keep', { defaultValue: 'Keep it' })}
                                </Button>
                                <Button
                                  type="button"
                                  variant="destructive"
                                  size="sm"
                                  className="h-7 gap-1.5 px-2.5 text-xs"
                                  onClick={() => void handleRemoveWorktree(worktree)}
                                  disabled={isDeleting}
                                  data-naru="cleanup-remove-worktree-confirm"
                                >
                                  {isDeleting && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                                  {t('worktrees.removeYes', { defaultValue: 'Delete' })}
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Section 2: Remaining local branches */}
              <section>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h4 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                    <GitBranch className="h-3.5 w-3.5" aria-hidden />
                    <span>{t('cleanup.branchesSection', { defaultValue: 'Remaining branches' })}</span>
                    <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-normal">{otherBranches.length}</span>
                  </h4>
                  {cleanableMergedBranches.length > 0 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1 px-2.5 text-xs"
                      onClick={() => {
                        setConfirmWorktreePath(null);
                        setConfirmBranchName(null);
                        setConfirmMergedBulk(true);
                      }}
                      disabled={busyKey !== null}
                      data-naru="cleanup-merged-bulk"
                    >
                      <Sparkles className="h-3 w-3" aria-hidden />
                      {t('cleanup.cleanMergedButton', {
                        count: cleanableMergedBranches.length,
                        defaultValue: 'Clean {{count}} merged',
                      })}
                    </Button>
                  )}
                </div>

                {confirmMergedBulk && cleanableMergedBranches.length > 0 && (
                  <div className="mb-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                    <p className="text-foreground">
                      {t('cleanup.confirmMergedBulk', {
                        count: cleanableMergedBranches.length,
                        defaultValue: 'Delete {{count}} branches already merged into the current branch? Their work is already safely in the original.',
                      })}
                    </p>
                    <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                      {cleanableMergedBranches.map((branch) => branch.name).join(', ')}
                    </p>
                    <div className="mt-2 flex justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2.5 text-xs"
                        onClick={() => setConfirmMergedBulk(false)}
                        disabled={busyKey === 'bulk:merged'}
                      >
                        {t('actions.cancel', { defaultValue: 'Cancel' })}
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="h-7 gap-1.5 px-2.5 text-xs"
                        onClick={() => void handleCleanMergedBranches()}
                        disabled={busyKey === 'bulk:merged'}
                        data-naru="cleanup-merged-bulk-confirm"
                      >
                        {busyKey === 'bulk:merged' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                        {t('cleanup.cleanNow', { defaultValue: 'Clean up' })}
                      </Button>
                    </div>
                  </div>
                )}

                {otherBranches.length === 0 ? (
                  <p className="rounded-md border border-border/60 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
                    {t('cleanup.noBranches', { defaultValue: 'No other branches left.' })}
                  </p>
                ) : (
                  <div className="divide-y divide-border/60 rounded-lg border border-border/70">
                    {otherBranches.map((branch) => {
                      const inWorktree = Boolean(branch.worktreePath);
                      const isConfirming = confirmBranchName === branch.name;
                      const isDeleting = busyKey === `br:${branch.name}`;
                      return (
                        <div key={branch.name} className="px-3 py-2.5" data-naru-cleanup-branch={branch.name}>
                          <div className="flex items-center gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-sm font-medium text-foreground">{branch.name}</span>
                                {inWorktree ? (
                                  <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                    {t('cleanup.branchInWorktree', { defaultValue: 'In a worktree' })}
                                  </span>
                                ) : branch.isMerged ? (
                                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                                    {t('worktrees.merged', { defaultValue: 'Merged' })}
                                  </span>
                                ) : (
                                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                                    {t('cleanup.branchUnmerged', { defaultValue: 'Not merged' })}
                                  </span>
                                )}
                              </div>
                              {branch.lastCommitSubject && (
                                <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                                  {branch.lastCommitSubject}
                                </p>
                              )}
                            </div>

                            {inWorktree ? (
                              <span
                                className="shrink-0 text-[11px] text-muted-foreground"
                                title={t('cleanup.removeWorktreeFirst', {
                                  defaultValue: 'Delete the worktree above first.',
                                })}
                              >
                                {t('cleanup.removeWorktreeFirstShort', { defaultValue: 'Remove worktree first' })}
                              </span>
                            ) : branch.isMerged ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                onClick={() => void handleDeleteBranch(branch, false)}
                                disabled={busyKey !== null}
                                data-naru="cleanup-delete-branch"
                              >
                                {isDeleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Trash2 className="h-3.5 w-3.5" aria-hidden />}
                                {t('actions.delete', { defaultValue: 'Delete' })}
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                onClick={() => {
                                  setConfirmWorktreePath(null);
                                  setConfirmMergedBulk(false);
                                  setConfirmBranchName(branch.name);
                                }}
                                disabled={busyKey !== null}
                                data-naru="cleanup-delete-branch"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                                {t('actions.delete', { defaultValue: 'Delete' })}
                              </Button>
                            )}
                          </div>

                          {isConfirming && (
                            <div className="mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-xs">
                              <p className="text-foreground">
                                {t('cleanup.confirmDeleteUnmergedBranch', {
                                  branch: branch.name,
                                  defaultValue: 'Delete "{{branch}}"? Work not merged into the original will be permanently lost.',
                                })}
                              </p>
                              <div className="mt-2 flex justify-end gap-1.5">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-7 px-2.5 text-xs"
                                  onClick={() => setConfirmBranchName(null)}
                                  disabled={isDeleting}
                                >
                                  {t('actions.cancel', { defaultValue: 'Cancel' })}
                                </Button>
                                <Button
                                  type="button"
                                  variant="destructive"
                                  size="sm"
                                  className="h-7 gap-1.5 px-2.5 text-xs"
                                  onClick={() => void handleDeleteBranch(branch, true)}
                                  disabled={isDeleting}
                                  data-naru="cleanup-delete-branch-confirm"
                                >
                                  {isDeleting && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                                  {t('cleanup.forceDeleteYes', { defaultValue: 'Delete permanently' })}
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}
        </div>

        <div className="mt-4 flex items-center justify-between gap-2 border-t border-border/60 pt-3">
          {remoteBranchCount > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => void handlePruneRemotes()}
              disabled={busyKey !== null}
              data-naru="cleanup-prune-remotes"
            >
              {busyKey === 'prune:remotes' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
              {t('cleanup.pruneRemotes', { defaultValue: 'Clean stale remote refs' })}
            </Button>
          ) : <span />}
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t('actions.dismiss', { defaultValue: 'Close' })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type SingleWorktreeRemoveDialogProps = {
  target: { repository: Project; place: SessionWorkTree } | null;
  onClose: () => void;
};

/**
 * Confirmation dialog for deleting a single-session worktree invoked from that
 * session row's "…" menu (where no group heading exists to host an inline prompt).
 */
export function SingleWorktreeRemoveDialog({ target, onClose }: SingleWorktreeRemoveDialogProps) {
  const { t } = useTranslation('sidebar');
  const [alsoDeleteBranch, setAlsoDeleteBranch] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setAlsoDeleteBranch(false);
    setError(null);
  }, [target]);

  const confirmRemove = async () => {
    if (!target) return;
    setIsRemoving(true);
    setError(null);
    try {
      await removeWorktreeAtPath(target.repository, target.place.path, {
        deleteBranch: Boolean(target.place.branch) && alsoDeleteBranch,
      });
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setIsRemoving(false);
    }
  };

  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open && !isRemoving) onClose(); }}>
      <DialogContent
        aria-describedby="single-worktree-remove-description"
        className="max-w-sm p-5"
        data-naru="single-worktree-remove-dialog"
      >
        <DialogTitle className="not-sr-only text-base font-semibold text-foreground">
          {t('worktrees.remove', { defaultValue: 'Delete worktree' })}
          {target ? <span className="ml-1 font-normal text-muted-foreground">· {target.place.name}</span> : null}
        </DialogTitle>
        <p id="single-worktree-remove-description" className="mt-2 text-xs leading-relaxed text-muted-foreground">
          {t('worktrees.removeConfirmClaude', {
            defaultValue: 'Delete this worktree folder? Conversations stay in the original project.',
          })}
        </p>

        {target?.place.branch && (
          <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={alsoDeleteBranch}
              onChange={(event) => setAlsoDeleteBranch(event.target.checked)}
              disabled={isRemoving}
              data-naru="single-worktree-remove-branch"
              className="h-3.5 w-3.5 rounded border-border accent-destructive"
            />
            <span>
              {t('worktrees.alsoDeleteBranch', {
                branch: target.place.branch,
                defaultValue: 'Also delete branch ({{branch}})',
              })}
            </span>
          </label>
        )}

        {error && (
          <p className="mt-3 text-xs text-destructive">
            {t('worktrees.removeFailed', { message: error, defaultValue: 'Could not delete the worktree: {{message}}' })}
          </p>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={isRemoving}>
            {t('worktrees.keep', { defaultValue: 'Keep it' })}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="gap-1.5"
            onClick={() => void confirmRemove()}
            disabled={isRemoving}
            data-naru="single-worktree-remove-yes"
          >
            {isRemoving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
            {t('worktrees.removeYes', { defaultValue: 'Delete' })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
