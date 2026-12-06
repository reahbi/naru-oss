import { useCallback, useEffect, useState } from 'react';

import { api } from '@/shared/api';

/** naru: a worktree's standing against the original checkout (`/api/worktrees/status`). */
export type WorktreeStatus = {
  linked: boolean;
  worktreePath: string | null;
  branch: string | null;
  baseBranch: string | null;
  ahead: number;
  behind: number;
  uncommittedCount: number;
  changedFileCount: number;
  merged: boolean;
};

/** How often the status is rechecked while a turn is changing files. */
export const WORKTREE_STATUS_POLL_MS = 8000;

/**
 * Loads where the worktree stands: when the conversation opens, when a turn
 * starts or ends (a merge shows up at its end), and every few seconds during a
 * turn so the changed-file count follows the work.
 *
 * The answer is kept with the project it was asked for, so switching to
 * another worktree never shows the previous one's numbers while the new ones
 * load.
 */
export function useWorktreeStatus(
  projectId: string | null,
  isBusy: boolean,
): { status: WorktreeStatus | null; reload: () => void } {
  const [loaded, setLoaded] = useState<{ projectId: string; status: WorktreeStatus | null } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!projectId) return undefined;
    let cancelled = false;
    const load = async () => {
      try {
        const response = await api.worktrees.status(projectId);
        if (!response.ok || cancelled) return;
        const payload = await response.json();
        if (!cancelled) setLoaded({ projectId, status: (payload?.data as WorktreeStatus) ?? null });
      } catch {
        // The strip is a convenience; the conversation works without it.
      }
    };
    void load();
    const timer = isBusy ? window.setInterval(() => void load(), WORKTREE_STATUS_POLL_MS) : undefined;
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [projectId, isBusy, reloadKey]);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);
  return { status: loaded && loaded.projectId === projectId ? loaded.status : null, reload };
}
