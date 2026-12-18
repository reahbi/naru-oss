import { useCallback, useEffect, useState } from 'react';

import { authenticatedFetch } from '@/shared/api';

/** naru: one computer's naru commit against origin/main (GET /api/naru-update/status). */
export type NaruUpdateRun = {
  state: 'running' | 'restarting' | 'done' | 'failed';
  step?: string;
  error?: string | null;
  /** Why it failed, as a key of naru.update.errors. */
  errorCode?: string | null;
  /** Download progress of a release update. */
  progress?: { done: number; total: number | null } | null;
  from?: string | null;
  to?: string | null;
  finishedAt?: string;
  log?: string[];
};
export type NaruComputerVersion = {
  id: string;
  name: string;
  isLocal: boolean;
  reachable: boolean;
  supported: boolean;
  /** True while the hub has not answered for this remote computer yet (loaded per computer). */
  pending?: boolean;
  behind: number | null;
  ahead: number | null;
  error?: string;
  version: {
    commit: string;
    date: string;
    subject: string;
    runningCommit: string | null;
    restartNeeded: boolean;
    dirty: boolean;
    update: NaruUpdateRun | null;
    kind?: 'git' | 'release';
    channel?: NaruUpdateChannel;
    platform?: string;
    release?: { version: string; running: string | null } | null;
    migratable?: boolean;
  } | null;
};
/** release: a release install; dev: follows the hub Mac's main; git: follows its origin/main. */
export type NaruUpdateChannel = 'release' | 'dev' | 'git';
export type NaruUpdateStatus = {
  isHub: boolean;
  /** This computer fetches its own origin (the hub, or one on its own). Older servers leave it out: then isHub. */
  checksOrigin?: boolean;
  target: { commit: string; date: string; subject: string; version?: string; notes?: string } | null;
  channel?: NaruUpdateChannel;
  kind?: 'git' | 'release';
  fetchError: string | null;
  /** The hub: the commit the user last updated to; computers that are off follow when they answer. */
  follow?: string | null;
  computers: NaruComputerVersion[];
};

export const isUpdating = (computer: NaruComputerVersion) => {
  const state = computer.version?.update?.state;
  return state === 'running' || state === 'restarting';
};

/**
 * Something to do on this computer: new commits from origin (when it has none of its own),
 * or code on disk that its server has not restarted into (also on a clone ahead of origin, like the Mac you develop on).
 */
export const needsUpdate = (computer: NaruComputerVersion) => Boolean(
  !computer.pending && computer.reachable && computer.supported && computer.version?.commit && !isUpdating(computer)
  && (((computer.behind ?? 0) > 0 && !computer.ahead) || computer.version.restartNeeded),
);

type StoreState = {
  status: NaruUpdateStatus | null;
  checking: boolean;
  refreshingIds: Record<string, boolean>;
  error: string | null;
};

let storeState: StoreState = { status: null, checking: false, refreshingIds: {}, error: null };
const listeners = new Set<() => void>();
const inFlight = new Set<string>();
const computerSeq = new Map<string, number>();

const emit = (patch: Partial<StoreState> | ((previous: StoreState) => StoreState)) => {
  storeState = typeof patch === 'function' ? patch(storeState) : { ...storeState, ...patch };
  for (const listener of listeners) listener();
};

const resetStoreIfUnused = () => {
  if (listeners.size > 0) return;
  storeState = { status: null, checking: false, refreshingIds: {}, error: null };
  inFlight.clear();
  computerSeq.clear();
};

async function fetchOneComputer(computerId: string, options: { force?: boolean; showSpinner?: boolean } = {}) {
  const { force = false, showSpinner = false } = options;
  if (!force && inFlight.has(computerId)) return;
  const seq = (computerSeq.get(computerId) ?? 0) + 1;
  computerSeq.set(computerId, seq);
  inFlight.add(computerId);
  if (showSpinner && listeners.size > 0) {
    emit((previous) => ({ ...previous, refreshingIds: { ...previous.refreshingIds, [computerId]: true } }));
  }
  try {
    const response = await authenticatedFetch(`/api/naru-update/computer/${encodeURIComponent(computerId)}`);
    if (listeners.size === 0 || computerSeq.get(computerId) !== seq) return;
    if (!response.ok) {
      emit((previous) => ({
        ...previous,
        status: previous.status && {
          ...previous.status,
          computers: previous.status.computers.map((computer) => (computer.id === computerId && computer.pending
            ? { ...computer, pending: false, reachable: false, error: `HTTP ${response.status}` }
            : computer)),
        },
      }));
      return;
    }
    const row = (await response.json()) as NaruComputerVersion;
    if (listeners.size === 0 || computerSeq.get(computerId) !== seq) return;
    emit((previous) => ({
      ...previous,
      status: previous.status && {
        ...previous.status,
        computers: previous.status.computers.map((computer) => (computer.id === computerId ? { ...row, pending: false } : computer)),
      },
    }));
  } catch {
    if (listeners.size === 0 || computerSeq.get(computerId) !== seq) return;
    emit((previous) => ({
      ...previous,
      status: previous.status && {
        ...previous.status,
        computers: previous.status.computers.map((computer) => (computer.id === computerId && computer.pending
          ? { ...computer, pending: false, reachable: false, error: 'network' }
          : computer)),
      },
    }));
  } finally {
    if (computerSeq.get(computerId) === seq) {
      inFlight.delete(computerId);
      if (listeners.size > 0 && storeState.refreshingIds[computerId]) {
        emit((previous) => {
          const next = { ...previous.refreshingIds };
          delete next[computerId];
          return { ...previous, refreshingIds: next };
        });
      }
    }
  }
}

async function loadStatus(fetchOrigin = false) {
  try {
    const query = fetchOrigin ? '?scope=local&fetch=1' : '?scope=local';
    const response = await authenticatedFetch(`/api/naru-update/status${query}`);
    if (listeners.size === 0) return;
    if (!response.ok) {
      emit({ error: response.status === 404 ? 'old-server' : `HTTP ${response.status}` });
      return;
    }
    const next = (await response.json()) as NaruUpdateStatus;
    if (listeners.size === 0) return;
    emit((previous) => ({
      ...previous,
      error: null,
      status: {
        ...next,
        computers: next.computers.map((computer) => {
          if (!computer.pending) return computer;
          const existing = previous.status?.computers.find((item) => item.id === computer.id);
          return existing && !existing.pending ? { ...existing, name: computer.name } : computer;
        }),
      },
    }));
    for (const computer of next.computers) {
      if (computer.pending) {
        void fetchOneComputer(computer.id, { force: fetchOrigin, showSpinner: fetchOrigin });
      }
    }
  } catch {
    // The server is restarting (an update of this computer): keep the last answer.
  }
}

/**
 * Reads the update status of every computer this screen shows. On a hub, loads
 * this computer first (`?scope=local`) and fetches each remote computer one by
 * one (`/computer/:id`) so an offline computer never blocks the rest of the list.
 * State is shared across mounted hooks (sidebar + Settings > Update) so opening
 * the tab renders immediately without duplicating per-computer checks.
 * `pollMs` while mounted; faster (3 s) while any computer is updating. `check()` fetches GitHub first.
 */
export function useNaruUpdateStatus(pollMs: number) {
  const [snapshot, setSnapshot] = useState<StoreState>(() => storeState);

  useEffect(() => {
    const onChange = () => setSnapshot(storeState);
    listeners.add(onChange);
    setSnapshot(storeState);

    let timer = 0;
    let cancelled = false;
    let didEarlyFollowUp = false;
    const tick = async () => {
      await loadStatus();
      if (cancelled) return;
      const computers = storeState.status?.computers ?? [];
      const busy = computers.some(isUpdating);
      const pending = computers.some(needsUpdate);
      let nextMs = busy ? 3000 : pollMs;
      if (!busy && !pending && !didEarlyFollowUp && pollMs > 30_000) {
        didEarlyFollowUp = true;
        nextMs = 20_000;
      }
      timer = window.setTimeout(() => void tick(), nextMs);
    };
    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      listeners.delete(onChange);
      resetStoreIfUnused();
    };
  }, [pollMs]);

  const check = useCallback(async () => {
    emit({ checking: true });
    await loadStatus(true);
    if (listeners.size > 0) emit({ checking: false });
  }, []);

  const refreshComputer = useCallback(async (computerId: string) => {
    await fetchOneComputer(computerId, { force: true, showSpinner: true });
  }, []);

  /** Starts the update of one computer; resolves to an error message or null. */
  const run = useCallback(async (computerId: string): Promise<string | null> => {
    const response = await authenticatedFetch('/api/naru-update/run', { method: 'POST', body: JSON.stringify({ computerId }) }).catch(() => null);
    if (!response) return 'network';
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    // Show "updating" at once; the next poll brings the real step.
    emit((previous) => ({
      ...previous,
      status: previous.status && {
        ...previous.status,
        computers: previous.status.computers.map((computer) => (computer.id === computerId && computer.version && response.ok
          ? { ...computer, version: { ...computer.version, update: { state: 'running', step: 'start' } } }
          : computer)),
      },
    }));
    window.setTimeout(() => {
      const target = storeState.status?.computers.find((computer) => computer.id === computerId);
      if (target?.isLocal) void loadStatus();
      else void fetchOneComputer(computerId, { force: true });
    }, 1500);
    return response.ok ? null : body.error || `HTTP ${response.status}`;
  }, []);

  const reload = useCallback((fetchOrigin = false) => loadStatus(fetchOrigin), []);

  return {
    status: snapshot.status,
    error: snapshot.error,
    checking: snapshot.checking,
    refreshingIds: snapshot.refreshingIds,
    check,
    refreshComputer,
    run,
    reload,
  };
}
