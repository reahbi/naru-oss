import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type { ScheduledMessage, ScheduleModelChoice, ScheduleRepeatRule } from '@/shared/types';
import { announceSchedulesChanged, onSchedulesChanged } from '@/modules/schedules/schedulesStore';

/** What the composer's clock asks for: a time, an interval, or a daily/weekday rule (M11). */
export type ScheduleRequest = {
  /** Omitted with `repeat`: the server picks the rule's next time on the sending computer. */
  scheduledFor?: Date;
  repeatEveryMinutes?: number;
  repeat?: ScheduleRepeatRule;
  /** naru (2026-12-10): a model picked for it; left out, Settings › Schedules decides. */
  modelChoice?: ScheduleModelChoice | null;
};

/**
 * The messages queued to be sent to one session later.
 *
 * Scheduling is a server-side timer, so this is a plain fetch rather than
 * anything realtime. It is re-read when the session is reopened and whenever
 * the shared "예약" store says something changed (a schedule or cancel from
 * any screen, the end of a turn — naru M11 W6).
 */
export function useScheduledMessages(sessionId: string | null) {
  const [scheduledMessages, setScheduledMessages] = useState<ScheduledMessage[]>([]);
  // Which session the list on screen belongs to. A fetch that resolves after
  // the user has moved on must not put the old session's banner on the new one.
  const activeSessionRef = useRef(sessionId);

  const refresh = useCallback(async () => {
    // No session means nothing to fetch; the render-time reset below already
    // cleared whatever the previous session had on screen.
    if (!sessionId) {
      return;
    }

    try {
      const response = await api.scheduledMessages.list(sessionId);
      const payload = await response.json();
      if (activeSessionRef.current !== sessionId) {
        return;
      }
      setScheduledMessages(Array.isArray(payload?.data) ? payload.data : []);
    } catch (error) {
      console.error('Failed to load scheduled messages:', error);
    }
  }, [sessionId]);

  // Cleared during the switch render, not by the fetch that follows: the
  // previous session's banner must never paint over the new session, not even
  // for the frame before an effect could run.
  const [renderedSessionId, setRenderedSessionId] = useState(sessionId);
  if (renderedSessionId !== sessionId) {
    setRenderedSessionId(sessionId);
    setScheduledMessages([]);
  }

  useEffect(() => {
    activeSessionRef.current = sessionId;
    void refresh();
  }, [refresh, sessionId]);

  useEffect(() => onSchedulesChanged(() => { void refresh(); }), [refresh]);

  // A repeating message moves its next time and records skips on the server;
  // re-read while one is scheduled so the banner does not show a stale slot.
  const hasRepeating = scheduledMessages.some((message) => message.status === 'pending' && (message.repeatEveryMinutes || message.repeat));
  useEffect(() => {
    if (!hasRepeating) return undefined;
    const timer = setInterval(() => { void refresh(); }, 60_000);
    return () => clearInterval(timer);
  }, [hasRepeating, refresh]);

  const schedule = useCallback(async (input: ScheduleRequest & {
    content: string;
    options?: Record<string, unknown>;
  }) => {
    if (!sessionId) return false;

    try {
      const response = await api.scheduledMessages.create({
        sessionId,
        content: input.content,
        ...(input.scheduledFor ? { scheduledFor: input.scheduledFor.toISOString() } : {}),
        options: input.options,
        ...(input.repeatEveryMinutes ? { repeatEveryMinutes: input.repeatEveryMinutes } : {}),
        ...(input.repeat ? { repeat: input.repeat } : {}),
        ...(input.modelChoice ? { modelChoice: input.modelChoice } : {}),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      await refresh();
      announceSchedulesChanged();
      return true;
    } catch (error) {
      console.error('Failed to schedule message:', error);
      return false;
    }
  }, [refresh, sessionId]);

  const cancel = useCallback(async (id: string) => {
    try {
      await api.scheduledMessages.cancel(id);
    } catch (error) {
      console.error('Failed to cancel scheduled message:', error);
    }
    await refresh();
    announceSchedulesChanged();
  }, [refresh]);

  return { scheduledMessages, schedule, cancel, refresh };
}
