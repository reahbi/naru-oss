// naru (M11 W6, docs/specs/everyday-flow.md §5.4): the shared "every schedule" list
// for whatever shows it — the sidebar's "예약 n", its panel, the chat header chip.
import { useEffect, useSyncExternalStore } from 'react';

import {
  SCHEDULES_POLL_MS,
  getSchedulesSnapshot,
  refreshAllSchedules,
  subscribeSchedules,
} from '@/modules/schedules/schedulesStore';
import type { SchedulesSnapshot } from '@/modules/schedules/schedulesStore';

let mounted = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let visibilityHandler: (() => void) | null = null;

/** One poll for all the screens that show the list, however many are mounted. */
function startPolling(): () => void {
  mounted += 1;
  if (mounted === 1) {
    void refreshAllSchedules();
    pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshAllSchedules();
    }, SCHEDULES_POLL_MS);
    if (typeof document !== 'undefined') {
      visibilityHandler = () => {
        if (!document.hidden) void refreshAllSchedules();
      };
      document.addEventListener('visibilitychange', visibilityHandler);
    }
  }
  return () => {
    mounted -= 1;
    if (mounted === 0) {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (visibilityHandler && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', visibilityHandler);
        visibilityHandler = null;
      }
    }
  };
}

export function useSchedules(): SchedulesSnapshot {
  useEffect(() => startPolling(), []);
  return useSyncExternalStore(subscribeSchedules, getSchedulesSnapshot, getSchedulesSnapshot);
}

/** Tests only. */
export function resetSchedulesPolling(): void {
  mounted = 0;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  if (visibilityHandler && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', visibilityHandler);
    visibilityHandler = null;
  }
}
