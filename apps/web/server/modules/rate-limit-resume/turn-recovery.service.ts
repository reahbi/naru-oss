import { inflightTurnsDb, scheduledMessagesDb, sessionsDb } from '@/modules/database/index.js';
import { resolveUserLanguage } from '@/modules/user/user-language.js';

import { RECOVERY_MARKER, resumeContentFor, buildResumeOptions } from './rate-limit-resume.service.js';

/** Sent a few seconds after startup, once the dispatcher is polling. */
const RECOVERY_DELAY_MS = 5_000;
const MAX_RECOVERIES = 2;

function readOptions(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/**
 * naru (M2): turns that were running when the server stopped are resumed with
 * "이어서" under their original permission mode and tools settings, so a
 * default-mode session asks for its approvals again instead of being raised.
 * Call once at startup, after the database is ready.
 */
export function recoverInterruptedTurns(now: number = Date.now()): number {
  const rows = inflightTurnsDb.takeAll();
  let scheduled = 0;
  for (const row of rows) {
    if (!sessionsDb.getSessionById(row.session_id)) {
      continue;
    }
    const original = readOptions(row.options);
    // A recovery turn cut off again is retried once more, then left alone, so
    // a turn that crashes the server cannot loop forever.
    const attempt = original.naruAuto === RECOVERY_MARKER ? (Number(original.naruAutoAttempt) || 1) + 1 : 1;
    if (attempt > MAX_RECOVERIES) {
      console.warn('[naru] Turn was interrupted again after recovery; not resuming', { sessionId: row.session_id });
      continue;
    }
    scheduledMessagesDb.create({
      userId: row.user_id,
      sessionId: row.session_id,
      content: resumeContentFor(resolveUserLanguage(row.user_id)),
      options: buildResumeOptions(original, attempt, RECOVERY_MARKER),
      scheduledFor: new Date(now + RECOVERY_DELAY_MS),
    });
    scheduled += 1;
    console.log('[naru] Turn was interrupted by a server stop; resume scheduled', { sessionId: row.session_id, startedAt: row.started_at });
  }
  return scheduled;
}
