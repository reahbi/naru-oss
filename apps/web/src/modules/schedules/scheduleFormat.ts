// naru (M11 W6, docs/specs/everyday-flow.md §4·§5.4): the words the "예약" screens use
// for when a message goes, how it repeats and which group it sits in.
import type { ScheduledMessage, ScheduleRepeatRule } from '@/shared/types';

/** i18next's `t`, narrowed to what these helpers call. */
export type ScheduleT = (key: string, options?: Record<string, unknown>) => string;

/** Missed one-shots stay listed this long (the server keeps the same window). */
export const MISSED_LISTED_FOR_MS = 7 * 24 * 60 * 60 * 1000;

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Whole calendar days from `now` to `target` in local time: 0 today, 1 tomorrow, -1 yesterday. */
export function calendarDayDiff(target: Date, now: Date): number {
  return Math.round((startOfDay(target) - startOfDay(now)) / 86_400_000);
}

/**
 * "내일 오전 8:00" / "Tomorrow 8:00 AM" — the day as a word when it is near,
 * a short date otherwise, then the clock time in the viewer's locale.
 */
export function formatScheduleWhen(value: string | Date, now: Date, locale: string, t: ScheduleT): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date);
  const diff = calendarDayDiff(date, now);
  const day = diff === 0
    ? t('schedule.day.today', { defaultValue: 'Today' })
    : diff === 1
      ? t('schedule.day.tomorrow', { defaultValue: 'Tomorrow' })
      : diff === -1
        ? t('schedule.day.yesterday', { defaultValue: 'Yesterday' })
        : new Intl.DateTimeFormat(locale, {
          month: 'short',
          day: 'numeric',
          weekday: 'short',
          ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' as const } : {}),
        }).format(date);
  return `${day} ${time}`;
}

/** "매일 08:00" · "평일 08:00" · "30분마다" · "4시간마다", or null for a one-shot. */
export function formatRepeatLabel(message: Pick<ScheduledMessage, 'repeat' | 'repeatEveryMinutes'>, t: ScheduleT): string | null {
  if (message.repeat?.kind === 'daily') {
    return t('schedule.rule.daily', { time: message.repeat.time, defaultValue: 'Every day {{time}}' });
  }
  if (message.repeat?.kind === 'weekdays') {
    return t('schedule.rule.weekdays', { time: message.repeat.time, defaultValue: 'Weekdays {{time}}' });
  }
  if (message.repeat?.kind === 'weekly') {
    const days = Array.isArray(message.repeat.weekdays) && message.repeat.weekdays.length > 0
      ? message.repeat.weekdays
      : [message.repeat.weekday];
    const dayLabel = days
      .map((d) => t(`schedule.weekday.${d}`, { defaultValue: WEEKDAY_DEFAULTS[d] }))
      .join('·');
    return t('schedule.rule.weekly', {
      day: dayLabel,
      time: message.repeat.time,
      defaultValue: 'Every {{day}} {{time}}',
    });
  }
  if (message.repeat?.kind === 'cron') {
    return t('schedule.rule.cron', {
      expression: message.repeat.expression,
      defaultValue: 'Cron {{expression}}',
    });
  }
  const minutes = message.repeatEveryMinutes;
  if (!minutes) return null;
  if (minutes % 60 === 0) {
    return t('schedule.rule.everyHours', { hours: minutes / 60, defaultValue: 'Every {{hours}} h' });
  }
  return t('schedule.rule.everyMinutes', { minutes, defaultValue: 'Every {{minutes}} min' });
}

export const WEEKDAY_DEFAULTS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Who set it, for the small mark on the row. naru's own resumes never reach the list. */
const AI_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', cursor: 'Cursor', opencode: 'OpenCode' };

/** The name of the AI that set a schedule: the AI of the conversation it goes to (Claude when unknown). */
export function scheduleCreatorAiName(provider: string | null | undefined): string {
  return (provider && AI_NAMES[provider]) || 'Claude';
}

export function scheduleCreator(message: Pick<ScheduledMessage, 'createdBy'>): 'claude' | 'user' {
  return message.createdBy === 'claude' ? 'claude' : 'user';
}

const isUserFacing = (message: ScheduledMessage) => !message.serverCreated && message.createdBy !== 'server';

export type ScheduleGroups = {
  /** Waiting to go, soonest first. */
  pending: ScheduledMessage[];
  /** Not sent because the computer was off, in the last week, newest first. */
  missed: ScheduledMessage[];
};

/** The "대기 / 못 보냄" groups of the panel; naru's own resumes are left out. */
export function groupSchedules(rows: ScheduledMessage[], now: Date): ScheduleGroups {
  const shown = rows.filter(isUserFacing);
  const pending = shown
    .filter((row) => row.status === 'pending')
    .sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor));
  const missed = shown
    .filter((row) => row.status === 'missed' && now.getTime() - new Date(row.missedAt ?? row.scheduledFor).getTime() <= MISSED_LISTED_FOR_MS)
    .sort((a, b) => (b.missedAt ?? b.scheduledFor).localeCompare(a.missedAt ?? a.scheduledFor));
  return { pending, missed };
}

/** The n of "예약 n": schedules waiting to go (all computers, naru's own resumes left out). */
export function countPendingSchedules(rows: ScheduledMessage[], sessionId?: string | null): number {
  return rows.filter((row) => row.status === 'pending' && isUserFacing(row) && (!sessionId || row.sessionId === sessionId)).length;
}

/**
 * The per-session list above the composer: waiting and failed ones as before,
 * plus missed ones from the last week (dimmed there). Sent and cancelled rows
 * never show.
 */
export function sessionListRows(rows: ScheduledMessage[], now: Date): ScheduledMessage[] {
  return rows.filter((row) => row.status === 'pending'
    || row.status === 'failed'
    || (row.status === 'missed' && now.getTime() - new Date(row.missedAt ?? row.scheduledFor).getTime() <= MISSED_LISTED_FOR_MS));
}

const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "08:00" style, as the server's `repeat.time` wants it; null if it is not one. */
export function readRepeatTime(value: string): string | null {
  return HH_MM.test(value) ? value : null;
}

function parseCronPart(field: string, min: number, max: number, allowSevenAsZero = false): Set<number> | null {
  const result = new Set<number>();
  for (const seg of field.split(',')) {
    const trimmed = seg.trim();
    if (!trimmed) return null;
    const [rangePart, stepPart, extra] = trimmed.split('/');
    if (extra !== undefined) return null;
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) return null;
    let start = min;
    let end = max;
    if (rangePart !== '*') {
      const [a, b, more] = rangePart.split('-');
      if (more !== undefined) return null;
      start = Number(a);
      end = b === undefined ? start : Number(b);
      if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
      const hi = allowSevenAsZero ? 7 : max;
      if (start < min || end < min || start > hi || end > hi || start > end) return null;
    }
    for (let v = start; v <= end; v += step) {
      result.add(allowSevenAsZero && v === 7 ? 0 : v);
    }
  }
  return result.size > 0 ? result : null;
}

/** Client-side preview of the next `count` local occurrences of a 5-field cron expression. */
export function previewCronOccurrences(expression: string, from: Date, count = 3): Date[] {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return [];
  const minutes = parseCronPart(parts[0], 0, 59);
  const hours = parseCronPart(parts[1], 0, 23);
  const dom = parseCronPart(parts[2], 1, 31);
  const months = parseCronPart(parts[3], 1, 12);
  const dow = parseCronPart(parts[4], 0, 6, true);
  if (!minutes || !hours || !dom || !months || !dow) return [];
  const domWild = parts[2] === '*';
  const dowWild = parts[4] === '*';

  const matches: Date[] = [];
  const cursor = new Date(from.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  const limit = new Date(from.getTime() + 366 * 86_400_000);
  let guard = 0;
  while (cursor <= limit && matches.length < count && guard < 600_000) {
    guard += 1;
    if (!months.has(cursor.getMonth() + 1)) {
      cursor.setMonth(cursor.getMonth() + 1, 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    const dayMatch = domWild && dowWild
      ? true
      : domWild
        ? dow.has(cursor.getDay())
        : dowWild
          ? dom.has(cursor.getDate())
          : dom.has(cursor.getDate()) || dow.has(cursor.getDay());
    if (!dayMatch) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (!hours.has(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (minutes.has(cursor.getMinutes())) {
      matches.push(new Date(cursor.getTime()));
    }
    cursor.setMinutes(cursor.getMinutes() + 1, 0, 0);
  }
  return matches;
}

/**
 * The next slot of a repeat rule in this browser's local time — only
 * for the "다음: 내일 오전 8:00" preview in the composer. The server computes
 * the real one in the sending computer's local time.
 */
export function previewNextOccurrence(rule: ScheduleRepeatRule, now: Date): Date | null {
  if (rule.kind === 'cron') {
    return previewCronOccurrences(rule.expression, now, 1)[0] ?? null;
  }
  const match = HH_MM.exec(rule.time);
  if (!match) return null;
  const days = rule.kind === 'weekly'
    ? (Array.isArray(rule.weekdays) && rule.weekdays.length > 0 ? rule.weekdays : [rule.weekday])
    : null;
  const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(match[1]), Number(match[2]));
  for (let i = 0; i < 8; i += 1) {
    const day = candidate.getDay();
    const allowed = rule.kind === 'weekly'
      ? Boolean(days?.includes(day))
      : rule.kind === 'daily' || (day >= 1 && day <= 5);
    if (allowed && candidate.getTime() > now.getTime()) return candidate;
    candidate.setDate(candidate.getDate() + 1);
  }
  return null;
}

const TITLE_MAX = 60;

/**
 * The short name a schedule is listed by: the title Claude gave it
 * (`options.naruTitle`), else a leading "[…]" label of the request (the
 * part after a short "운영 예약:" style prefix), else its first line.
 */
export function scheduleTitle(message: Pick<ScheduledMessage, 'content' | 'options'>): string {
  const given = message.options?.naruTitle;
  if (typeof given === 'string' && given.trim()) return given.trim();
  const content = message.content.trim();
  const bracket = /^\[([^\]\n]{1,120})\]/.exec(content);
  if (bracket) {
    const label = bracket[1].trim();
    const colon = label.indexOf(':');
    const named = colon > 0 && colon <= 12 ? label.slice(colon + 1).trim() : label;
    if (named) return named;
  }
  const firstLine = content.split('\n')[0].trim();
  return firstLine.length > TITLE_MAX ? `${firstLine.slice(0, TITLE_MAX - 1)}…` : firstLine;
}

/** The request without the "[…]" label the title came from, for the opened card. */
export function scheduleBody(message: Pick<ScheduledMessage, 'content' | 'options'>): string {
  const content = message.content.trim();
  const given = message.options?.naruTitle;
  if (typeof given === 'string' && given.trim()) return content;
  return content.replace(/^\[[^\]\n]{1,120}\]\s*/, '') || content;
}

/**
 * The dispatcher's "Skipped at 02:00 UTC — the session was busy." in the
 * viewer's own words and clock; other reasons come back unchanged.
 */
export function formatScheduleReason(reason: string, locale: string, t: ScheduleT): string {
  const skipped = /^Skipped at (\d{2}):(\d{2}) UTC/.exec(reason);
  if (!skipped) return reason;
  const at = new Date();
  at.setUTCHours(Number(skipped[1]), Number(skipped[2]), 0, 0);
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(at);
  return t('schedule.skippedBusy', { time, defaultValue: 'Skipped {{time}} — the chat was busy' });
}
