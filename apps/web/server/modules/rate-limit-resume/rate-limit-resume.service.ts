/**
 * naru: when a claude.ai plan limit stops a turn, schedule "continue" for the
 * moment the limit resets (MILESTONES M2). Only structured SDK data is used:
 *  - the stop signal is the main thread's assistant frame flagged
 *    `error: "rate_limit"` (verified in real transcripts);
 *  - the reset time comes from a `rate_limit_event` with `status: "rejected"`
 *    and `resetsAt` in epoch seconds. A rejected event without the error frame
 *    was served from overage, so nothing is scheduled.
 * The reply text is never parsed. At most two resumes in a row.
 *
 * naru (2026-11-29): a stop on the weekly limit is not resumed unless the user
 * turned that on (Settings > About). Its reset can be days away, and a turn
 * that wakes up on its own a week later is work the user had long moved on
 * from. The five-hour limit always resumes.
 */

import { tr } from '@/shared/i18n/index.js';

export const RESUME_MARKER = 'rate_limit_resume';
/** Marker for the resume naru schedules after the server stopped mid-turn. */
export const RECOVERY_MARKER = 'turn_recovery';
export const MAX_CONSECUTIVE_RESUMES = 2;
/** Sent a minute after the reset so the first request lands in the new window. */
export const RESUME_DELAY_AFTER_RESET_MS = 60_000;
export const RESUME_CONTENT = '이어서';

/** Locale-aware resume message ("Continue" / "이어서"). */
export function resumeContentFor(lang?: unknown): string {
  return tr(lang, 'resume.continue');
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/**
 * A reset further away than this is the weekly window's: the five-hour one is
 * never more than five hours off. Used when the limit does not say which it was.
 */
export const WEEKLY_RESET_AFTER_MS = 6 * HOUR_MS;

/** Which plan window stopped the turn. */
export type LimitWindow = 'five_hour' | 'weekly';

type SdkMessage = Record<string, unknown> | null | undefined;

/** The main thread stopped on the plan limit. */
export function isPlanLimitStop(message: SdkMessage): boolean {
  if (!message || message.type !== 'assistant') {
    return false;
  }
  if (typeof message.parent_tool_use_id === 'string' && message.parent_tool_use_id) {
    return false; // a subagent's limit surfaces as a failed tool call
  }
  return message.error === 'rate_limit';
}

/** The reset instant (epoch ms) from a rejected `rate_limit_event`, else null. */
export function readRejectedResetMs(message: SdkMessage): number | null {
  if (!message || message.type !== 'rate_limit_event') {
    return null;
  }
  const info = message.rate_limit_info as Record<string, unknown> | undefined;
  if (!info || info.status !== 'rejected') {
    return null;
  }
  const resetsAt = Number(info.resetsAt);
  if (!Number.isFinite(resetsAt) || resetsAt <= 0) {
    return null;
  }
  // Documented as epoch seconds; accept milliseconds too rather than scheduling decades ahead.
  return resetsAt < 1e12 ? resetsAt * 1000 : resetsAt;
}

/** The window a rejected `rate_limit_event` names (`rateLimitType`), else null. */
export function readRejectedLimitWindow(message: SdkMessage): LimitWindow | null {
  if (!message || message.type !== 'rate_limit_event') {
    return null;
  }
  const info = message.rate_limit_info as Record<string, unknown> | undefined;
  if (!info || info.status !== 'rejected' || typeof info.rateLimitType !== 'string') {
    return null;
  }
  if (info.rateLimitType === 'five_hour') {
    return 'five_hour';
  }
  // seven_day, seven_day_opus, seven_day_sonnet, seven_day_overage_included, ...
  return info.rateLimitType.startsWith('seven_day') ? 'weekly' : null;
}

/** The named window, or the one the reset's distance gives away. */
export function classifyLimitWindow(named: LimitWindow | null, resetsAtMs: number | null, now: number = Date.now()): LimitWindow | null {
  if (named) {
    return named;
  }
  if (resetsAtMs === null) {
    return null;
  }
  return resetsAtMs - now > WEEKLY_RESET_AFTER_MS ? 'weekly' : 'five_hour';
}

export type ResumeDecision =
  | { schedule: true; scheduledFor: Date; attempt: number; window: LimitWindow }
  | { schedule: false; reason: 'no_limit_stop' | 'no_reset_time' | 'too_many_resumes' | 'reset_out_of_range' | 'weekly_limit' };

/** Decides whether (and when) to schedule the resume after a turn ends. */
export function decideResume(input: {
  limitStopped: boolean;
  resetsAtMs: number | null;
  previousAttempt: number;
  /** The window the limit named; guessed from the reset time when null. */
  limitWindow?: LimitWindow | null;
  /** Settings > About: resume after the weekly limit too. Off by default. */
  resumeAfterWeekly?: boolean;
  now?: number;
}): ResumeDecision {
  const now = input.now ?? Date.now();
  if (!input.limitStopped) {
    return { schedule: false, reason: 'no_limit_stop' };
  }
  const window = classifyLimitWindow(input.limitWindow ?? null, input.resetsAtMs, now);
  if (window === 'weekly' && !input.resumeAfterWeekly) {
    return { schedule: false, reason: 'weekly_limit' };
  }
  if (input.resetsAtMs === null) {
    return { schedule: false, reason: 'no_reset_time' };
  }
  const attempt = input.previousAttempt + 1;
  if (attempt > MAX_CONSECUTIVE_RESUMES) {
    return { schedule: false, reason: 'too_many_resumes' };
  }
  if (input.resetsAtMs < now - DAY_MS || input.resetsAtMs > now + 8 * DAY_MS) {
    return { schedule: false, reason: 'reset_out_of_range' };
  }
  const at = Math.max(input.resetsAtMs + RESUME_DELAY_AFTER_RESET_MS, now + RESUME_DELAY_AFTER_RESET_MS);
  return { schedule: true, scheduledFor: new Date(at), attempt, window: window ?? 'five_hour' };
}

/** SQLite's CURRENT_TIMESTAMP ("2026-11-28 13:42:00") is UTC without a zone; ISO strings pass through. */
function parseDbTime(value: string | null | undefined): number {
  const text = String(value ?? '').trim();
  if (!text) return Number.NaN;
  const zoned = /[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(' ', 'T')}Z`;
  return Date.parse(zoned);
}

/**
 * Whether a pending plan-limit resume is for the weekly window. Rows scheduled
 * before the window was recorded tell it by how far ahead they were set.
 */
export function isWeeklyResumeSchedule(
  options: Record<string, unknown> | null | undefined,
  createdAt: string | null | undefined,
  scheduledFor: string | null | undefined,
): boolean {
  if (!options || options.naruAuto !== RESUME_MARKER) {
    return false;
  }
  if (options.naruLimitWindow === 'weekly' || options.naruLimitWindow === 'five_hour') {
    return options.naruLimitWindow === 'weekly';
  }
  const created = parseDbTime(createdAt);
  const due = parseDbTime(scheduledFor);
  return Number.isFinite(created) && Number.isFinite(due) && due - created > WEEKLY_RESET_AFTER_MS;
}

/** The resume attempt a turn was started for (0 for a turn the user sent). */
export function readResumeAttempt(options: Record<string, unknown> | null | undefined): number {
  if (!options || options.naruAuto !== RESUME_MARKER) {
    return 0;
  }
  const attempt = Number(options.naruAutoAttempt);
  return Number.isInteger(attempt) && attempt > 0 ? attempt : 0;
}

/** Whether a scheduled message was created by naru itself (not picked by the user). */
export function isServerCreatedSchedule(options: Record<string, unknown> | null | undefined): boolean {
  return Boolean(options && typeof options.naruAuto === 'string' && options.naruAuto);
}

/** Options the resume turn runs under: the original run's mode and tools settings, plus the marker. */
export function buildResumeOptions(
  original: Record<string, unknown>,
  attempt: number,
  marker: string = RESUME_MARKER,
  limitWindow?: LimitWindow,
  targetAccount?: { id: string; alias?: string | null } | null,
): Record<string, unknown> {
  const carried: Record<string, unknown> = {};
  // naru (2026-12-10): a schedule's run-only model and the schedule mark ride along (schedule-models.ts).
  for (const key of ['permissionMode', 'toolsSettings', 'model', 'effort', 'naruRunModelOnly', 'naruSchedule']) {
    if (original[key] !== undefined) {
      carried[key] = original[key];
    }
  }
  const resume: Record<string, unknown> = { ...carried, naruAuto: marker, naruAutoAttempt: attempt };
  if (limitWindow) {
    resume.naruLimitWindow = limitWindow;
  }
  if (targetAccount?.id) {
    resume.naruTargetAccountId = targetAccount.id;
    if (targetAccount.alias) {
      resume.naruTargetAccountAlias = targetAccount.alias;
    }
  }
  return resume;
}
