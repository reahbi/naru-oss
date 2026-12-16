import path from 'node:path';
import { open, stat } from 'node:fs/promises';

import { getConnection, projectsDb, sessionsDb, workLogDb } from '@/modules/database/index.js';
import type { WorkLogTurnInput } from '@/modules/database/index.js';

import { DEFAULT_PREVIEW_DOMAINS } from './preview-links.js';
import { readSummarizerSettings } from './summarizer.service.js';
import { createTurnParser, type ParsedTurn, type TranscriptLine } from './work-log.parse.js';
import { createAgyTurnParser } from './work-log.parse.agy.js';
import { createCodexTurnParser } from './work-log.parse.codex.js';

/**
 * naru (M10, docs/specs/flow.md §5): the work log, kept by the server and
 * never by Claude. A transcript is read from where its last turn starts, so a
 * change costs that turn plus what was appended (§11 step 1).
 */

const CHUNK_BYTES = 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
/** §5.4 (proposal, §14): turns are kept 90 days. */
export const WORK_LOG_RETENTION_DAYS = 90;
/** §5.5 (proposal, §14): on first start, transcripts touched in the last 7 days are read. */
export const WORK_LOG_BACKFILL_DAYS = 7;

export type IngestResult = { sessionId: string; turns: number; bytesRead: number; ms: number } | null;

/** Complete JSONL lines from `start` to the end of the file, read in chunks; a trailing partial line is left for later. */
async function* readLines(filePath: string, start: number): AsyncGenerator<TranscriptLine> {
  const handle = await open(filePath, 'r');
  try {
    let position = start;
    let carry = Buffer.alloc(0);
    let carryStart = start;
    const chunk = Buffer.alloc(CHUNK_BYTES);
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, CHUNK_BYTES, position);
      if (bytesRead === 0) break;
      position += bytesRead;
      const data = carry.length > 0 ? Buffer.concat([carry, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
      let lineStart = 0;
      for (let i = data.indexOf(0x0a); i !== -1; i = data.indexOf(0x0a, lineStart)) {
        yield { offset: carryStart + lineStart, text: data.toString('utf8', lineStart, i) };
        lineStart = i + 1;
      }
      carry = Buffer.from(data.subarray(lineStart));
      carryStart += lineStart;
    }
  } finally {
    await handle.close();
  }
}

/** Providers whose transcripts naru can read into turns (specs/gemini-agy.md C-1, provider-parity step 2). */
const LOGGABLE_PROVIDERS = new Set(['claude', 'gemini', 'codex']);

/**
 * Whether the session may have a work log: a Claude, Gemini or Codex session in a
 * registered, active project (§5.1, what is left out). An archived session is logged
 * too: the idle sweep archives a session after 2 quiet days (356 of 398
 * sessions of one week on 2026-11-02), and that hides it from the list, not
 * from what was done.
 */
function loggableSession(sessionId: string): { projectPath: string; provider: string } | null {
  const session = sessionsDb.getSessionById(sessionId);
  if (!session || !LOGGABLE_PROVIDERS.has(session.provider) || !session.project_path) return null;
  // naru (cross-model-subagents): a run_agent child is part of its parent's work, not a flow of its own.
  if (session.subagent_parent_session_id) return null;
  const project = projectsDb.getProjectPath(session.project_path);
  if (!project || Number(project.isRegistered) !== 1 || Number(project.isArchived) === 1) return null;
  return { projectPath: session.project_path, provider: session.provider };
}

/**
 * Reads what is new in one transcript into the work log. `appSessionId` is
 * the app-facing id the synchronizer resolved for this file.
 */
export async function ingestTranscript(filePath: string, appSessionId: string): Promise<IngestResult> {
  const startedAt = Date.now();
  const loggable = loggableSession(appSessionId);
  if (!loggable) return null;
  const { projectPath, provider } = loggable;

  let size: number;
  try {
    size = (await stat(filePath)).size;
  } catch {
    return null;
  }
  let state = workLogDb.getFile(filePath);
  if (state && state.session_id !== appSessionId) {
    state = null; // the file now belongs to another app session: start over for it
  }
  if (state && size < state.size) {
    // Rewritten (shorter than what was read): read it again from the start.
    workLogDb.resetSession(appSessionId, filePath);
    state = null;
  }
  if (state && size === state.size) return { sessionId: appSessionId, turns: 0, bytesRead: 0, ms: 0 };

  const offset = state?.turn_offset ?? 0;
  const firstIndex = state?.turn_index ?? 0;
  const providerSessionId = path.basename(filePath, '.jsonl');
  const linkDomains = [...DEFAULT_PREVIEW_DOMAINS, ...(readSummarizerSettings().previewDomains ?? [])];
  // agy writes one `transcript.jsonl` per conversation in its own shape
  // (specs/gemini-agy.md C-1); Claude writes `<session id>.jsonl` in its own.
  const parser = provider === 'gemini'
    ? createAgyTurnParser({ projectPath, firstIndex, linkDomains })
    : provider === 'codex'
      ? createCodexTurnParser({ projectPath, firstIndex, linkDomains })
      : createTurnParser({ sessionId: providerSessionId, projectPath, firstIndex, linkDomains });
  const turns: ParsedTurn[] = [];
  let consumedEnd = offset;
  for await (const line of readLines(filePath, offset)) {
    consumedEnd = line.offset + Buffer.byteLength(line.text, 'utf8') + 1;
    turns.push(...parser.push(line));
  }
  const open = parser.end();
  if (open) turns.push(open);

  applyStops(appSessionId, turns);

  const cutoff = new Date(Date.now() - WORK_LOG_RETENTION_DAYS * DAY_MS).toISOString();
  const rows: WorkLogTurnInput[] = turns
    .filter((turn) => turn.endedAt >= cutoff)
    .map((turn) => ({
      session_id: appSessionId,
      turn_index: turn.index,
      project_path: projectPath,
      started_at: turn.startedAt,
      ended_at: turn.endedAt,
      ask: turn.ask,
      answer: turn.answer,
      preview: turn.preview,
      tool_count: turn.toolCount,
      files: JSON.stringify(turn.files),
      commits: JSON.stringify(turn.commits),
      outcome: turn.outcome,
      waiting: turn.waiting,
      asks_user: turn.asksUser ? 1 : 0,
      answer_tail: turn.answerTail || null,
      risky: turn.risky ? 1 : 0,
      anchor: turn.anchor,
      links: JSON.stringify(turn.links),
    }));
  const last = turns[turns.length - 1];
  workLogDb.saveParsedTurns(rows, {
    jsonl_path: filePath,
    session_id: appSessionId,
    // Next time, start again at the last turn (it may still grow); with no turn, after what was read.
    turn_offset: last ? last.byteStart : consumedEnd,
    turn_index: last ? last.index : firstIndex,
    size: consumedEnd,
    updated_at: new Date().toISOString(),
  });
  return { sessionId: appSessionId, turns: rows.length, bytesRead: consumedEnd - offset, ms: Date.now() - startedAt };
}

/**
 * M11 §5.7: a turn the user stopped in naru reads 'stopped' — the stop the
 * server recorded falls between its prompt and the next one. Turns are in
 * order; the last one runs to the end of the file.
 */
export function applyStops(sessionId: string, turns: ParsedTurn[]): void {
  if (turns.length === 0) return;
  const stops = workLogDb.listStops(sessionId, turns[0].startedAt);
  if (stops.length === 0) return;
  turns.forEach((turn, position) => {
    const next = turns[position + 1]?.startedAt ?? null;
    const hit = stops.some((stoppedAt) => stoppedAt >= turn.startedAt && (next === null || stoppedAt < next));
    if (!hit || turn.outcome === 'error' || turn.outcome === 'limit') return;
    turn.outcome = 'stopped';
    turn.waiting = null;
    turn.asksUser = false;
    turn.risky = false;
  });
}

/**
 * M11 §5.7: the user pressed Stop on a running turn (chat.abort, 멈추고 보내기, or
 * a schedule that replaced the run). The CLI is killed before it can write an
 * interrupt row, so the server keeps the stop itself. Never throws.
 */
export function recordTurnStop(sessionId: string, stoppedAt = new Date().toISOString()): boolean {
  try {
    const changed = workLogDb.recordStop(sessionId, stoppedAt);
    if (changed && onStopped) onStopped(sessionId);
    return changed;
  } catch (error) {
    console.warn('[flow] stop not recorded', { sessionId, error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

/** Told when a recorded stop changed a turn (the list line and flow view re-read it). */
let onStopped: ((sessionId: string) => void) | null = null;
export function setTurnStopListener(listener: ((sessionId: string) => void) | null): void {
  onStopped = listener;
}

/** Told when a read added or changed turns (the summarizer schedules itself from it). */
let onLogged: ((sessionId: string) => void) | null = null;
export function setWorkLogListener(listener: ((sessionId: string) => void) | null): void {
  onLogged = listener;
}

/** One read per transcript at a time: the watcher and the backfill can ask for the same file together. */
const inFlight = new Map<string, Promise<IngestResult>>();

/** Same as ingestTranscript, one at a time per file and never throwing (the watcher must keep going). */
export function ingestTranscriptSafely(filePath: string, appSessionId: string, { notify = true }: { notify?: boolean } = {}): Promise<IngestResult> {
  const previous = inFlight.get(filePath) ?? Promise.resolve(null);
  const next = previous.then(() => ingestOnce(filePath, appSessionId, notify));
  inFlight.set(filePath, next);
  void next.finally(() => {
    if (inFlight.get(filePath) === next) inFlight.delete(filePath);
  });
  return next;
}

async function ingestOnce(filePath: string, appSessionId: string, notify: boolean): Promise<IngestResult> {
  try {
    const result = await ingestTranscript(filePath, appSessionId);
    if (result && result.turns > 0 && notify && onLogged) {
      try {
        onLogged(result.sessionId);
      } catch (error) {
        console.warn('[flow] work log listener failed', error instanceof Error ? error.message : error);
      }
    }
    if (result && result.bytesRead > 0 && process.env.NARU_FLOW_DEBUG) {
      console.log('[flow] work log read', { filePath, ...result });
    } else if (result && result.ms > 500) {
      console.log('[flow] work log read was slow', { filePath, ...result });
    }
    return result;
  } catch (error) {
    console.warn('[flow] work log read failed', { filePath, error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/**
 * §5.5: fills the log from transcripts touched in the last `days` days, one
 * file at a time. Files already read only cost their new bytes.
 */
export async function backfillWorkLog(days = WORK_LOG_BACKFILL_DAYS): Promise<{ files: number; turns: number; ms: number }> {
  const startedAt = Date.now();
  const since = Date.now() - days * DAY_MS;
  const rows = getConnection().prepare(`
    SELECT s.session_id, s.jsonl_path FROM sessions s
    JOIN projects p ON p.project_path = s.project_path
    WHERE s.provider IN ('claude', 'gemini', 'codex') AND s.jsonl_path IS NOT NULL AND s.subagent_parent_session_id IS NULL
      AND p.isRegistered = 1 AND COALESCE(p.isArchived, 0) = 0
  `).all() as Array<{ session_id: string; jsonl_path: string }>;
  let files = 0;
  let turns = 0;
  for (const row of rows) {
    try {
      const info = await stat(row.jsonl_path);
      if (info.mtimeMs < since) continue;
    } catch {
      continue;
    }
    // Filling the past never wakes the summarizer: old sessions are summarized when opened (§5.5).
    const result = await ingestTranscriptSafely(row.jsonl_path, row.session_id, { notify: false });
    if (result) {
      files += 1;
      turns += result.turns;
    }
  }
  return { files, turns, ms: Date.now() - startedAt };
}

/** §5.4: drops turns older than the retention and those of sessions deleted for good. */
export function pruneWorkLog(days = WORK_LOG_RETENTION_DAYS): number {
  return workLogDb.prune(new Date(Date.now() - days * DAY_MS).toISOString());
}

let pruneTimer: ReturnType<typeof setInterval> | null = null;

/** Starts the work log: prune, backfill in the background, then prune once a day. */
export function startWorkLog(): void {
  try {
    pruneWorkLog();
  } catch (error) {
    console.warn('[flow] work log prune failed', error instanceof Error ? error.message : error);
  }
  void backfillWorkLog().then((result) => {
    console.log('[flow] work log ready', result);
  }).catch((error) => {
    console.warn('[flow] work log backfill failed', error instanceof Error ? error.message : error);
  });
  if (!pruneTimer) {
    pruneTimer = setInterval(() => {
      try {
        pruneWorkLog();
      } catch (error) {
        console.warn('[flow] work log prune failed', error instanceof Error ? error.message : error);
      }
    }, DAY_MS);
    pruneTimer.unref?.();
  }
}

export function stopWorkLog(): void {
  if (pruneTimer) clearInterval(pruneTimer);
  pruneTimer = null;
}
