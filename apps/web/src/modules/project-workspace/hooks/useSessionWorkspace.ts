import { useEffect, useState } from 'react';

import { api } from '@/shared/api';

/** naru: the git worktree a session is working in, as served by `/sessions/:id/workspace`. */
export type SessionWorkspace = {
  cwd: string | null;
  branch: string | null;
  worktree: { name: string; path: string; exists: boolean; branch?: string | null } | null;
  /** Working in the original of a repository that has other worktrees. */
  inOriginal?: boolean;
};

/** How often a running session is rechecked, so a move mid-turn shows up. */
export const SESSION_WORKSPACE_POLL_MS = 5000;

/**
 * Loads where the selected session is working. A session can move into a
 * worktree mid-conversation, so the lookup reruns when a turn starts or ends
 * (`isBusy` flips), every few seconds while one is running, and whenever the
 * session shows new activity (`activityStamp`).
 */
export function useSessionWorkspace(
  sessionId: string | null,
  activityStamp: unknown,
  isBusy = false,
): SessionWorkspace | null {
  const [workspace, setWorkspace] = useState<SessionWorkspace | null>(null);

  useEffect(() => {
    setWorkspace(null);
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return undefined;
    let cancelled = false;
    const load = async () => {
      try {
        const response = await api.providers.sessionWorkspace(sessionId);
        if (!response.ok || cancelled) return;
        const payload = await response.json();
        if (!cancelled) setWorkspace((payload?.data as SessionWorkspace) ?? null);
      } catch {
        // A badge is a convenience; keep the header as it was.
      }
    };
    void load();
    const timer = isBusy ? window.setInterval(() => void load(), SESSION_WORKSPACE_POLL_MS) : undefined;
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [sessionId, activityStamp, isBusy]);

  return workspace;
}
