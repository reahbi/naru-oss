import { useEffect, useState } from 'react';

import { authenticatedFetch } from '@/shared/api';

/** Another bridge (e.g. claude-slack) driving the open session right now. */
export type ExternalSessionLock = {
  holder: string;
  since: string | null;
};

const POLL_MS = 5000;

/**
 * naru (PLAN D8): asks the server whether another bridge holds this session's
 * lock (`~/.claude/bridge-locks`). Polls while the session is open and idle
 * here, so the composer unlocks on its own once that turn finishes.
 */
export function useSessionLock(sessionId: string | null | undefined, enabled: boolean): ExternalSessionLock | null {
  const [lock, setLock] = useState<ExternalSessionLock | null>(null);

  useEffect(() => {
    setLock(null);
    if (!sessionId || !enabled) {
      return undefined;
    }
    let cancelled = false;
    const check = async () => {
      try {
        const response = await authenticatedFetch(`/api/session-locks/${encodeURIComponent(sessionId)}`);
        if (!response.ok) {
          return;
        }
        const body = (await response.json()) as { locked?: boolean; holder?: string | null; since?: string | null };
        if (!cancelled) {
          setLock(body.locked ? { holder: body.holder || 'another bridge', since: body.since ?? null } : null);
        }
      } catch {
        // offline or server restarting: keep the last known state
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sessionId, enabled]);

  return lock;
}
