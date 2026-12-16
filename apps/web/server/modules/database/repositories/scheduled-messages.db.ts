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
  repeat_weekdays: string | null;
  repeat_cron: string | null;
  session_mode: 'reuse' | 'fresh';
  worktree_enabled: number;
  paused_at: string | null;
  max_runs: number | null;
  run_count: number;
  created_at: string;
  updated_at: string;
};

export type ScheduledMessageRunRow = {
  id: string;
  schedule_id: string;
  session_id: string;
  status: 'running' | 'succeeded' | 'failed' | 'missed';
  provider: string | null;
  model: string | null;
  worktree_branch: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
  summary?: string | null;
};

const COLUMNS =
  'id, user_id, session_id, content, options, scheduled_for, status, failure_reason, repeat_every_minutes, repeat_kind, repeat_time, created_by, missed_at, created_at, updated_at, repeat_weekday, repeat_weekdays, repeat_cron, session_mode, worktree_enabled, paused_at, max_runs, run_count';

function parseWeekdaysJson(raw: string | null | undefined): number[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function serializeWeekdays(rule: RepeatRule | null | undefined): string | null {
  if (rule?.kind !== 'weekly' || !rule.weekdays || rule.weekdays.length <= 1) return null;
  return JSON.stringify(rule.weekdays);
}

/** The clock repeat stored on a row, if any. */
export function rowRepeatRule(
  row: Pick<ScheduledMessageRow, 'repeat_kind' | 'repeat_time'>
    & Partial<Pick<ScheduledMessageRow, 'repeat_weekday' | 'repeat_weekdays' | 'repeat_cron'>>,
): RepeatRule | null {
  return readRepeatRule({
    kind: row.repeat_kind,
    time: row.repeat_time,
    weekday: row.repeat_weekday,
    weekdays: parseWeekdaysJson(row.repeat_weekdays),
    cron: row.repeat_cron,
  });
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
    sessionMode?: 'same' | 'reuse' | 'fresh';
    worktreeEnabled?: boolean;
  }): ScheduledMessageRow {
    const db = getConnection();
    const id = randomUUID();
    const repeatTime = input.repeat && input.repeat.kind !== 'cron' ? input.repeat.time : null;
    const repeatCron = input.repeat?.kind === 'cron' ? input.repeat.cron : null;

    db.prepare(
      `INSERT INTO scheduled_messages (id, user_id, session_id, content, options, scheduled_for, status, repeat_every_minutes, repeat_kind, repeat_time, created_by, repeat_weekday, repeat_weekdays, repeat_cron, session_mode, worktree_enabled, max_runs)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.userId,
      input.sessionId,
      input.content,
      JSON.stringify(input.options ?? {}),
      input.scheduledFor.toISOString(),
      input.repeatEveryMinutes ?? null,
      input.repeat?.kind ?? null,
      repeatTime,
      input.createdBy ?? null,
      input.repeat?.kind === 'weekly' ? input.repeat.weekday : null,
      serializeWeekdays(input.repeat),
      repeatCron,
      input.sessionMode === 'fresh' ? 'fresh' : 'same',
      input.worktreeEnabled ? 1 : 0,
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

  /** naru (T5): updates the active session a fresh-mode schedule points to. */
  setSessionId(id: string, sessionId: string): void {
    getConnection()
      .prepare(`UPDATE scheduled_messages SET session_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(sessionId, id);
  },

  /** naru (T5): records a schedule execution run for the history drawer. */
  recordRunStart(input: {
    scheduleId: string;
    sessionId: string;
    provider?: string | null;
    model?: string | null;
    worktreeBranch?: string | null;
  }): string {
    const id = randomUUID();
    getConnection()
      .prepare(
        `INSERT INTO scheduled_message_runs (id, schedule_id, session_id, status, provider, model, worktree_branch)
         VALUES (?, ?, ?, 'running', ?, ?, ?)`
      )
      .run(id, input.scheduleId, input.sessionId, input.provider ?? null, input.model ?? null, input.worktreeBranch ?? null);
    return id;
  },

  finishRun(
    runId: string,
    input: { status: 'succeeded' | 'failed' | 'missed'; error?: string | null; worktreeBranch?: string | null; sessionId?: string },
  ): void {
    getConnection()
      .prepare(
        `UPDATE scheduled_message_runs
         SET status = ?, error = ?, worktree_branch = COALESCE(?, worktree_branch),
             session_id = COALESCE(?, session_id), finished_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(input.status, input.error ? input.error.slice(0, 500) : null, input.worktreeBranch ?? null, input.sessionId ?? null, runId);
  },

  listRuns(scheduleId: string, limit = 15): ScheduledMessageRunRow[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT id, schedule_id, session_id, status, provider, model, worktree_branch, error, started_at, finished_at
         FROM scheduled_message_runs
         WHERE schedule_id = ?
         ORDER BY started_at DESC
         LIMIT ?`
      )
      .all(scheduleId, limit) as ScheduledMessageRunRow[];
    // Reuse flow work_log one-line summary at zero token cost when available.
    const summaryStmt = (() => {
      try {
        return db.prepare(`SELECT title FROM work_log WHERE session_id = ? AND title IS NOT NULL AND title != '' ORDER BY ended_at DESC LIMIT 1`);
      } catch {
        return null;
      }
    })();
    if (!summaryStmt) return rows;
    return rows.map((row) => {
      try {
        const hit = summaryStmt.get(row.session_id) as { title?: string } | undefined;
        return { ...row, summary: hit?.title ?? null };
      } catch {
        return row;
      }
    });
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

  /**
   * naru (2026-12-16): a resume naru made itself that the session no longer
   * needs — it is running again — is dropped quietly: cancelled, so no "Not
   * sent" banner, with the reason kept for anyone reading the row.
   */
  markSuperseded(id: string, reason: string): void {
    getConnection()
      .prepare(
        `UPDATE scheduled_messages SET status = 'cancelled', failure_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
      )
      .run(reason.slice(0, 500), id);
  },

  /**
   * naru (2026-12-16): cancels this session's pending resumes naru made with
   * `marker` (options `naruAuto`), e.g. the turn-recovery "이어서" once a new
   * turn has already continued the session. Returns how many were cancelled.
   */
  cancelPendingAuto(sessionId: string, marker: string): number {
    return getConnection()
      .prepare(
        `UPDATE scheduled_messages SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
         WHERE session_id = ? AND status = 'pending'
           AND (CASE WHEN json_valid(options) THEN json_extract(options, '$.naruAuto') END) = ?`
      )
      .run(sessionId, marker).changes;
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

  /** naru (schedule screen): rewrites a pending row's request and timing; false when it is no longer pending. */
  updatePending(userId: number, id: string, input: {
    content: string;
    options: unknown;
    scheduledFor: Date;
    repeatEveryMinutes: number | null;
    repeat: RepeatRule | null;
    maxRuns: number | null;
    sessionMode?: 'same' | 'reuse' | 'fresh';
    worktreeEnabled?: boolean;
  }): boolean {
    const repeatTime = input.repeat && input.repeat.kind !== 'cron' ? input.repeat.time : null;
    const repeatCron = input.repeat?.kind === 'cron' ? input.repeat.cron : null;
    const result = getConnection()
      .prepare(
        `UPDATE scheduled_messages
         SET content = ?, options = ?, scheduled_for = ?, repeat_every_minutes = ?, repeat_kind = ?, repeat_time = ?,
             repeat_weekday = ?, repeat_weekdays = ?, repeat_cron = ?,
             session_mode = COALESCE(?, session_mode), worktree_enabled = COALESCE(?, worktree_enabled),
             max_runs = ?, run_count = 0, missed_at = NULL, failure_reason = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND user_id = ? AND status = 'pending'`
      )
      .run(
        input.content,
        JSON.stringify(input.options ?? {}),
        input.scheduledFor.toISOString(),
        input.repeatEveryMinutes,
        input.repeat?.kind ?? null,
        repeatTime,
        input.repeat?.kind === 'weekly' ? input.repeat.weekday : null,
        serializeWeekdays(input.repeat),
        repeatCron,
        input.sessionMode ?? null,
        input.worktreeEnabled === undefined ? null : (input.worktreeEnabled ? 1 : 0),
        input.maxRuns,
        id,
        userId,
      );
    return result.changes > 0;
  },

  /** naru (schedule screen): stops a pending repeat from being claimed, or sets it going again from `resumeAt`. */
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
