import { useCallback, useEffect, useState } from 'react';

import { authenticatedFetch } from '@/shared/api';

/**
 * naru: the sessions the first screen lists under "On the river now" — every
 * conversation worked on in the last day that is not archived, on this computer
 * and (through the Mac hub) the others. The server's recent feed already drops
 * archived sessions and archived projects and sorts by last activity, so this
 * only cuts it at the window.
 */
export type RecentActiveSession = {
  sessionId: string;
  provider: string;
  projectId: string | null;
  projectDisplayName: string;
  sessionTitle: string;
  lastActivity: string | null;
  computerName?: string;
  flow?: unknown;
};

type RecentResponse = { data?: { conversations?: RecentActiveSession[] }; conversations?: RecentActiveSession[] };

export const RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
const FETCH_LIMIT = 60;
const REFRESH_MS = 60 * 1000;

/** The rows inside the window, newest first. Exported for tests. */
export function withinWindow(rows: RecentActiveSession[], now: number, windowMs = RECENT_WINDOW_MS): RecentActiveSession[] {
  return rows.filter((row) => {
    const at = row.lastActivity ? Date.parse(row.lastActivity) : NaN;
    return Number.isFinite(at) && now - at <= windowMs;
  });
}

export function useRecentActiveSessions(enabled = true) {
  const [rows, setRows] = useState<RecentActiveSession[]>([]);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await authenticatedFetch(`/api/providers/sessions/recent?limit=${FETCH_LIMIT}&offset=0`, { signal });
      if (!response.ok) return;
      const body = (await response.json()) as RecentResponse;
      setRows(withinWindow(body.data?.conversations ?? body.conversations ?? [], Date.now()));
    } catch {
      // A failed refresh keeps the last list; the next tick tries again.
    } finally {
      if (!signal?.aborted) setLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    void load(controller.signal);
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void load();
    }, REFRESH_MS);
    const onFocus = () => void load();
    const onVisible = () => {
      if (typeof document === 'undefined' || !document.hidden) void load();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, load]);

  return { rows, loaded };
}
