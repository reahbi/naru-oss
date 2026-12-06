// naru (M11 W6, docs/specs/everyday-flow.md §5.4): one copy of "every schedule on
// every computer" for the sidebar's "예약 n", its panel and the chat header chip,
// plus a signal the per-session list above the composer listens to.
import { api } from '@/shared/api';
import type { ScheduledMessage } from '@/shared/types';

export type SchedulesSnapshot = { rows: ScheduledMessage[]; loaded: boolean };

/** How often the list is re-read while something shows it (a repeat moves on, a missed one appears). */
export const SCHEDULES_POLL_MS = 60_000;
/** A turn end, a schedule and a cancel often come together; one re-read covers them. */
export const ANNOUNCE_DEBOUNCE_MS = 400;

let snapshot: SchedulesSnapshot = { rows: [], loaded: false };
const storeListeners = new Set<() => void>();
const changeListeners = new Set<() => void>();
let inflight: Promise<void> | null = null;
let rerun = false;
let announceTimer: ReturnType<typeof setTimeout> | null = null;

function emit() {
  storeListeners.forEach((listener) => listener());
}

export function subscribeSchedules(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => storeListeners.delete(listener);
}

export function getSchedulesSnapshot(): SchedulesSnapshot {
  return snapshot;
}

/**
 * Re-reads the hub-merged list (no session → pending + last week's missed,
 * every computer). Calls that arrive while one is in flight fold into one more
 * read after it, so the last answer is never older than the last request.
 */
export function refreshAllSchedules(): Promise<void> {
  if (inflight) {
    rerun = true;
    return inflight;
  }
  inflight = (async () => {
    do {
      rerun = false;
      try {
        const response = await api.scheduledMessages.list();
        const payload = await response.json();
        if (response.ok !== false && Array.isArray(payload?.data)) {
          snapshot = { rows: payload.data as ScheduledMessage[], loaded: true };
          emit();
        }
      } catch (error) {
        console.error('Failed to load schedules:', error);
      }
    } while (rerun);
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Something may have changed (scheduled, cancelled, a turn ended): every list re-reads. */
export function announceSchedulesChanged(): void {
  void refreshAllSchedules();
  changeListeners.forEach((listener) => listener());
}

/** Like announceSchedulesChanged, folded with any others in the next moment. */
export function announceSchedulesChangedSoon(): void {
  if (announceTimer) clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    announceTimer = null;
    announceSchedulesChanged();
  }, ANNOUNCE_DEBOUNCE_MS);
}

export function onSchedulesChanged(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

/** Tests only. */
export function resetSchedulesStore(): void {
  snapshot = { rows: [], loaded: false };
  inflight = null;
  rerun = false;
  if (announceTimer) clearTimeout(announceTimer);
  announceTimer = null;
  storeListeners.clear();
  changeListeners.clear();
}
