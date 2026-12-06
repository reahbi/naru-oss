/**
 * naru (M11, specs/everyday-flow.md §5.4): clock-time rules for scheduled
 * messages, in this computer's local time zone.
 *
 * Kept free of imports so the database layer can use it without a cycle.
 * Local dates are built with `new Date(y, m, d, hh, mm)`, which is how the
 * JavaScript runtime resolves a wall-clock time on Mac and Windows alike: a
 * time skipped by a daylight-saving jump moves forward past the gap, and a
 * repeated one resolves to its first occurrence.
 */

export type RepeatKind = 'daily' | 'weekdays';
/** naru (2026-11-09): `weekly` is set from the 일정 form only; Claude's tool still offers daily/weekdays. */
export type RepeatRule =
  | { kind: RepeatKind; time: string }
  | { kind: 'weekly'; time: string; weekday: number };

/** One-shot messages and repeats more than this late when claimed are not sent (marked missed). */
export const MISSED_AFTER_MS = 5 * 60_000;
/** Bounds for an interval repeat: no tighter than the dispatcher can honour, no looser than a week. */
export const MIN_REPEAT_MINUTES = 5;
export const MAX_REPEAT_MINUTES = 7 * 24 * 60;
/** How far ahead a message may be scheduled. Beyond this it is almost certainly a mistake. */
export const MAX_SCHEDULE_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[ T]([01]?\d|2[0-3]):([0-5]\d)$/;

export class ScheduleTimeError extends Error {}

export function isRepeatKind(value: unknown): value is RepeatKind {
  return value === 'daily' || value === 'weekdays';
}

/** 'H:MM' / 'HH:MM' → normalized 'HH:MM', or null. */
export function normalizeClockTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = TIME_RE.exec(value.trim());
  if (!match) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

/** A `{ kind, time }` rule from untrusted input, or null when it is not one. */
export function readRepeatRule(value: unknown): RepeatRule | null {
  if (!value || typeof value !== 'object') return null;
  const { kind, time, weekday } = value as Record<string, unknown>;
  const normalized = normalizeClockTime(time);
  if (kind === 'weekly') {
    const day = Number(weekday);
    return normalized && Number.isInteger(day) && day >= 0 && day <= 6
      ? { kind: 'weekly', time: normalized, weekday: day }
      : null;
  }
  return isRepeatKind(kind) && normalized ? { kind, time: normalized } : null;
}

function splitTime(time: string): [number, number] {
  const [hh, mm] = time.split(':').map(Number);
  return [hh, mm];
}

function fitsRule(date: Date, rule: RepeatRule): boolean {
  if (rule.kind === 'weekly') return date.getDay() === rule.weekday;
  return rule.kind === 'daily' || (date.getDay() >= 1 && date.getDay() <= 5);
}

/** The first time of the rule strictly after `after` (local time). */
export function nextOccurrence(rule: RepeatRule, after: Date): Date {
  const [hh, mm] = splitTime(rule.time);
  for (let i = 0; i < 10; i += 1) {
    const candidate = new Date(after.getFullYear(), after.getMonth(), after.getDate() + i, hh, mm, 0, 0);
    if (candidate.getTime() > after.getTime() && fitsRule(candidate, rule)) return candidate;
  }
  // Unreachable: within ten days there is always a weekday.
  throw new ScheduleTimeError('No next occurrence');
}

/** The last time of the rule at or before `at` (local time). */
export function previousOccurrence(rule: RepeatRule, at: Date): Date {
  const [hh, mm] = splitTime(rule.time);
  for (let i = 0; i < 10; i += 1) {
    const candidate = new Date(at.getFullYear(), at.getMonth(), at.getDate() - i, hh, mm, 0, 0);
    if (candidate.getTime() <= at.getTime() && fitsRule(candidate, rule)) return candidate;
  }
  throw new ScheduleTimeError('No previous occurrence');
}

/**
 * The most recent slot of a schedule that is due at `now` — the one a late
 * claim is judged by. For a one-shot it is the scheduled time itself; for a
 * repeat it is the last slot that has come round, so a 15-minute monitor that
 * was due 40 minutes ago but has a slot two minutes ago is still on time.
 */
export function latestDueSlot(
  scheduledFor: Date,
  now: Date,
  repeat: { everyMinutes?: number | null; rule?: RepeatRule | null },
): Date {
  if (repeat.everyMinutes) {
    const stepMs = repeat.everyMinutes * 60_000;
    const steps = Math.max(0, Math.floor((now.getTime() - scheduledFor.getTime()) / stepMs));
    return new Date(scheduledFor.getTime() + steps * stepMs);
  }
  if (repeat.rule) {
    const previous = previousOccurrence(repeat.rule, now);
    return previous.getTime() > scheduledFor.getTime() ? previous : scheduledFor;
  }
  return scheduledFor;
}

const pad = (value: number) => String(value).padStart(2, '0');
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** 'YYYY-MM-DD HH:MM' in local time. */
export function formatLocal(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function localWeekday(date: Date): string {
  return WEEKDAYS[date.getDay()];
}

export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
  } catch {
    return 'local';
  }
}

export type WhenInput = {
  inMinutes?: number | null;
  at?: string | null;
  repeat?: RepeatKind | null;
  everyMinutes?: number | null;
};

export type ResolvedWhen = {
  scheduledFor: Date;
  repeat: RepeatRule | null;
  repeatEveryMinutes: number | null;
};

/**
 * Turns what Claude passes (relative minutes, or a local clock time, plus an
 * optional repeat) into the first send time. Claude knows the date but not the
 * time, so it never computes an instant itself; the server does it here in this
 * computer's time zone and hands the result back to be told to the user.
 */
export function resolveWhen(input: WhenInput, now: Date = new Date()): ResolvedWhen {
  const hasMinutes = input.inMinutes !== undefined && input.inMinutes !== null;
  const at = typeof input.at === 'string' ? input.at.trim() : '';
  const hasEvery = input.everyMinutes !== undefined && input.everyMinutes !== null;
  const repeatKind = input.repeat ?? null;

  if (repeatKind !== null && !isRepeatKind(repeatKind)) {
    throw new ScheduleTimeError('repeat must be "daily" or "weekdays".');
  }
  if (hasMinutes && at) {
    throw new ScheduleTimeError('Give either in_minutes or at, not both.');
  }
  if (repeatKind && hasEvery) {
    throw new ScheduleTimeError('Use either repeat (daily/weekdays) or every_minutes, not both.');
  }

  let everyMinutes: number | null = null;
  if (hasEvery) {
    const value = Number(input.everyMinutes);
    if (!Number.isInteger(value) || value < MIN_REPEAT_MINUTES || value > MAX_REPEAT_MINUTES) {
      throw new ScheduleTimeError(`every_minutes must be a whole number from ${MIN_REPEAT_MINUTES} to ${MAX_REPEAT_MINUTES}.`);
    }
    everyMinutes = value;
  }

  if (repeatKind) {
    if (hasMinutes) {
      throw new ScheduleTimeError('A daily or weekday repeat needs a clock time: pass at as "HH:MM".');
    }
    if (!at) {
      throw new ScheduleTimeError('A daily or weekday repeat needs at: "HH:MM".');
    }
  }

  let scheduledFor: Date;
  let rule: RepeatRule | null = null;

  if (hasMinutes) {
    const minutes = Number(input.inMinutes);
    if (!Number.isFinite(minutes) || minutes < 1) {
      throw new ScheduleTimeError('in_minutes must be at least 1.');
    }
    scheduledFor = new Date(now.getTime() + Math.round(minutes * 60_000));
  } else if (at) {
    const timeOnly = normalizeClockTime(at);
    const dated = DATE_TIME_RE.exec(at);
    if (timeOnly) {
      const ruleForAt: RepeatRule = { kind: repeatKind ?? 'daily', time: timeOnly };
      // Today at that time if it is still ahead, else the next day that fits.
      scheduledFor = nextOccurrence(ruleForAt, now);
      if (repeatKind) rule = ruleForAt;
    } else if (dated) {
      const [, y, mo, d, hh, mm] = dated;
      const year = Number(y);
      const month = Number(mo) - 1;
      const day = Number(d);
      const probe = new Date(year, month, day, 12, 0, 0, 0);
      if (probe.getFullYear() !== year || probe.getMonth() !== month || probe.getDate() !== day) {
        throw new ScheduleTimeError(`${at} is not a real date.`);
      }
      const time = `${hh.padStart(2, '0')}:${mm}`;
      if (repeatKind) {
        rule = { kind: repeatKind, time };
        // The first occurrence on or after that date and after now (a weekday
        // repeat starting on a Saturday begins Monday).
        const dayStart = new Date(year, month, day, 0, 0, 0, 0).getTime() - 1;
        scheduledFor = nextOccurrence(rule, new Date(Math.max(dayStart, now.getTime())));
      } else {
        scheduledFor = new Date(year, month, day, Number(hh), Number(mm), 0, 0);
        if (scheduledFor.getTime() <= now.getTime()) {
          throw new ScheduleTimeError(`${at} is already past (now ${formatLocal(now)}).`);
        }
      }
    } else {
      throw new ScheduleTimeError('at must be "HH:MM" or "YYYY-MM-DD HH:MM" in local time.');
    }
  } else if (everyMinutes) {
    scheduledFor = new Date(now.getTime() + everyMinutes * 60_000);
  } else {
    throw new ScheduleTimeError('Say when: in_minutes, or at ("HH:MM" / "YYYY-MM-DD HH:MM").');
  }

  if (scheduledFor.getTime() - now.getTime() > MAX_SCHEDULE_AHEAD_MS) {
    throw new ScheduleTimeError('That is too far in the future to schedule (over a year).');
  }

  return { scheduledFor, repeat: rule, repeatEveryMinutes: everyMinutes };
}

/** How a repeat reads back: 'daily 08:00', 'weekdays 08:00', 'every 30 min'. */
export function describeRepeat(rule: RepeatRule | null, everyMinutes: number | null): string | null {
  if (rule) return rule.kind === 'weekly' ? `weekly ${WEEKDAYS[rule.weekday]} ${rule.time}` : `${rule.kind} ${rule.time}`;
  if (everyMinutes) return `every ${everyMinutes} min`;
  return null;
}

/** naru (M12): options flag on a schedule naru took over from `/loop`'s `ScheduleWakeup`. */
export const LOOP_OPTION = 'naruLoop';

export function isLoopSchedule(options: Record<string, unknown>): boolean {
  return options[LOOP_OPTION] === true;
}

/**
 * naru (claude-tools.md §2.4): options key for work another conversation handed
 * this one. Like a `/loop` run it waits for a busy conversation instead of
 * cutting into its turn — nobody picked this moment on purpose.
 */
export const HANDOFF_OPTION = 'naruHandoff';

export function isHandoffSchedule(options: Record<string, unknown>): boolean {
  return options[HANDOFF_OPTION] === true;
}

/** naru: options key for the short name Claude gives a schedule, shown in the list instead of the request text. */
export const TITLE_OPTION = 'naruTitle';
const TITLE_MAX = 60;

export function withScheduleTitle(options: Record<string, unknown>, title: string | undefined): Record<string, unknown> {
  const trimmed = title?.replace(/\s+/g, ' ').trim();
  if (!trimmed) return options;
  return { ...options, [TITLE_OPTION]: trimmed.length > TITLE_MAX ? `${trimmed.slice(0, TITLE_MAX - 1)}…` : trimmed };
}

export function readScheduleTitle(options: Record<string, unknown> | null | undefined): string | null {
  const value = options?.[TITLE_OPTION];
  return typeof value === 'string' && value.trim() ? value : null;
}
