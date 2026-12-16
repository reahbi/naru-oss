import { rowRepeatRule, scheduledMessagesDb, workLogDb } from '@/modules/database/index.js';
import type { ScheduledMessageRow, SessionDigestLineRow, WorkLogLineRow } from '@/modules/database/index.js';
import { isServerCreatedSchedule } from '@/modules/rate-limit-resume/index.js';
import type { RepeatRule } from '@/modules/scheduled-messages/schedule-time.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';

import { handsDecisionBack, sessionStatus, type BoardSnapshot, type FlowStatus, type FlowWaiting } from './flow.routes.js';

/**
 * naru (M11, docs/specs/everyday-flow.md §5.2·§5.3): the one line under a
 * session in the lists (web sidebar, phone drawer) — "where has it got to" —
 * drawn from what the flow already wrote. No model call.
 *
 * Picked in this order:
 *   mine       a question or approval the agent is stopped on (its text)
 *   running    "하는 중: " + the first 40 characters of this turn's request
 *   scheduled  "예약 · <local time> · <what>" — the next pending schedule the user or Claude set
 *   decide     "정할 것: " + the summarizer's waiting text (a finished turn that asks something back)
 *   status     the summarizer's status line
 *   preview    the newest turn's free preview
 *
 * `line` is the whole Korean line (the phone shows it as is); `lineKind` and
 * `lineText` (the part after the prefix) let the web say the prefix in the
 * screen's language and colour "정할 것".
 */
export type SessionFlowLineKind = 'mine' | 'running' | 'scheduled' | 'decide' | 'status' | 'preview';

export type SessionFlow = {
  status: FlowStatus;
  waiting: FlowWaiting;
  line: string | null;
  lineKind: SessionFlowLineKind | null;
  lineText: string | null;
  /** The next pending schedule the user or Claude set (naru's own resumes are left out), ISO. */
  scheduledAt: string | null;
  /** That schedule's clock repeat ('daily' | 'weekdays'), or null. */
  repeat: RepeatRule | null;
  /** When the newest turn ended (ISO), or null for a session the work log has not seen. */
  at: string | null;
};

/** "하는 중: " takes this many characters of the request. */
export const RUNNING_ASK_CHARS = 40;
/** The scheduled message's words in the line. */
const SCHEDULE_CONTENT_CHARS = 30;
/** No line is longer than this (the screens cut it again with an ellipsis). */
const LINE_MAX_CHARS = 140;

const oneLine = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
const clip = (text: string, max: number) => (Array.from(text).length > max ? `${Array.from(text).slice(0, max).join('')}…` : text);

/** The paragraph a reply ends on, without the list of choices that may close it (the ask above it). */
export function closingParagraph(text: string | null | undefined): string {
  const isItem = (line: string) => /^\s*(?:[-*•]|\d+[.)])\s/.test(line);
  const paragraphs = (text ?? '').split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  for (let index = paragraphs.length - 1; index >= 0; index -= 1) {
    const lines = paragraphs[index].split('\n');
    while (lines.length > 0 && isItem(lines[lines.length - 1])) lines.pop();
    if (lines.length > 0) return oneLine(lines.join(' ').replace(/\*\*/g, ''));
  }
  return '';
}

const pad2 = (value: number) => String(value).padStart(2, '0');
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/**
 * "08:00" today, "내일 08:00", "11/06 08:00" later; "매일 08:00" / "평일 08:00" for a
 * clock repeat. In this computer's local time — the one the schedule fires in.
 */
export function scheduleWhen(at: string, repeat: RepeatRule | null, now: number, lang: unknown = 'ko'): string {
  if (repeat) {
    if (repeat.kind === 'cron') return repeat.cron;
    if (repeat.kind === 'weekdays') return tr(lang, 'flow.repeatWeekdays', { time: repeat.time });
    if (repeat.kind === 'weekly') {
      const dayLabels = lang === 'en' ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] : ['일', '월', '화', '수', '목', '금', '토'];
      const days = (repeat.weekdays && repeat.weekdays.length > 0 ? repeat.weekdays : [repeat.weekday])
        .map((d) => dayLabels[d] ?? '')
        .filter(Boolean)
        .join('·');
      return days ? `${days} ${repeat.time}` : repeat.time;
    }
    return tr(lang, 'flow.repeatDaily', { time: repeat.time });
  }
  const date = new Date(at);
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const days = Math.round((startOfDay(date) - startOfDay(new Date(now))) / 86_400_000);
  if (days <= 0) return time;
  if (days === 1) return tr(lang, 'flow.tomorrow', { time });
  return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}

function prefixFor(kind: SessionFlowLineKind, lang: unknown): string {
  if (kind === 'running') return tr(lang, 'flow.prefixRunning');
  if (kind === 'scheduled') return tr(lang, 'flow.prefixScheduled');
  if (kind === 'decide') return tr(lang, 'flow.prefixDecide');
  return '';
}

function readOptions(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The user's or Claude's next plan for the session (naru's limit resumes and turn recovery are not plans). */
export function nextUserSchedule(rows: ScheduledMessageRow[]): ScheduledMessageRow | null {
  return rows.find((row) => row.status === 'pending' && !isServerCreatedSchedule(readOptions(row.options))) ?? null;
}

/** Sessions among these with a pending schedule the user or Claude set (status "scheduled" when idle). */
export function sessionsWithUserSchedule(sessionIds: string[]): Set<string> {
  const bySession = new Map<string, ScheduledMessageRow[]>();
  for (const row of scheduledMessagesDb.listPendingForSessions([...new Set(sessionIds)])) {
    bySession.set(row.session_id, [...(bySession.get(row.session_id) ?? []), row]);
  }
  return new Set([...bySession].filter(([, rows]) => nextUserSchedule(rows)).map(([id]) => id));
}

export type SessionFlowInput = {
  last: WorkLogLineRow | null;
  digest: SessionDigestLineRow | null;
  board: BoardSnapshot;
  schedule: ScheduledMessageRow | null;
  now: number;
  lang?: string;
};

/** The flow field of one session (pure: the batch reader below gathers its inputs). */
export function buildSessionFlow({ last, digest, board, schedule, now, lang = 'ko' }: SessionFlowInput): SessionFlow {
  const { status, waiting } = sessionStatus(last, board, now, { scheduled: Boolean(schedule) });
  const repeat = schedule ? rowRepeatRule(schedule) : null;
  // A digest speaks for the turns it read; a newer turn makes its waiting text stale.
  const digestIsCurrent = Boolean(digest && last && digest.last_turn_index >= last.turn_index);

  let kind: SessionFlowLineKind | null = null;
  let text = '';
  const pick = (candidate: SessionFlowLineKind, value: string | null | undefined) => {
    const cleaned = oneLine(value);
    if (kind || !cleaned) return;
    kind = candidate;
    text = cleaned;
  };

  if (status === 'mine') {
    pick('mine', board?.waitingDetail);
    pick('mine', digestIsCurrent ? digest?.waiting : null);
    pick('mine', last?.preview);
    pick('mine', tr(lang, waiting === 'question' ? 'flow.waitingQuestion' : 'flow.waitingApproval'));
  }
  if (status === 'running') {
    const ask = last?.outcome === 'running' ? oneLine(last.ask) : '';
    if (ask) pick('running', clip(ask, RUNNING_ASK_CHARS));
    else { kind = 'running'; text = ''; }
  }
  if (schedule && status !== 'mine' && status !== 'running') {
    const what = clip(oneLine(schedule.content), SCHEDULE_CONTENT_CHARS);
    pick('scheduled', what ? `${scheduleWhen(schedule.scheduled_for, repeat, now, lang)} · ${what}` : scheduleWhen(schedule.scheduled_for, repeat, now, lang));
  }
  if (handsDecisionBack(last)) {
    pick('decide', digestIsCurrent ? digest?.waiting : null);
    // Before the summary: the paragraph the reply ended asking (the text rule's own evidence).
    pick('decide', !last?.summarized_at ? closingParagraph(last?.answer_tail) : null);
    pick('decide', !last?.summarized_at ? last?.preview : null);
  }
  pick('status', digest?.status_line);
  pick('preview', last?.preview);

  const lineKind = kind as SessionFlowLineKind | null;
  const lineText = lineKind ? clip(text, LINE_MAX_CHARS) : null;
  const line = lineKind
    ? (lineKind === 'running' && !lineText ? tr(lang, 'flow.runningBare') : `${prefixFor(lineKind, lang)}${lineText}`)
    : null;
  return {
    status,
    waiting,
    line,
    lineKind,
    lineText: lineText || null,
    scheduledAt: schedule?.scheduled_for ?? null,
    repeat,
    at: last?.ended_at ?? null,
  };
}

let boardSnapshotSource: (sessionId: string) => BoardSnapshot = () => null;

/** Set once by the server entrypoint: where a session's live board state comes from. */
export function setSessionFlowBoard(source: (sessionId: string) => BoardSnapshot): void {
  boardSnapshotSource = source;
}

/**
 * The flow field of many sessions at once: three queries for the whole list
 * (newest turns, digests, pending schedules) plus the board in memory.
 * Never throws — a list must load even if the flow tables cannot be read.
 */
export function readSessionFlows(sessionIds: string[], now = Date.now(), lang = resolveOwnerLanguage()): Map<string, SessionFlow> {
  const flows = new Map<string, SessionFlow>();
  const ids = [...new Set(sessionIds.filter(Boolean).map(String))];
  if (ids.length === 0) return flows;
  try {
    const lasts = new Map(workLogDb.listLastTurns(ids).map((row) => [row.session_id, row]));
    const digests = new Map(workLogDb.listDigestLines(ids).map((row) => [row.session_id, row]));
    const schedules = new Map<string, ScheduledMessageRow[]>();
    for (const row of scheduledMessagesDb.listPendingForSessions(ids)) {
      const list = schedules.get(row.session_id) ?? [];
      list.push(row);
      schedules.set(row.session_id, list);
    }
    for (const id of ids) {
      flows.set(id, buildSessionFlow({
        last: lasts.get(id) ?? null,
        digest: digests.get(id) ?? null,
        board: boardSnapshotSource(id),
        schedule: nextUserSchedule(schedules.get(id) ?? []),
        now,
        lang,
      }));
    }
  } catch (error) {
    console.warn('[flow] list lines unavailable', error instanceof Error ? error.message : error);
  }
  return flows;
}

/** Adds `flow` to each row that has an id under `idKey` (rows the flow knows nothing about get a bare idle). */
export function withSessionFlows<T extends Record<string, unknown>>(rows: T[], idKey: keyof T & string, now = Date.now()): Array<T & { flow?: SessionFlow }> {
  const flows = readSessionFlows(rows.map((row) => String(row[idKey] ?? '')), now);
  if (flows.size === 0) return rows;
  return rows.map((row) => {
    const flow = flows.get(String(row[idKey] ?? ''));
    return flow ? { ...row, flow } : row;
  });
}
