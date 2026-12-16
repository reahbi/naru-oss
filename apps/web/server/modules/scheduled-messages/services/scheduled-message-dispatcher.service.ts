import os from 'node:os';

import { appConfigDb, isRepeatingRow, scheduledMessagesDb, sessionDraftsDb, sessionsDb } from '@/modules/database/index.js';
import type { ClaimRules, QueuedSessionMessageRecord, ScheduledMessageRow } from '@/modules/database/index.js';
import { isHandoffSchedule, isLoopSchedule, MISSED_AFTER_MS, readScheduleTitle } from '@/modules/scheduled-messages/schedule-time.js';
import { sessionsService } from '@/modules/providers/index.js';
import { AppError } from '@/shared/utils.js';
import { chatRunRegistry, onRunSettled, runDetachedChatTurn } from '@/modules/websocket/index.js';
import type { ProviderRuntimeGateway } from '@/modules/websocket/index.js';
import { isServerCreatedSchedule, isWeeklyResumeSchedule, readResumeAfterWeekly } from '@/modules/rate-limit-resume/index.js';
import { readQueuedChatMessage } from '@/shared/utils.js';
import { notifyResumeFailed } from '@/modules/naru-notify/index.js';
import { runScheduleFallback } from '@/modules/scheduled-messages/schedule-fallback.js';
import { defaultModelDependencies, readScheduleModels } from '@/modules/scheduled-messages/schedule-models.js';
import type { LLMProvider } from '@/shared/types.js';
import {
  finalizeIsolatedWorktree,
  prepareIsolatedWorktree,
  pruneOldIsolatedBranches,
  SCHEDULE_BRANCH_PREFIX,
} from '@/modules/cross-subagent/subagent-worktree.js';

import { tasksHoldQueuedTurn } from './queued-turn-wait.js';

/**
 * How often due messages are looked for.
 *
 * A minute is the granularity the composer offers, and a claim is indexed on
 * `(status, scheduled_for)`, so the poll is one cheap query. Anything finer
 * would buy precision nobody asked for.
 */
const POLL_INTERVAL_MS = 30_000;

let pollTimer: ReturnType<typeof setInterval> | null = null;
let dispatchInFlight = false;
// Upstream #1697: a queued turn goes the moment the run it waited on settles.
// The poll stays its safety net (queued while nothing ran, a restart, or a
// turn whose background work kept it waiting after the run settled).
let unsubscribeRunSettled: (() => void) | null = null;
// naru (claude-tools.md §2.4): runs a pass now — a hand-off "now" need not wait for the next poll.
let pollNow: (() => void) | null = null;
// naru (T5): remembers the active runtime so `POST /:id/run-now` can trigger a single manual test run.
let activeRuntime: ProviderRuntimeGateway | null = null;

/** Looks for due messages right away (no-op before the dispatcher starts). */
export function pokeScheduledMessageDispatcher(): void {
  pollNow?.();
}

function readOptions(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

async function sendClaimedQueuedMessage(
  candidate: QueuedSessionMessageRecord,
  runtime: ProviderRuntimeGateway,
): Promise<void> {
  const message = readQueuedChatMessage(candidate.queuedMessage);
  if (!message) {
    sessionDraftsDb.deleteEmptyDraft(candidate.userId, candidate.sessionId);
    return;
  }

  const result = await runDetachedChatTurn(
    {
      sessionId: candidate.sessionId,
      userId: candidate.userId,
      content: message.content,
      options: { ...message.options, attachments: message.attachments },
    },
    { runtime },
  );

  // The registry check and run reservation are separate operations. If a run
  // wins that tiny race, put the turn back so the next poll tries again.
  if (!result.started && result.error === 'A run was already in progress for this session.') {
    sessionDraftsDb.restoreQueuedMessage(candidate);
    return;
  }
  sessionDraftsDb.deleteEmptyDraft(candidate.userId, candidate.sessionId);
}

/**
 * Whether the session is running a turn or still holds background work.
 *
 * A turn that ends with background work still going (a backgrounded command,
 * agent or workflow) is marked completed, but its CLI process stays open so
 * that work can report back. Repeating, `/loop` and naru's own schedules use
 * this to stay out of that work's way; a queued turn uses
 * `isQueuedTurnBlocked` below.
 */
function isSessionBusy(sessionId: string, runtime: ProviderRuntimeGateway): boolean {
  return chatRunRegistry.isProcessing(sessionId) || runtime.hasBackgroundWork(sessionId);
}

type DispatchOptions = {
  /**
   * naru: the poll passes false — it starts the runs and returns, so a turn
   * that waits a long time (on a tool approval, say) cannot hold up other
   * sessions' scheduled and queued messages. Tests await the runs.
   */
  waitForRuns?: boolean;
  /** Only this session's queued turn (a run that settles can only have unblocked its own). */
  sessionId?: string;
};

/**
 * Whether a queued turn waits: while a turn runs, and while the work the turn
 * left behind includes an agent or a workflow (see queued-turn-wait.ts). A
 * runtime that cannot list its tasks falls back to waiting for any work.
 */
function isQueuedTurnBlocked(sessionId: string, runtime: ProviderRuntimeGateway): boolean {
  if (chatRunRegistry.isProcessing(sessionId)) {
    return true;
  }
  if (!runtime.hasBackgroundWork(sessionId)) {
    return false;
  }
  if (!runtime.listBackgroundTasks) {
    return true;
  }
  return tasksHoldQueuedTurn(runtime.listBackgroundTasks(sessionId));
}

/** Sends every persisted queued turn whose session is currently idle. */
export async function dispatchQueuedMessages(
  runtime: ProviderRuntimeGateway,
  { waitForRuns = true, sessionId }: DispatchOptions = {},
): Promise<number> {
  const candidates = sessionDraftsDb.listQueuedMessages(sessionId);
  const runs: Promise<void>[] = [];

  for (const candidate of candidates) {
    if (isQueuedTurnBlocked(candidate.sessionId, runtime)) {
      continue;
    }
    if (!sessionDraftsDb.claimQueuedMessage(candidate)) {
      continue;
    }
    runs.push(sendClaimedQueuedMessage(candidate, runtime).catch((error: unknown) => {
      console.error('[ScheduledMessages] Queued message failed', { sessionId: candidate.sessionId, error: error instanceof Error ? error.message : String(error) });
    }));
  }

  if (waitForRuns) {
    await Promise.all(runs);
  }
  return runs.length;
}

/**
 * naru (2026-11-04; requirement: an automatic schedule always runs with permissions bypassed). Nobody is at the screen
 * when a scheduled turn runs, so a turn that stops to ask for approval just sits there — the
 * restart script's wake-up message arrived in the default mode and asked for every tool. Every
 * scheduled turn (the user's, Claude's, naru's own resumes) runs in bypassPermissions, whatever
 * mode was saved with it. D18: bypass is the default anyway.
 */
export function scheduledRunOptions(raw: string): Record<string, unknown> {
  return { ...readOptions(raw), permissionMode: 'bypassPermissions' };
}

/**
 * naru (2026-12-10, specs/everyday-flow.md §5.4.1): whether this computer can run the conversation's AI now.
 * Asked only when Settings › Schedules has a 2nd model of another AI to hand the schedule to.
 */
let providerReady: (provider: LLMProvider) => Promise<boolean> = (provider) => defaultModelDependencies.ready(provider);

/** For tests: how readiness is judged (null: the real check). */
export function setScheduleProviderReadyForTest(check: ((provider: LLMProvider) => Promise<boolean>) | null): void {
  providerReady = check ?? ((provider) => defaultModelDependencies.ready(provider));
}

/** The 2nd model takes a due schedule whose conversation's AI is not ready here. True when it did. */
async function handOverIfNotReady(row: ScheduledMessageRow, options: Record<string, unknown>): Promise<boolean> {
  const fallback = readScheduleModels().fallback;
  const session = sessionsDb.getSessionById(row.session_id);
  if (!fallback || !session || fallback.provider === session.provider) return false;
  if (await providerReady(session.provider as LLMProvider).catch(() => true)) return false;
  const result = await runScheduleFallback({
    provider: session.provider as LLMProvider,
    sessionId: row.session_id,
    userId: row.user_id,
    runOptions: options,
    reason: 'not_ready',
  }).catch(() => ({ handled: false as const }));
  if (result.handled) {
    console.log('[ScheduledMessages] The conversation\'s AI is not ready here; handed to the 2nd model', {
      scheduleId: row.id,
      from: session.provider,
      to: `${result.to.provider}/${result.to.model}`,
      sessionId: result.sessionId,
    });
  }
  return result.handled;
}

function formatSlotTime(date: Date): string {
  return date.toISOString().slice(11, 16) + ' UTC';
}

async function sendClaimedMessage(
  row: ScheduledMessageRow,
  runtime: ProviderRuntimeGateway,
  now: Date,
  manual = false,
): Promise<{ started: boolean; sessionId: string; error?: string }> {
  const options = scheduledRunOptions(row.options);
  const repeating = isRepeatingRow(row);
  const isFresh = row.session_mode === 'fresh';
  // A repeating message is a monitor, not a deadline: aborting whatever the
  // session is doing every interval would kill its turn or background work.
  // It skips this slot and tries again at the next one.
  if (!isFresh && (repeating || manual) && isSessionBusy(row.session_id, runtime)) {
    const reason = `Skipped at ${formatSlotTime(now)} — the session was busy.`;
    if (!manual) scheduledMessagesDb.markFailed(row.id, reason);
    return { started: false, sessionId: row.session_id, error: reason };
  }
  // naru (M12): a `/loop` run naru took over from ScheduleWakeup comes back
  // when the session is free, like Claude's own wakeup did — it waits a minute
  // instead of cutting into a turn or into background work.
  // naru (claude-tools.md §2.4): so does work another conversation handed it.
  const loop = isLoopSchedule(options) || isHandoffSchedule(options);
  if (loop && isSessionBusy(row.session_id, runtime)) {
    if (!manual) scheduledMessagesDb.deferClaimed(row.id, new Date(now.getTime() + LOOP_RETRY_MS));
    return { started: false, sessionId: row.session_id, error: 'The session was busy.' };
  }
  // naru (2026-11-29): a weekly-limit resume set before the switch in Settings >
  // About was turned off (or before naru knew the window) is not sent either.
  if (!manual && isWeeklyResumeSchedule(options, row.created_at, row.scheduled_for) && !readResumeAfterWeekly()) {
    const reason = 'Skipped: resuming after the weekly limit is off (Settings > About).';
    scheduledMessagesDb.markFailed(row.id, reason);
    return { started: false, sessionId: row.session_id, error: reason };
  }
  // naru: a resume naru scheduled itself (plan limit, turn recovery) never cuts
  // into a run — the session is already going again, so it is skipped.
  // naru (2026-12-16): quietly. Nothing the user sent was lost (a queued or
  // steered message usually got there first), so it is cancelled rather than
  // left as a red "Not sent" banner above the composer.
  if (!manual && isServerCreatedSchedule(options) && isSessionBusy(row.session_id, runtime)) {
    const reason = 'Skipped: the session was already running again.';
    scheduledMessagesDb.markSuperseded(row.id, reason);
    console.log('[ScheduledMessages] naru resume not needed; the session is running again', { scheduleId: row.id, sessionId: row.session_id, kind: options.naruAuto });
    return { started: false, sessionId: row.session_id, error: reason };
  }

  // naru (T5): `fresh` mode creates a brand-new conversation for each run and
  // automatically archives the previous run's conversation so the sidebar only
  // keeps the latest run visible while older runs stay openable from history.
  let targetSessionId = row.session_id;
  if (isFresh && !isServerCreatedSchedule(options) && !loop) {
    const baseSession = sessionsDb.getSessionById(row.session_id);
    if (baseSession?.project_path) {
      const created = sessionsService.createAppSession(
        baseSession.provider as LLMProvider,
        baseSession.project_path,
        readScheduleTitle(options) || row.content,
      );
      targetSessionId = created.sessionId;
      // Archive the prior run's session only if it already had turns (don't hide a brand-new unused placeholder).
      const prevRunCount = Number(row.run_count ?? 0);
      if (prevRunCount > 0 || manual) {
        try {
          sessionsDb.archiveSessionsByIds([row.session_id]);
        } catch {
          // Best-effort archive; the new run still proceeds.
        }
      }
      scheduledMessagesDb.setSessionId(row.id, targetSessionId);
    }
  }

  const targetSession = sessionsDb.getSessionById(targetSessionId);
  const trackHistory = !isServerCreatedSchedule(options) && !loop;

  // naru (T5): optional git worktree isolation (reuses T4's auto-commit & folder cleanup helper).
  let isolatedWt: { repoRoot: string; worktreePath: string; branch: string; baseCommit: string } | null = null;
  if (row.worktree_enabled === 1 && targetSession?.project_path && !isServerCreatedSchedule(options) && !loop) {
    const shortSched = row.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8);
    const runSlug = `${shortSched}-${Date.now().toString(36).slice(-5)}`;
    const prep = await prepareIsolatedWorktree({
      repoPath: targetSession.project_path,
      runId: runSlug,
      kind: 'sched',
    });
    if (prep.ok) {
      isolatedWt = prep.worktree;
      options.cwd = prep.worktree.worktreePath;
    }
  }

  let runRecordId: string | null = null;
  if (trackHistory) {
    try {
      runRecordId = scheduledMessagesDb.recordRunStart({
        scheduleId: row.id,
        sessionId: targetSessionId,
        provider: targetSession?.provider ?? null,
        model: typeof options.model === 'string' ? options.model : (targetSession?.model ?? null),
        worktreeBranch: isolatedWt?.branch ?? null,
      });
    } catch {
      runRecordId = null;
    }
  }
  const finalizeScheduleWorktree = async (): Promise<string | null> => {
    if (!isolatedWt) return null;
    try {
      const done = await finalizeIsolatedWorktree({
        repoRoot: isolatedWt.repoRoot,
        worktreePath: isolatedWt.worktreePath,
        branch: isolatedWt.branch,
        baseCommit: isolatedWt.baseCommit,
        label: readScheduleTitle(options) || `schedule-${row.id.slice(0, 8)}`,
      });
      const shortSched = row.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8);
      await pruneOldIsolatedBranches(isolatedWt.repoRoot, `${SCHEDULE_BRANCH_PREFIX}${shortSched}-`, 5);
      return done.branchKept ? isolatedWt.branch : null;
    } catch {
      return null;
    }
  };
  const safeFinishRun = (input: Parameters<typeof scheduledMessagesDb.finishRun>[1]) => {
    if (!runRecordId) return;
    try {
      scheduledMessagesDb.finishRun(runRecordId, input);
    } catch {
      // Best-effort history update; never fail a completed/closing turn.
    }
  };

  // naru (2026-12-10, §5.4.1): a run the user or an AI scheduled carries its schedule, so the 2nd model can
  // take it over at the limit. naru's own resumes keep the mark they were made with; a `/loop` run or a
  // hand-off continues its conversation and is not handed elsewhere.
  if (trackHistory) {
    options.naruSchedule = { id: row.id };
    if (await handOverIfNotReady({ ...row, session_id: targetSessionId }, options)) {
      const keptBranch = await finalizeScheduleWorktree();
      safeFinishRun({ status: 'succeeded', worktreeBranch: keptBranch });
      return { started: true, sessionId: targetSessionId };
    }
  }
  // A schedule that names no model runs on the conversation's, at the depth the conversation is on.
  if (options.model === undefined && options.effort === undefined) {
    const effort = targetSession?.effort?.trim();
    if (effort) options.effort = effort;
  }
  try {
    const result = await runDetachedChatTurn(
      {
        sessionId: targetSessionId,
        userId: row.user_id,
        content: row.content,
        options,
        // The user picked this time on purpose; a run that happens to be going
        // is aborted so the scheduled message lands when it was due, instead
        // of being recorded as "not sent — session was busy". Manual `run-now`
        // never interrupts an active turn.
        interruptActiveRun: !manual && !repeating && !loop && !isFresh,
      },
      { runtime },
    );

    const keptBranch = await finalizeScheduleWorktree();
    if (!result.started || result.error) {
      const errMsg = result.error ?? 'The session was unavailable when this was due.';
      if (!manual) scheduledMessagesDb.markFailed(row.id, errMsg);
      safeFinishRun({ status: 'failed', error: errMsg, worktreeBranch: keptBranch });
      if (isServerCreatedSchedule(options)) {
        notifyResumeFailed({ sessionId: targetSessionId, userId: row.user_id, reason: errMsg });
      }
      return { started: false, sessionId: targetSessionId, error: errMsg };
    }
    if (repeating && !manual) {
      scheduledMessagesDb.clearFailure(row.id);
    }
    safeFinishRun({ status: 'succeeded', worktreeBranch: keptBranch });
    return { started: true, sessionId: targetSessionId };
  } catch (error) {
    const keptBranch = await finalizeScheduleWorktree();
    const message = error instanceof Error ? error.message : String(error);
    if (!manual) scheduledMessagesDb.markFailed(row.id, message);
    safeFinishRun({ status: 'failed', error: message, worktreeBranch: keptBranch });
    if (isServerCreatedSchedule(options)) {
      notifyResumeFailed({ sessionId: targetSessionId, userId: row.user_id, reason: message });
    }
    return { started: false, sessionId: targetSessionId, error: message };
  }
}

/**
 * naru (T5): runs a schedule once right now for testing without changing its
 * next `scheduled_for` slot and without interrupting an active turn.
 */
export async function runScheduleNow(
  userId: number,
  scheduleId: string,
  runtimeOverride?: ProviderRuntimeGateway,
): Promise<{ started: boolean; sessionId: string }> {
  const row = scheduledMessagesDb.getById(scheduleId);
  if (!row || row.user_id !== userId) {
    throw new AppError('Scheduled message not found.', {
      code: 'SCHEDULED_MESSAGE_NOT_FOUND',
      statusCode: 404,
    });
  }
  const runtime = runtimeOverride ?? activeRuntime;
  if (!runtime) {
    throw new AppError('Scheduler runtime is not ready.', {
      code: 'SCHEDULER_NOT_READY',
      statusCode: 503,
    });
  }
  if (row.session_mode !== 'fresh' && isSessionBusy(row.session_id, runtime)) {
    throw new AppError('That conversation is busy right now. Try again when it finishes.', {
      code: 'SCHEDULE_SESSION_BUSY',
      statusCode: 409,
    });
  }
  const outcome = await sendClaimedMessage(row, runtime, new Date(), true);
  if (!outcome.started) {
    throw new AppError(outcome.error ?? 'Could not run the schedule right now.', {
      code: 'SCHEDULE_RUN_FAILED',
      statusCode: 409,
    });
  }
  return { started: true, sessionId: outcome.sessionId };
}

/**
 * naru (M11, specs/everyday-flow.md §5.4): a message the user or Claude set
 * that is more than five minutes late when it is claimed — the computer was
 * off or the server down at the time — is not sent late but left as missed
 * ("못 보냄"); a repeat moves on to its next time. naru's own resumes (plan
 * limit, turn recovery) are still sent late, or a computer that was off would
 * silently drop them.
 */
const CLAIM_RULES: ClaimRules = {
  missAfterMs: MISSED_AFTER_MS,
  exempt: (row) => isServerCreatedSchedule(readOptions(row.options)) || dueDuringRestart(row),
};

/** How long a busy session's `/loop` run waits before it is tried again. */
const LOOP_RETRY_MS = 60_000;

/**
 * naru (M12, specs/handoff.md §5.4 B): a schedule that came due while only the
 * server was down — an update, a restart script, a crash — is sent late
 * instead of being left as missed. The computer itself staying up is what
 * tells a restart from the computer being off: if it booted after the server
 * was last seen alive, it was off (or rebooted), and the M11 rule stands.
 */
const ALIVE_KEY = 'naru_scheduler_alive_at';
const ALIVE_WRITE_EVERY_MS = 60_000;
let restartWindow: { from: number; to: number } | null = null;
let lastAliveWrite = 0;

export function restartWindowFor(lastAlive: string | null, bootedAt: number, startedAt: number): { from: number; to: number } | null {
  const alive = lastAlive ? Date.parse(lastAlive) : Number.NaN;
  if (!Number.isFinite(alive) || alive > startedAt) return null;
  // Booted after the server was last alive: the computer was off, not just the server.
  if (bootedAt > alive) return null;
  // The heartbeat is written at most once a minute, so the server may have
  // lived up to that long after it.
  return { from: alive, to: startedAt };
}

function dueDuringRestart(row: ScheduledMessageRow): boolean {
  if (!restartWindow) return false;
  const due = Date.parse(row.scheduled_for);
  return due >= restartWindow.from - POLL_INTERVAL_MS && due <= restartWindow.to;
}

function noteAlive(now: number = Date.now(), force = false): void {
  if (!force && now - lastAliveWrite < ALIVE_WRITE_EVERY_MS) return;
  lastAliveWrite = now;
  try {
    appConfigDb.set(ALIVE_KEY, new Date(now).toISOString());
  } catch {
    // the heartbeat only widens a grace rule; it must never stop a dispatch pass
  }
}

/** For tests: sets the window the next claims judge restart lateness by. */
export function setRestartWindowForTest(window: { from: number; to: number } | null): void {
  restartWindow = window;
}

/**
 * Sends every message whose time has come.
 *
 * Exported so a test can drive one pass without waiting on the timer.
 */
export async function dispatchDueScheduledMessages(
  runtime: ProviderRuntimeGateway,
  now: Date = new Date(),
  { waitForRuns = true }: DispatchOptions = {},
): Promise<number> {
  // Claimed before any of them runs, so a long turn cannot let the next poll
  // pick the same message up again.
  const due = scheduledMessagesDb.claimDue(now, CLAIM_RULES);
  if (due.length === 0) {
    return 0;
  }

  // Sequentially within a session: a session can only have one run at a time,
  // and two due messages for the same session must not race each other into
  // it. naru: sessions run side by side, so one waiting turn blocks no other.
  const bySession = new Map<string, ScheduledMessageRow[]>();
  for (const row of due) {
    bySession.set(row.session_id, [...(bySession.get(row.session_id) ?? []), row]);
  }
  const chains = [...bySession.values()].map(async (rows) => {
    for (const row of rows) {
      await sendClaimedMessage(row, runtime, now);
    }
  });

  if (waitForRuns) {
    await Promise.all(chains);
  }
  return due.length;
}

/**
 * Starts the poll that sends scheduled messages.
 *
 * The schedule lives in the database, so a message stays scheduled across a
 * restart and one that came due while the server was down is picked up on the
 * first poll after it comes back: sent if it is at most a few minutes late,
 * otherwise marked missed (naru M11; naru's own resumes are always sent).
 */
export type DispatcherHooks = {
  /**
   * naru (2026-11-25): runs after the local queued messages on every poll. The
   * hub passes its relay for queued messages of other computers' sessions
   * (hub.queue.ts); this module does not know about computers.
   */
  dispatchOtherQueuedMessages?: () => Promise<unknown>;
};

export function initializeScheduledMessageDispatcher(runtime: ProviderRuntimeGateway, hooks: DispatcherHooks = {}): void {
  if (pollTimer) {
    return;
  }

  const startedAt = Date.now();
  restartWindow = restartWindowFor(appConfigDb.get(ALIVE_KEY), startedAt - os.uptime() * 1000, startedAt);
  if (restartWindow) {
    console.log('[ScheduledMessages] Server was restarted; schedules due while it was down are sent late', {
      downSince: new Date(restartWindow.from).toISOString(),
    });
  }

  const poll = () => {
    noteAlive();
    // A pass that overruns the interval must not be started again underneath
    // itself; the claim is transactional but the runs are not.
    if (dispatchInFlight) {
      return;
    }
    dispatchInFlight = true;
    // The flag covers the claims only; the runs carry on in the background.
    void dispatchDueScheduledMessages(runtime, new Date(), { waitForRuns: false })
      .then(() => dispatchQueuedMessages(runtime, { waitForRuns: false }))
      .then(() => hooks.dispatchOtherQueuedMessages?.())
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error('[ScheduledMessages] Dispatch pass failed', { error: message });
      })
      .finally(() => {
        dispatchInFlight = false;
      });
  };

  pollNow = poll;
  activeRuntime = runtime;
  pollTimer = setInterval(poll, POLL_INTERVAL_MS);
  // Never keep the process alive just to poll for scheduled messages.
  pollTimer.unref?.();

  // `dispatchQueuedMessages` re-checks `isQueuedTurnBlocked` and claims
  // transactionally, so racing the poll (or a scheduled send) is harmless.
  unsubscribeRunSettled = onRunSettled((sessionId) => {
    void dispatchQueuedMessages(runtime, { waitForRuns: false, sessionId }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[ScheduledMessages] Run-settled dispatch failed', { error: message });
    });
  });

  // Catch up on anything that came due while the server was not running.
  poll();
}

export function closeScheduledMessageDispatcher(): void {
  pollNow = null;
  activeRuntime = null;
  if (unsubscribeRunSettled) {
    unsubscribeRunSettled();
    unsubscribeRunSettled = null;
  }
  if (pollTimer) {
    noteAlive(Date.now(), true);
    clearInterval(pollTimer);
    pollTimer = null;
  }
}
