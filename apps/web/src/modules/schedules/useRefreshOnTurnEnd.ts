// naru (M11 W6): Claude sets schedules during a turn (schedule_message), so the end of a
// turn is when the "예약" list most likely changed — re-read then, not at the next poll.
import { useEffect, useRef } from 'react';

import { announceSchedulesChangedSoon } from '@/modules/schedules/schedulesStore';

/** True when a session that was running a moment ago is not any more. */
export function someTurnEnded(previous: readonly string[], current: readonly string[]): boolean {
  if (previous.length === 0) return false;
  const now = new Set(current);
  return previous.some((id) => !now.has(id));
}

/**
 * Sidebar: `runningSessionIds` is every computer's running sessions (from the
 * hub's status poll); one leaving the set re-reads the list.
 */
export function useRefreshSchedulesWhenTurnsEnd(runningSessionIds: readonly string[]): void {
  const previous = useRef<readonly string[]>([]);
  const key = [...runningSessionIds].sort().join('\n');
  useEffect(() => {
    const current = key ? key.split('\n') : [];
    if (someTurnEnded(previous.current, current)) announceSchedulesChangedSoon();
    previous.current = current;
  }, [key]);
}

/** Chat: the open session's turn went from processing to done. */
export function useRefreshSchedulesWhenProcessingEnds(isProcessing: boolean): void {
  const was = useRef(isProcessing);
  useEffect(() => {
    if (was.current && !isProcessing) announceSchedulesChangedSoon();
    was.current = isProcessing;
  }, [isProcessing]);
}
