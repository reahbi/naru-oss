import { appConfigDb, sessionsDb } from '@/modules/database/index.js';
import { broadcastSessionsArchived, chatRunRegistry } from '@/modules/websocket/index.js';

/**
 * naru: sessions nobody has written to for a while leave the Projects list on
 * their own.
 *
 * A bridge-driven project collects a session per conversation — over a
 * thousand of them on this install — and the sidebar is unusable long before
 * the user gets round to tidying it. Archiving is the right tool because it is
 * reversible and local: the row stays in the database, the transcript stays on
 * disk (so `claude --resume` and the Archive tab both still find it), and only
 * the active lists lose it.
 *
 * The window is a server-level setting rather than a per-user preference: the
 * sweep runs on the server with no user attached, and naru is one person's app
 * on their own computers.
 */

/** `app_config` key holding the window, in days. `"0"` turns the sweep off. */
const IDLE_DAYS_CONFIG_KEY = 'naru_auto_archive_idle_days';

export const DEFAULT_IDLE_ARCHIVE_DAYS = 2;

/** A day is the smallest window offered: anything shorter would hide a session the user is still returning to. */
const MIN_IDLE_DAYS = 1;

/** A year, so a typo in the settings field cannot silently disable the sweep for good. */
const MAX_IDLE_DAYS = 365;

/**
 * How often the sweep looks for idle sessions.
 *
 * The window is measured in days, so the only thing a shorter interval would
 * buy is hiding a session a few minutes earlier in the evening it goes quiet.
 */
const SWEEP_INTERVAL_MS = 30 * 60_000;

let sweepTimer: ReturnType<typeof setInterval> | null = null;

/** Clamps a candidate window, mapping anything unusable onto the default. */
function normalizeIdleDays(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_IDLE_ARCHIVE_DAYS;
  }

  const rounded = Math.floor(parsed);
  if (rounded <= 0) {
    return 0;
  }

  return Math.min(Math.max(rounded, MIN_IDLE_DAYS), MAX_IDLE_DAYS);
}

/** The configured window, or the default on an install that has never set one. */
export function readIdleArchiveDays(): number {
  const stored = appConfigDb.get(IDLE_DAYS_CONFIG_KEY);
  return stored === null ? DEFAULT_IDLE_ARCHIVE_DAYS : normalizeIdleDays(stored);
}

/** Stores the window and returns what was actually kept after clamping. */
export function writeIdleArchiveDays(days: unknown): number {
  const normalized = normalizeIdleDays(days);
  appConfigDb.set(IDLE_DAYS_CONFIG_KEY, String(normalized));
  return normalized;
}

/**
 * Archives every session that has been idle for the configured window.
 *
 * A session with a run in the registry is left alone even when its transcript
 * looks old: a run that is still streaming, or one whose agents are still
 * working in the background, is the one thing the user must not have hidden
 * from under them.
 */
export function archiveIdleSessions(): { idleDays: number; archived: string[] } {
  const idleDays = readIdleArchiveDays();
  if (idleDays === 0) {
    return { idleDays, archived: [] };
  }

  const candidates = sessionsDb
    .getIdleActiveSessionIds(idleDays)
    .filter((sessionId) => !chatRunRegistry.getRun(sessionId));

  const archivedCount = sessionsDb.archiveSessionsByIds(candidates);
  // `archiveSessionsByIds` skips a row another client archived in between, so
  // the ids are only announced when at least one write landed.
  if (archivedCount === 0) {
    return { idleDays, archived: [] };
  }

  broadcastSessionsArchived(candidates, 'idle-sweep');
  console.log(`[naru] idle sweep archived ${archivedCount} session(s) idle for ${idleDays} day(s)`);
  return { idleDays, archived: candidates };
}

/** naru (2026-12-08): how long a draft (opened, nothing sent) may wait for its first message. */
export const DRAFT_TTL_HOURS = 24;

/**
 * Deletes drafts nobody sent anything to within DRAFT_TTL_HOURS. They were in
 * no list, so nothing is announced. Runs whatever the idle window is.
 */
export function deleteAbandonedDrafts(): string[] {
  const ids = sessionsDb
    .getAbandonedDraftSessionIds(DRAFT_TTL_HOURS)
    .filter((sessionId) => !chatRunRegistry.getRun(sessionId));
  const deleted = ids.filter((sessionId) => sessionsDb.deleteSessionById(sessionId));
  if (deleted.length > 0) {
    console.log(`[naru] draft sweep deleted ${deleted.length} session(s) never sent a message`);
  }
  return deleted;
}

/**
 * Starts the sweep, and runs one pass now so sessions that went idle while the
 * server was down are hidden on the first start rather than half an hour in.
 */
export function initializeIdleSessionArchiver(): void {
  if (sweepTimer) {
    return;
  }

  const sweep = () => {
    try {
      deleteAbandonedDrafts();
      archiveIdleSessions();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[naru] idle sweep failed', { error: message });
    }
  };

  sweepTimer = setInterval(sweep, SWEEP_INTERVAL_MS);
  // Never keep the process alive just to sweep.
  sweepTimer.unref?.();
  sweep();
}

export function closeIdleSessionArchiver(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}
