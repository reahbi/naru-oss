import { appConfigDb } from '@/modules/database/index.js';

/**
 * naru (2026-11-29): whether a turn the weekly plan limit stopped is resumed
 * when that limit resets (Settings > About). Off unless the user turns it on:
 * the weekly reset can be days away, and work that starts again on its own
 * that much later is rarely still wanted. The five-hour limit always resumes.
 *
 * Kept per computer, like the idle-archive window: the resume is decided by the
 * server whose Claude hit the limit, with no screen open.
 */
const RESUME_AFTER_WEEKLY_KEY = 'naru_resume_after_weekly_limit';

export function readResumeAfterWeekly(): boolean {
  try {
    return appConfigDb.get(RESUME_AFTER_WEEKLY_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeResumeAfterWeekly(value: unknown): boolean {
  const enabled = value === true;
  appConfigDb.set(RESUME_AFTER_WEEKLY_KEY, enabled ? '1' : '0');
  return enabled;
}
