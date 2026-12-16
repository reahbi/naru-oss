import { userDb } from '@/modules/database/index.js';
import { createNotificationEvent, notifyUserIfEnabled } from '@/modules/notifications/index.js';

/**
 * naru (M6, MILESTONES "알림 종류", "notification kinds"): the two notifications naru adds on top of
 * CloudCLI's (action required, stop, error). Each has its own on/off switch in
 * Settings > Notifications (`events.review`, `events.resumeFailed`).
 */
const ownerId = (userId?: number | string | null) => userId ?? userDb.getFirstUser()?.id ?? null;

/** A work card moved to "To review" (completion proposed, PR opened). */
export function notifyCardReview(input: { sessionId: string; title: string; detail: string | null; userId?: number | string | null }) {
  const userId = ownerId(input.userId);
  if (!userId) return;
  notifyUserIfEnabled({
    userId,
    event: createNotificationEvent({
      provider: 'claude',
      sessionId: input.sessionId,
      kind: 'review',
      code: 'card.review',
      meta: { title: input.title, detail: input.detail },
      dedupeKey: `review:${input.sessionId}:${input.detail ?? ''}`,
    } as never),
  } as never);
}

/** A plan-limit stop that naru could not resume on its own, or a resume that failed to start. */
export function notifyResumeFailed(input: { sessionId: string; reason: string; userId?: number | string | null }) {
  const userId = ownerId(input.userId);
  if (!userId) return;
  notifyUserIfEnabled({
    userId,
    event: createNotificationEvent({
      provider: 'claude',
      sessionId: input.sessionId,
      kind: 'resume_failed',
      code: 'resume.failed',
      meta: { reason: input.reason },
      dedupeKey: `resume-failed:${input.sessionId}:${input.reason}`,
    } as never),
  } as never);
}

/** Readable reasons for decideResume's codes. */
export const RESUME_FAILURE_TEXT: Record<string, string> = {
  no_reset_time: 'the limit did not say when it resets',
  too_many_resumes: 'it already resumed twice in a row',
  reset_out_of_range: 'the reset time looked wrong',
  weekly_limit: 'it was the weekly limit (Settings > About can resume after it too)',
};

/** naru (M16, channels.md): outside news arrived in the mailbox (a to-do item, not a plain notice). */
export function notifyMailboxItem(input: { itemId: string; source: string; text: string; userId?: number | string | null }) {
  const userId = ownerId(input.userId);
  if (!userId) return;
  notifyUserIfEnabled({
    userId,
    event: createNotificationEvent({
      provider: 'system',
      sessionId: null,
      kind: 'mailbox',
      code: 'mailbox.new',
      meta: { itemId: input.itemId, source: input.source, text: input.text },
      dedupeKey: `mailbox:${input.itemId}`,
    } as never),
  } as never);
}
