import { isRepeatingRow, nextRepeatSlot, projectsDb, rowRepeatRule, scheduledMessagesDb, sessionsDb } from '@/modules/database/index.js';
import type { ScheduledMessageCreator, ScheduledMessageRow } from '@/modules/database/index.js';
import { isServerCreatedSchedule, RECOVERY_MARKER } from '@/modules/rate-limit-resume/index.js';
import {
  MAX_REPEAT_MINUTES,
  MAX_SCHEDULE_AHEAD_MS,
  MIN_REPEAT_MINUTES,
  nextOccurrence,
  readRepeatRule,
  type RepeatRule,
} from '@/modules/scheduled-messages/schedule-time.js';
import { AppError } from '@/shared/utils.js';

const MAX_CONTENT_LENGTH = 100_000;
const MAX_RUNS_LIMIT = 10_000;

export type ScheduledMessage = {
  id: string;
  sessionId: string;
  content: string;
  options: Record<string, unknown>;
  scheduledFor: string;
  status: ScheduledMessageRow['status'];
  failureReason: string | null;
  /** Minutes between sends; null for a one-shot message. */
  repeatEveryMinutes: number | null;
  /** naru (M11): a clock repeat in the computer's local time ('daily' | 'weekdays' at 'HH:MM'). */
  repeat: RepeatRule | null;
  /** naru (M11): who set it. `server` = naru's own resume (plan limit, turn recovery). */
  createdBy: ScheduledMessageCreator | 'server';
  /** naru (M11): true for naru's own resumes — screens leave these out of the "예약" list. */
  serverCreated: boolean;
  /** naru (M11): the slot that was not sent because the computer was off (repeats keep going). */
  missedAt: string | null;
  /** naru (schedule screen): set while a repeat is paused. */
  pausedAt: string | null;
  /** naru (schedule screen): how many times a repeat may go; null = no limit. */
  maxRuns: number | null;
  runCount: number;
  /** naru (T5): 'same' reuses the session; 'fresh' starts a new session each run and archives the prior one. */
  sessionMode: 'same' | 'fresh';
  /** naru (T5): when true, each run runs in an isolated git worktree. */
  worktreeEnabled: boolean;
  createdAt: string;
};

function readOptions(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    // A corrupt options blob must not stop the message from being sent.
    return {};
  }
}

/**
 * naru (M11 W6): what the "예약" list needs to name and open a row's session
 * — its title and project — so a screen does not have to have that session's
 * page of the sidebar loaded to say which conversation it goes to.
 */
export type ScheduledMessageWithSession = ScheduledMessage & {
  sessionTitle: string | null;
  provider: string | null;
  projectPath: string | null;
  projectId: string | null;
  projectName: string | null;
};

function withSession(message: ScheduledMessage): ScheduledMessageWithSession {
  const session = sessionsDb.getSessionById(message.sessionId);
  const projectPath = session?.project_path ?? null;
  const project = projectPath ? projectsDb.getProjectPath(projectPath) : null;
  return {
    ...message,
    sessionTitle: session?.custom_name ?? null,
    provider: session?.provider ?? null,
    projectPath,
    projectId: project?.project_id ?? null,
    projectName: project?.custom_project_name || (projectPath ? projectPath.split(/[\\/]/).filter(Boolean).pop() ?? null : null),
  };
}

export function toScheduledMessage(row: ScheduledMessageRow): ScheduledMessage {
  const options = readOptions(row.options);
  const serverCreated = isServerCreatedSchedule(options);
  return {
    id: row.id,
    sessionId: row.session_id,
    content: row.content,
    options,
    scheduledFor: row.scheduled_for,
    status: row.status,
    failureReason: row.failure_reason,
    repeatEveryMinutes: row.repeat_every_minutes ?? null,
    repeat: rowRepeatRule(row),
    createdBy: serverCreated ? 'server' : row.created_by === 'claude' ? 'claude' : 'user',
    serverCreated,
    missedAt: row.missed_at ?? null,
    pausedAt: row.paused_at ?? null,
    maxRuns: row.max_runs ?? null,
    runCount: row.run_count ?? 0,
    sessionMode: row.session_mode === 'fresh' ? 'fresh' : 'same',
    worktreeEnabled: row.worktree_enabled === 1,
    createdAt: row.created_at,
  };
}

const notPending = () => new AppError('That message has already been sent or cancelled.', {
  code: 'SCHEDULED_MESSAGE_NOT_PENDING',
  statusCode: 409,
});

type TimingInput = {
  content: string;
  scheduledFor?: string | null;
  repeatEveryMinutes?: unknown;
  repeat?: unknown;
  maxRuns?: unknown;
};

/** The checks a new schedule and an edit share. */
function readTiming(input: TimingInput) {
  const content = input.content.trim();
  if (!content) {
    throw new AppError('A scheduled message needs some text.', {
      code: 'CONTENT_REQUIRED',
      statusCode: 400,
    });
  }
  if (content.length > MAX_CONTENT_LENGTH) {
    throw new AppError('That message is too long to schedule.', {
      code: 'CONTENT_TOO_LONG',
      statusCode: 400,
    });
  }

  let repeat: RepeatRule | null = null;
  if (input.repeat !== undefined && input.repeat !== null) {
    repeat = readRepeatRule(input.repeat);
    if (!repeat) {
      throw new AppError('repeat must be { kind: "daily" | "weekdays", time: "HH:MM" }.', {
        code: 'INVALID_REPEAT_RULE',
        statusCode: 400,
      });
    }
  }

  const scheduledFor = input.scheduledFor
    ? new Date(input.scheduledFor)
    : repeat ? nextOccurrence(repeat, new Date()) : new Date(Number.NaN);
  if (Number.isNaN(scheduledFor.getTime())) {
    throw new AppError('scheduledFor must be an ISO timestamp.', {
      code: 'INVALID_SCHEDULE_TIME',
      statusCode: 400,
    });
  }
  if (scheduledFor.getTime() - Date.now() > MAX_SCHEDULE_AHEAD_MS) {
    throw new AppError('That is too far in the future to schedule.', {
      code: 'SCHEDULE_TOO_FAR_AHEAD',
      statusCode: 400,
    });
  }

  let repeatEveryMinutes: number | null = null;
  if (input.repeatEveryMinutes !== undefined && input.repeatEveryMinutes !== null) {
    const minutes = Number(input.repeatEveryMinutes);
    if (!Number.isInteger(minutes) || minutes < MIN_REPEAT_MINUTES || minutes > MAX_REPEAT_MINUTES) {
      throw new AppError(
        `repeatEveryMinutes must be a whole number from ${MIN_REPEAT_MINUTES} to ${MAX_REPEAT_MINUTES}.`,
        { code: 'INVALID_REPEAT_INTERVAL', statusCode: 400 },
      );
    }
    repeatEveryMinutes = minutes;
  }
  if (repeat && repeatEveryMinutes) {
    throw new AppError('Use either a daily/weekday repeat or an interval, not both.', {
      code: 'INVALID_REPEAT_RULE',
      statusCode: 400,
    });
  }

  let maxRuns: number | null = null;
  if (input.maxRuns !== undefined && input.maxRuns !== null && input.maxRuns !== '') {
    const runs = Number(input.maxRuns);
    if (!Number.isInteger(runs) || runs < 1 || runs > MAX_RUNS_LIMIT) {
      throw new AppError(`maxRuns must be a whole number from 1 to ${MAX_RUNS_LIMIT}.`, {
        code: 'INVALID_MAX_RUNS',
        statusCode: 400,
      });
    }
    maxRuns = runs;
  }

  return { content, scheduledFor, repeat, repeatEveryMinutes, maxRuns };
}

/** naru (M11, everyday-flow §5.2): told after a schedule is set or cancelled (the session's list line changes). */
let onSessionSchedulesChanged: ((sessionId: string) => void) | null = null;
export function setScheduledMessagesListener(listener: ((sessionId: string) => void) | null): void {
  onSessionSchedulesChanged = listener;
}
const announce = (sessionId: string | null | undefined) => {
  if (!sessionId || !onSessionSchedulesChanged) return;
  try {
    onSessionSchedulesChanged(sessionId);
  } catch {
    // a screen refresh must never fail the schedule itself
  }
};

export const scheduledMessagesService = {
  /**
   * Records a message to send to a session later.
   *
   * The time is taken as an absolute instant, so the schedule does not move if
   * the user changes time zone — or schedules from a phone and is on a laptop
   * when it fires.
   */
  schedule(input: {
    userId: number;
    sessionId: string;
    content: string;
    options?: unknown;
    /** Optional when `repeat` is given: the rule's next time is used. */
    scheduledFor?: string | null;
    repeatEveryMinutes?: unknown;
    /** naru (M11/T5): `{ kind: 'daily' | 'weekdays' | 'weekly', time: 'HH:MM', weekdays? } | { kind: 'cron', expression }`. */
    repeat?: unknown;
    createdBy?: ScheduledMessageCreator;
    maxRuns?: unknown;
    sessionMode?: 'same' | 'reuse' | 'fresh';
    worktreeEnabled?: boolean;
  }): ScheduledMessage {
    const { content, scheduledFor, repeat, repeatEveryMinutes, maxRuns } = readTiming(input);

    if (!sessionsDb.getSessionById(input.sessionId)) {
      throw new AppError(`Session "${input.sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const created = toScheduledMessage(scheduledMessagesDb.create({
      userId: input.userId,
      sessionId: input.sessionId,
      content,
      options: input.options ?? {},
      scheduledFor,
      repeatEveryMinutes,
      repeat,
      createdBy: input.createdBy ?? 'user',
      maxRuns,
      sessionMode: input.sessionMode === 'fresh' ? 'fresh' : 'same',
      worktreeEnabled: Boolean(input.worktreeEnabled),
    }));
    announce(created.sessionId);
    return created;
  },

  /** Throws what `schedule` would, without saving anything. */
  validate(input: TimingInput): void {
    readTiming(input);
  },

  listForSession(userId: number, sessionId: string): Array<ScheduledMessage & { provider: string | null }> {
    // codex-parity G14: the conversation's AI, which the row's "set by" mark names.
    const provider = sessionsDb.getSessionById(sessionId)?.provider ?? null;
    return scheduledMessagesDb.listForSession(userId, sessionId).map(toScheduledMessage).map((message) => ({ ...message, provider }));
  },

  listPending(userId: number): ScheduledMessage[] {
    return scheduledMessagesDb.listPendingForUser(userId).map(toScheduledMessage);
  },

  /** naru (M11): pending + missed (last week), for the "예약" list on every screen. */
  listOpen(userId: number): ScheduledMessageWithSession[] {
    return scheduledMessagesDb.listOpenForUser(userId).map(toScheduledMessage).map(withSession);
  },

  /** naru (schedule screen): changes what a pending schedule sends and when; a run count starts over. */
  update(userId: number, id: string, input: TimingInput & { options?: unknown; sessionMode?: 'same' | 'reuse' | 'fresh'; worktreeEnabled?: boolean }): ScheduledMessage {
    const timing = readTiming(input);
    const current = scheduledMessagesDb.getById(id);
    const updated = current && scheduledMessagesDb.updatePending(userId, id, {
      content: timing.content,
      options: input.options ?? readOptions(current.options),
      scheduledFor: timing.scheduledFor,
      repeatEveryMinutes: timing.repeatEveryMinutes,
      repeat: timing.repeat,
      maxRuns: timing.maxRuns,
      sessionMode: input.sessionMode ?? (current.session_mode === 'fresh' ? 'fresh' : 'same'),
      worktreeEnabled: input.worktreeEnabled ?? (current.worktree_enabled === 1),
    });
    if (!updated) throw notPending();
    announce(current.session_id);
    return toScheduledMessage(scheduledMessagesDb.getById(id) as ScheduledMessageRow);
  },

  /** naru (T5): recent run history of a schedule (summary reuses work_log at 0 tokens). */
  listRuns(userId: number, scheduleId: string, limit = 20) {
    const current = scheduledMessagesDb.getById(scheduleId);
    if (!current || current.user_id !== userId) {
      throw new AppError('Scheduled message not found.', {
        code: 'SCHEDULED_MESSAGE_NOT_FOUND',
        statusCode: 404,
      });
    }
    return scheduledMessagesDb.listRuns(scheduleId, limit);
  },

  /** naru (schedule screen): a repeat stops going out until it is started again, from its next slot then. */
  setPaused(userId: number, id: string, paused: boolean, now: Date = new Date()): ScheduledMessage {
    const current = scheduledMessagesDb.getById(id);
    if (!current || current.status !== 'pending' || !isRepeatingRow(current)) throw notPending();
    const rule = rowRepeatRule(current);
    const resumeAt = paused || new Date(current.scheduled_for) > now
      ? null
      : rule ? nextOccurrence(rule, now) : nextRepeatSlot(new Date(current.scheduled_for), current.repeat_every_minutes as number, now);
    if (!scheduledMessagesDb.setPaused(userId, id, paused ? now : null, resumeAt)) throw notPending();
    announce(current.session_id);
    return toScheduledMessage(scheduledMessagesDb.getById(id) as ScheduledMessageRow);
  },

  /** naru (M12): drops the next `/loop` run naru holds for this session, if any. */
  /**
   * naru (2026-12-16): a new turn continued the session (a queued or steered
   * message after a restart, say), so the turn-recovery "이어서" waiting for it
   * is no longer needed. Cancelled before it can find the session busy, or
   * worse, run once more after that turn ends.
   */
  cancelRecoveryResumes(sessionId: string): number {
    const cancelled = scheduledMessagesDb.cancelPendingAuto(sessionId, RECOVERY_MARKER);
    if (cancelled > 0) announce(sessionId);
    return cancelled;
  },

  cancelLoopRuns(userId: number, sessionId: string): number {
    const cancelled = scheduledMessagesDb.cancelLoopRuns(userId, sessionId);
    if (cancelled > 0) announce(sessionId);
    return cancelled;
  },

  /** Cancels a pending message, or dismisses a failed or missed one. */
  cancel(userId: number, id: string): void {
    const sessionId = scheduledMessagesDb.getById(id)?.session_id ?? null;
    if (!scheduledMessagesDb.cancel(userId, id)) {
      throw notPending();
    }
    announce(sessionId);
  },
};
