import { useCallback, useEffect, useRef, useState } from 'react';

import { authenticatedFetch } from '@/shared/api';

/** naru: a session whose turn ended and which nobody has opened since (sidebar "Finished"). */
export type FinishedSession = {
  sessionId: string;
  projectPath: string | null;
  title: string | null;
  summary: string | null;
  provider: string;
  finishedAt: string;
  outcome: 'done' | 'failed' | 'aborted';
  state: string;
  computerId?: string;
  computerName?: string;
};

/** naru (M3): what is waiting on this computer (and, through the hub, every computer), from GET /api/computer/status. */
export type ComputerStatus = {
  pendingApprovals: number;
  runningSessions: number;
  sessionsAwaitingApproval: string[];
  /** Sessions working: a turn running, or (M14) a turn over with background agents, workflows or commands still going. */
  sessionsRunning: string[];
  sessionsFinishedUnread: FinishedSession[];
  /** naru (M14): of those, the ones whose turn is over and only background work runs. */
  sessionsBackground?: string[];
};

const EMPTY: ComputerStatus = { pendingApprovals: 0, runningSessions: 0, sessionsAwaitingApproval: [], sessionsRunning: [], sessionsFinishedUnread: [] };
const POLL_MS = 5000;

const toFinished = (row: Partial<FinishedSession>): FinishedSession | null => {
  if (!row?.sessionId || !row.finishedAt) return null;
  return {
    sessionId: String(row.sessionId),
    projectPath: row.projectPath ?? null,
    title: row.title ?? null,
    summary: row.summary ?? null,
    provider: row.provider ?? 'claude',
    finishedAt: String(row.finishedAt),
    outcome: row.outcome === 'failed' || row.outcome === 'aborted' ? row.outcome : 'done',
    state: String(row.state ?? 'idle'),
    computerId: row.computerId,
    computerName: row.computerName,
  };
};

/**
 * Polls the computer status while the sidebar is mounted (cheap: counts from memory on the server).
 * `markRead` drops a session from "Finished" at once and tells the computer that owns it.
 */
export function useComputerStatus(): ComputerStatus & { markRead: (sessionId: string) => void } {
  const [status, setStatus] = useState<ComputerStatus>(EMPTY);
  // Read here but maybe not yet on the server when a poll lands: hide that same ended turn.
  const readLocally = useRef(new Map<string, string>());

  useEffect(() => {
    let cancelled = false;
    let lastSignature = '';
    const notReadLocally = (row: FinishedSession) => readLocally.current.get(row.sessionId) !== row.finishedAt;
    const load = async () => {
      try {
        const response = await authenticatedFetch('/api/computer/status');
        if (!response.ok) return;
        const body = (await response.json()) as Partial<ComputerStatus>;
        if (!cancelled) {
          const next: ComputerStatus = {
            pendingApprovals: Number(body.pendingApprovals ?? 0),
            runningSessions: Number(body.runningSessions ?? 0),
            sessionsAwaitingApproval: Array.isArray(body.sessionsAwaitingApproval) ? body.sessionsAwaitingApproval.map(String) : [],
            // naru (M14, specs/same-state.md): a session whose agents still run is working — the same
            // rule naru-android reads. It used to drop to "finished" the moment its turn ended.
            sessionsRunning: [...new Set([
              ...(Array.isArray(body.sessionsRunning) ? body.sessionsRunning.map(String) : []),
              ...(Array.isArray(body.sessionsBackground) ? body.sessionsBackground.map(String) : []),
            ])],
            sessionsBackground: Array.isArray(body.sessionsBackground) ? body.sessionsBackground.map(String) : [],
            sessionsFinishedUnread: Array.isArray(body.sessionsFinishedUnread)
              ? body.sessionsFinishedUnread.map(toFinished).filter((row): row is FinishedSession => row !== null && notReadLocally(row))
              : [],
          };
          const signature = JSON.stringify(next);
          setStatus((previous) => (JSON.stringify(previous) === signature ? previous : next));
        }
      } catch {
        // offline or restarting: keep the last answer
      }
    };
    const loadIfVisible = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void load();
    };
    void load();
    const timer = window.setInterval(loadIfVisible, POLL_MS);
    const onVisible = () => {
      if (typeof document === 'undefined' || !document.hidden) void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  const markRead = useCallback((sessionId: string) => {
    setStatus((previous) => {
      const row = previous.sessionsFinishedUnread.find((item) => item.sessionId === sessionId);
      if (row) readLocally.current.set(sessionId, row.finishedAt);
      return { ...previous, sessionsFinishedUnread: previous.sessionsFinishedUnread.filter((item) => item.sessionId !== sessionId) };
    });
    void authenticatedFetch(`/api/board/cards/${encodeURIComponent(sessionId)}/read`, { method: 'POST' }).catch(() => {});
  }, []);

  return { ...status, markRead };
}
