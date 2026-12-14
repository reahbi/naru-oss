import { randomUUID } from 'node:crypto';

import { getConnection } from '@/modules/database/connection.js';
import {
  latestDueSlot,
  nextOccurrence,
  readRepeatRule,
  type RepeatRule,
} from '@/modules/scheduled-messages/schedule-time.js';

/** naru (M11): `missed` — not sent because it was more than a few minutes late (computer off). */
export type ScheduledMessageStatus = 'pending' | 'sent' | 'failed' | 'cancelled' | 'missed';
export type ScheduledMessageCreator = 'user' | 'claude';

export type ScheduledMessageRow = {
  id: string;
  user_id: number;
  session_id: string;
  content: string;
  options: string;
  scheduled_for: string;
  status: ScheduledMessageStatus;
  failure_reason: string | null;
  repeat_every_minutes: number | null;
  repeat_kind: string | null;
  repeat_time: string | null;
  created_by: string | null;
  missed_at: string | null;
  repeat_weekday: number | null;
  paused_at: string | null;
  max_runs: number | null;
  run_count: number;
  created_at: string;
  updated_at: string;
};

const COLUMNS =
  'id, user_id, session_id, content, options, scheduled_for, status, failure_reason, repeat_every_minutes, repeat_kind, repeat_time, created_by, missed_at, created_at, updated_at, repeat_weekday, paused_at, max_runs, run_count';

/** The clock repeat stored on a row, if any. */
export function rowRepeatRule(row: Pick<ScheduledMessageRow, 'repeat_kind' | 'repeat_time'> & Partial<Pick<ScheduledMessageRow, 'repeat_weekday'>>): RepeatRule | null {
  return readRepeatRule({ kind: row.repeat_kind, time: row.repeat_time, weekday: row.repeat_weekday });
}

export function isRepeatingRow(row: Pick<ScheduledMessageRow, 'repeat_every_minutes' | 'repeat_kind' | 'repeat_time'>): boolean {
  return Boolean(row.repeat_every_minutes) || rowRepeatRule(row) !== null;
}

/** How long a missed one-shot stays in the open list before it drops out on its own. */
const MISSED_LISTED_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/** naru (M11): the late-claim rule. Without it `claimDue` sends everything due, however late. */
export type ClaimRules = {
  /** Later than this past its latest slot, a row is not sent but marked missed. */
  missAfterMs: number;
  /** Rows the rule does not apply to (naru's own resumes are always sent, late or not). */
  exempt: (row: ScheduledMessageRow) => boolean;
};

/**
 * The first slot of a repeating message that is still in the future.
 *
 * Slots missed while the server was down are skipped rather than sent in a
 * burst: a monitor that fires every 15 minutes wants one run now, not eight.
 */
export function nextRepeatSlot(scheduledFor: Date, everyMinutes: number, now: Date): Date {
  const stepMs = everyMinutes * 60_000;
  const behind = now.getTime() - scheduledFor.getTime();
  const steps = Math.floor(behind / stepMs) + 1;
  return new Date(scheduledFor.getTime() + Math.max(steps, 1) * stepMs);
}

export const scheduledMessagesDb = {
  create(input: {
    userId: number;
    sessionId: string;
    content: string;
    options: unknown;
    scheduledFor: Date;
    repeatEveryMinutes?: number | null;
    repeat?: RepeatRule | null;
    createdBy?: ScheduledMessageCreator | null;
    maxRuns?: number | null;
  }): ScheduledMessageRow {
    const db = getConnection();
    const id = randomUUID();

    db.prepare(
      `INSERT INTO scheduled_messages (id, user_id, session_id, content, options, scheduled_for, status, repeat_every_minutes, repeat_kind, repeat_time, created_by, repeat_weekday, max_runs)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.userId,
      input.sessionId,
      input.content,
      JSON.stringify(input.options ?? {}),
      input.scheduledFor.toISOString(),
      input.repeatEveryMinutes ?? null,
      input.repeat?.kind ?? null,
      input.repeat?.time ?? null,
      input.createdBy ?? null,
      input.repeat?.kind === 'weekly' ? input.repeat.weekday : null,
      input.maxRuns ?? null,
    );

    return db.prepare(`SELECT ${COLUMNS} FROM scheduled_messages WHERE id = ?`).get(id) as ScheduledMessageRow;
  },

  /** Everything still to come or recently resolved, newest schedule first. */
  listForSession(userId: number, sessionId: string): ScheduledMessageRow[] {
    return getConnection()
      .prepare(
        `SELECT ${COLUMNS} FROM scheduled_messages
         WHERE user_id = ? AND session_id = ?
         ORDER BY scheduled_for ASC`
      )
      .all(userId, sessionId) as ScheduledMessageRow[];
  },

  /**
   * naru (M11, everyday-flow §5.2): every pending row of these sessions, soonest
   * first (any user — the list line shows the session's next plan).
   */
  listPendingForSessions(sessionIds: string[]): ScheduledMessageRow[] {
    if (sessionIds.length === 0) return [];
    return getConnection()
      .prepare(
        `SELECT ${COLUMNS} FROM scheduled_messages
         WHERE status = 'pending' AND paused_at IS NULL AND session_id IN (SELECT value FROM json_each(?))
         ORDER BY scheduled_for ASC`
      )
      .all(JSON.stringify(sessionIds)) as ScheduledMessageRow[];
  },

  /** naru (2026-12-10): rewrites a row's options whatever its status (the 2nd model's conversation is kept there). */
  setOptions(id: string, options: unknown): void {
    getConnection()
      .prepare(`UPDATE scheduled_messages SET options = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(JSON.stringify(options ?? {}), id);
  },

  getById(id: string): ScheduledMessageRow | null {
    return (getConnection().prepare(`SELECT ${COLUMNS} FROM scheduled_messages WHERE id = ?`).get(id) as ScheduledMessageRow | undefined) ?? null;
  },

  listPendingForUser(userId: number): ScheduledMessageRow[] {
    return getConnection()
      .prepare(
        `SELECT ${COLUMNS} FROM scheduled_messages
         WHERE user_id = ? AND status = 'pending'
         ORDER BY scheduled_for ASC`
      )
      .all(userId) as ScheduledMessageRow[];
  },

  /**
   * naru (M11): what the "예약" list shows — everything still to come, plus
   * one-shots missed in the last week (a missed repeat stays pending and
   * carries `missed_at`). Dismissing a missed one is a cancel.
   */
  listOpenForUser(userId: number, now: Date = new Date()): ScheduledMessageRow[] {
    return getConnection()
      .prepare(
        `SELECT ${COLUMNS} FROM scheduled_messages
         WHERE user_id = ? AND (status = 'pending' OR (status = 'missed' AND scheduled_for >= ?))
         ORDER BY scheduled_for ASC`
      )
      .all(userId, new Date(now.getTime() - MISSED_LISTED_FOR_MS).toISOString()) as ScheduledMessageRow[];
  },

  /**
   * Claims every message whose time has passed, marking them in the same
   * statement that selects them.
   *
   * Claiming is what makes a missed schedule work: the server can be down at
   * the moment a message was due, and the next poll after it starts picks the
   * message up instead of skipping it. Doing it in one transaction is what
   * stops two overlapping polls from sending the same message twice.
   *
   * A repeating message stays pending and moves to its next slot instead.
   *
   * naru (M11): with `rules`, a row later than `missAfterMs` past its latest
   * slot is not returned for sending: a one-shot becomes `missed`, a repeat
   * records `missed_at` and moves on to its next slot. `exempt` rows (naru's
   * own resumes) are sent however late, as before.
   */
  claimDue(now: Date, rules?: ClaimRules): ScheduledMessageRow[] {
    const db = getConnection();
    const nowIso = now.toISOString();

    return db.transaction(() => {
      const due = db
        .prepare(
          `SELECT ${COLUMNS} FROM scheduled_messages
           WHERE status = 'pending' AND paused_at IS NULL AND scheduled_for <= ?
           ORDER BY scheduled_for ASC`
        )
        .all(nowIso) as ScheduledMessageRow[];

      const toSend: ScheduledMessageRow[] = [];
      for (const row of due) {
        const scheduledFor = new Date(row.scheduled_for);
        const rule = rowRepeatRule(row);
        const everyMinutes = row.repeat_every_minutes || null;
        const latest = latestDueSlot(scheduledFor, now, { everyMinutes, rule });
        const late = Boolean(rules)
          && now.getTime() - latest.getTime() > (rules as ClaimRules).missAfterMs
          && !(rules as ClaimRules).exempt(row);

        if (everyMinutes || rule) {
          const next = everyMinutes ? nextRepeatSlot(scheduledFor, everyMinutes, now) : nextOccurrence(rule as RepeatRule, now);
          if (late) {
            db.prepare(
              `UPDATE scheduled_messages SET scheduled_for = ?, missed_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
            ).run(next.toISOString(), latest.toISOString(), row.id);
            continue;
          }
          // A run limit ends the repeat on its last run; the row still goes out this once.
          const runs = row.run_count + 1;
          const finished = row.max_runs !== null && runs >= row.max_runs;
          db.prepare(
            `UPDATE scheduled_messages SET scheduled_for = ?, run_count = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
          ).run(next.toISOString(), runs, finished ? 'sent' : 'pending', row.id);
          toSend.push(row);
          continue;
        }
        if (late) {
          db.prepare(
            `UPDATE scheduled_messages SET status = 'missed', missed_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
          ).run(row.scheduled_for, row.id);
          continue;
        }
        db.prepare(
          `UPDATE scheduled_messages SET status = 'sent', updated_at = CURRENT_TIMESTAMP WHERE id = ?`
        ).run(row.id);
        toSend.push(row);
      }

      return toSend;
    })();
  },

  /** A repeating message keeps its schedule; only the reason is recorded. */
  markFailed(id: string, reason: string): void {
    getConnection()
      .prepare(
        `UPDATE scheduled_messages
         SET status = CASE WHEN repeat_every_minutes IS NULL AND repeat_kind IS NULL THEN 'failed' ELSE status END,
             failure_reason = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(reason.slice(0, 500), id);
  },

  /** A repeat that went out again: its last failure or missed slot no longer applies. */
  clearFailure(id: string): void {
    getConnection()
      .prepare(
        `UPDATE scheduled_messages SET failure_reason = NULL, missed_at = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND (failure_reason IS NOT NULL OR missed_at IS NOT NULL)`
      )
      .run(id);
  },

  /** naru (M12): cancels this session's pending `/loop` runs (options carry `naruLoop: true`). */
  cancelLoopRuns(userId: number, sessionId: string): number {
    const rows = getConnection()
      .prepare(`SELECT id, options FROM scheduled_messages WHERE user_id = ? AND session_id = ? AND status = 'pending'`)
      .all(userId, sessionId) as Array<{ id: string; options: string }>;
    const loopIds = rows.filter((row) => {
      try {
        return (JSON.parse(row.options) as Record<string, unknown>)?.naruLoop === true;
      } catch {
        return false;
      }
    }).map((row) => row.id);
    const cancel = getConnection().prepare(
      `UPDATE scheduled_messages SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'`
    );
    return loopIds.reduce((count, id) => count + cancel.run(id).changes, 0);
  },

  /**
   * naru (M12): puts a claimed one-shot back for a later try (a `/loop` run
   * that found its session busy waits rather than cutting into the turn).
   */
  deferClaimed(id: string, until: Date): void {
    getConnection()
      .prepare(
        `UPDATE scheduled_messages SET status = 'pending', scheduled_for = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'sent'`
      )
      .run(until.toISOString(), id);
  },

  /** naru (일정 화면): rewrites a pending row's request and timing; false when it is no longer pending. */
  updatePending(userId: number, id: string, input: {
    content: string;
    options: unknown;
    scheduledFor: Date;
    repeatEveryMinutes: number | null;
    repeat: RepeatRule | null;
    maxRuns: number | null;
  }): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE scheduled_messages
         SET content = ?, options = ?, scheduled_for = ?, repeat_every_minutes = ?, repeat_kind = ?, repeat_time = ?,
             repeat_weekday = ?, max_runs = ?, run_count = 0, missed_at = NULL, failure_reason = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND user_id = ? AND status = 'pending'`
      )
      .run(
        input.content,
        JSON.stringify(input.options ?? {}),
        input.scheduledFor.toISOString(),
        input.repeatEveryMinutes,
        input.repeat?.kind ?? null,
        input.repeat?.time ?? null,
        input.repeat?.kind === 'weekly' ? input.repeat.weekday : null,
        input.maxRuns,
        id,
        userId,
      );
    return result.changes > 0;
  },

  /** naru (일정 화면): stops a pending repeat from being claimed, or sets it going again from `resumeAt`. */
  setPaused(userId: number, id: string, pausedAt: Date | null, resumeAt: Date | null): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE scheduled_messages
         SET paused_at = ?, scheduled_for = COALESCE(?, scheduled_for), updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND user_id = ? AND status = 'pending'`
      )
      .run(pausedAt?.toISOString() ?? null, resumeAt?.toISOString() ?? null, id, userId);
    return result.changes > 0;
  },

  /**
   * Cancels a pending message, or dismisses a failed or missed one so its
   * banner goes away. Returns false when it had already fired successfully.
   */
  cancel(userId: number, id: string): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE scheduled_messages
         SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND user_id = ? AND status IN ('pending', 'failed', 'missed')`
      )
      .run(id, userId);

    return result.changes > 0;
  },
};
