import { useEffect, useState } from 'react';

import { authenticatedFetch } from '@/shared/api';

export type ProviderTokenMeter = {
  todayTokens: number;
  tokensPerSec: number;
  activeSessions: number;
};

export type GlobalTokenMeter = {
  date: string;
  todayTotalTokens: number;
  tokensPerSec: number;
  activeSessions: number;
  byProvider: Record<string, ProviderTokenMeter>;
};

const EMPTY_METER: GlobalTokenMeter = {
  date: '',
  todayTotalTokens: 0,
  tokensPerSec: 0,
  activeSessions: 0,
  byProvider: {},
};

const BUSY_POLL_MS = 1500;
const IDLE_POLL_MS = 15000;

type Listener = (snapshot: GlobalTokenMeter) => void;

const listeners = new Set<Listener>();
let currentSnapshot: GlobalTokenMeter = EMPTY_METER;
let pollTimer: number | null = null;
let inflight = false;
let fastPollHints = 0;
let visibilityBound = false;

function notifyAll(): void {
  for (const listener of listeners) {
    listener(currentSnapshot);
  }
}

function nextIntervalMs(): number {
  if (fastPollHints > 0 || currentSnapshot.activeSessions > 0 || currentSnapshot.tokensPerSec > 0) {
    return BUSY_POLL_MS;
  }
  return IDLE_POLL_MS;
}

function clearTimer(): void {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function scheduleNext(): void {
  clearTimer();
  if (listeners.size === 0) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  pollTimer = window.setTimeout(() => {
    pollTimer = null;
    void fetchSnapshot();
  }, nextIntervalMs());
}

async function fetchSnapshot(): Promise<void> {
  if (inflight || listeners.size === 0) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  inflight = true;
  try {
    const res = await authenticatedFetch('/api/token-meter/live');
    if (res.ok) {
      const data = await res.json() as Partial<GlobalTokenMeter>;
      if (data && typeof data === 'object' && typeof data.todayTotalTokens === 'number') {
        const next: GlobalTokenMeter = {
          date: typeof data.date === 'string' ? data.date : '',
          todayTotalTokens: Math.max(0, data.todayTotalTokens),
          tokensPerSec: Math.max(0, Number(data.tokensPerSec) || 0),
          activeSessions: Math.max(0, Number(data.activeSessions) || 0),
          byProvider: data.byProvider && typeof data.byProvider === 'object' ? data.byProvider : {},
        };
        currentSnapshot = next;
        notifyAll();
      }
    }
  } catch {
    // Non-fatal: keep last known snapshot when offline or unauthenticated.
  } finally {
    inflight = false;
    scheduleNext();
  }
}

function handleVisibilityChange(): void {
  if (typeof document === 'undefined') return;
  if (document.hidden) {
    clearTimer();
  } else if (listeners.size > 0) {
    void fetchSnapshot();
  }
}

function ensureVisibilityListener(): void {
  if (visibilityBound || typeof document === 'undefined') return;
  visibilityBound = true;
  document.addEventListener('visibilitychange', handleVisibilityChange);
}

/**
 * naru (token-meter): shared singleton subscription to `/api/token-meter/live`.
 * Every mounted widget (sidebar total, new-session AI cards, composer runner)
 * shares one adaptive poller — 1.5s while any session is active, 15s when idle,
 * and paused completely when the tab is hidden.
 */
export function useGlobalTokenMeter(preferFastPoll = false): GlobalTokenMeter {
  const [snapshot, setSnapshot] = useState<GlobalTokenMeter>(currentSnapshot);

  useEffect(() => {
    ensureVisibilityListener();
    const wasEmpty = listeners.size === 0;
    listeners.add(setSnapshot);
    setSnapshot(currentSnapshot);
    if (wasEmpty) {
      void fetchSnapshot();
    } else if (pollTimer === null && !inflight) {
      scheduleNext();
    }
    return () => {
      listeners.delete(setSnapshot);
      if (listeners.size === 0) {
        clearTimer();
      }
    };
  }, []);

  useEffect(() => {
    if (!preferFastPoll) return undefined;
    fastPollHints += 1;
    // Immediately tighten polling cadence while the current chat is active.
    if (listeners.size > 0 && !inflight) {
      scheduleNext();
    }
    return () => {
      fastPollHints = Math.max(0, fastPollHints - 1);
    };
  }, [preferFastPoll]);

  return snapshot;
}

/** Test helper to inject a deterministic snapshot without hitting the network. */
export function setGlobalTokenMeterForTests(snapshot: Partial<GlobalTokenMeter>): void {
  currentSnapshot = {
    ...EMPTY_METER,
    ...snapshot,
    byProvider: snapshot.byProvider ?? {},
  };
  notifyAll();
}

/** Test helper to clear shared state and pending timers between test cases. */
export function resetGlobalTokenMeterForTests(): void {
  clearTimer();
  inflight = false;
  fastPollHints = 0;
  currentSnapshot = EMPTY_METER;
  notifyAll();
}
