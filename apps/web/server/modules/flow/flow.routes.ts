import path from 'node:path';

import express from 'express';

import { projectsDb, sessionsDb, workLogDb } from '@/modules/database/index.js';
import { attachSecretaryRelays } from '@/modules/secretary/index.js';
import type { SessionDigestRow, WorkLogRow } from '@/modules/database/index.js';

import type { DayDigests, DigestScope } from './day-digest.service.js';
import { sessionsWithUserSchedule } from './session-flow.js';
import { readSummarizerSettings, writeSummarizerSettings, type Summarizer } from './summarizer.service.js';
import { DEFAULT_PREVIEW_DOMAINS, keepPreviewLinks } from './preview-links.js';
import { answerDecision, pendingViews, type Decision, type PendingEntry } from './flow.answer.js';

/**
 * naru (M10, docs/specs/flow.md §8.10): read side of the work log.
 *
 * GET  /day?date=YYYY-MM-DD          sessions with turns that day (04:00 to 04:00 local), for the map
 *                                    (&summarize=0: do not ask for summaries of its quiet sessions)
 * GET  /sessions/:sessionId/turns    one session's turns (oldest first) and its summary
 *                                    (&summarize=0: read only — the chat's turn lines must not wake the summarizer).
 *                                    Each turn carries `anchor` (the chat's transcriptAnchorId of its prompt),
 *                                    `links` (deploy/preview addresses, at most 3) and `outcome` (stopped included)
 * POST /sessions/:sessionId/retitle  [제목 다시 짓기]: summarize now and take the new title;
 *                                    { reset: true } first drops a name the user set (자동 제목으로 되돌리기)
 * GET  /settings | PUT /settings     the summarizer: { enabled, quietMinutes, route } (+ gateway when this computer has one)
 * POST /sessions/:sessionId/done     { done } — the user marked the session done (it leaves the flow
 *                                    until a newer turn arrives); the client also archives it
 * GET  /digest?date=&scope=project&projectId= | scope=computer | scope=overall   a day's digest (§7, §9); made again in the
 *                                    background when a newer session summary exists (&build=0: never)
 * POST /digest/rebuild               [다시 정리] { date, scope, projectId } — waits for the new one
 *
 * Until a turn is summarized it shows its free `preview` (§6.2). Opening a day
 * or a session asks for summaries of its quiet sessions (§5.5), never more
 * than SUMMARY_REQUEST_LIMIT at once.
 */

/** §5.3 (proposal, §14): a day runs from 04:00 to 04:00 local time, so late work stays on its day. */
export const DAY_START_HOUR = 4;
/** A turn with no new row for this long is not shown as running (a terminal closed mid-turn). */
const RUNNING_STALE_MS = 30 * 60 * 1000;

/** M11 (everyday-flow §4): 'scheduled' = idle, with a pending schedule the user or Claude set. */
export type FlowStatus = 'mine' | 'running' | 'limit' | 'idle' | 'scheduled';
export type FlowWaiting = 'question' | 'approval' | 'confirm' | null;
/** At most this many summaries are asked for by one page read. */
const SUMMARY_REQUEST_LIMIT = 20;

/** What the board knows about a session naru ran (events are exact; see §5.1). */
export type BoardSnapshot = {
  state: string;
  waitingKind: string | null;
  lastActivityAt: string;
  /** When the user last opened the session after a turn ended. */
  readAt?: string | null;
  /** M11 (everyday-flow §5.2): what the question or approval is about (the board's 120 chars). */
  waitingDetail?: string | null;
} | null;

export type FlowRouteDependencies = {
  /** The board card of a session naru ran, or null. */
  boardSnapshot: (sessionId: string) => BoardSnapshot;
  /** The summarizer (absent in tests that only read). */
  summarizer?: Summarizer;
  /** Day digests (absent in tests that only read). */
  digests?: DayDigests;
  /**
   * 2026-11-29 (answering from the flow): what the runtime holds for a session, how to answer
   * it, and how to send a short reply as a new turn. Absent in tests that only read.
   */
  pendingApprovals?: (sessionId: string) => unknown[];
  resolveApproval?: (requestId: string, decision: Decision) => void;
  sendReply?: (input: { sessionId: string; userId: number | null; content: string }) => Promise<{ started: boolean; error: string | null }>;
  now?: () => number;
  /** A model gateway this computer can route summaries through (name for the screen, stored route value), or null. */
  gateway?: () => { name: string; route: string } | null;
};

type RequestWithUser = express.Request & { user?: { id?: number | string; userId?: number | string } };

/** How long a reply waits to hear the turn was refused before saying it started. */
const REPLY_SETTLE_MS = 1500;

/** The local calendar day `date` (YYYY-MM-DD) as [from, to) ISO instants, or today's when absent. */
export function dayRange(date: string | undefined, now = Date.now()): { date: string; from: string; to: string } | null {
  let year: number;
  let month: number;
  let day: number;
  if (date) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!match) return null;
    [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
  } else {
    const shifted = new Date(now - DAY_START_HOUR * 60 * 60 * 1000);
    [year, month, day] = [shifted.getFullYear(), shifted.getMonth(), shifted.getDate()];
  }
  const from = new Date(year, month, day, DAY_START_HOUR, 0, 0, 0);
  const to = new Date(year, month, day + 1, DAY_START_HOUR, 0, 0, 0);
  // 2026-13-40 would roll over into another day; only a real calendar date is accepted.
  if (Number.isNaN(from.getTime()) || from.getFullYear() !== year || from.getMonth() !== month || from.getDate() !== day) return null;
  const label = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}-${String(from.getDate()).padStart(2, '0')}`;
  return { date: label, from: from.toISOString(), to: to.toISOString() };
}

/**
 * Board states that are live events (§8.7): a turn running, waiting on a
 * question or approval, or on the usage limit. The kanban's own states —
 * "to review" and "done" — are not used (2026-11-02, the kanban starts over):
 * a session in them is read from its transcript like any other.
 */
const BOARD_LIVE_STATUS: Record<string, FlowStatus> = {
  approval_wait: 'mine',
  limit_wait: 'limit',
  running: 'running',
};

/** The columns `sessionStatus` reads of a session's newest turn. */
export type StatusTurn = Pick<WorkLogRow, 'started_at' | 'ended_at' | 'outcome' | 'waiting' | 'asks_user' | 'summarized_at'>;

/**
 * A finished turn that hands a decision back (M11, everyday-flow §5.3): the
 * summarizer's "confirm", or — before it ran — the text rule (`asks_user`).
 * It is no longer "mine": the work ended, so it shows as "정할 것" on the
 * session's line instead of in the 내 차례 count.
 */
/** The request on one line, cut for a list row (the day map's running rows). */
export const DAY_ASK_CHARS = 120;
export function askLine(ask: string | null | undefined): string {
  const line = (ask ?? '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(line);
  return chars.length > DAY_ASK_CHARS ? `${chars.slice(0, DAY_ASK_CHARS).join('')}…` : line;
}

export function handsDecisionBack(last: StatusTurn | null): boolean {
  if (!last || last.outcome !== 'done') return false;
  return last.waiting === 'confirm' || (!last.summarized_at && Number(last.asks_user) === 1);
}

/**
 * Where the session stands. A session naru is running follows the board's
 * events; otherwise (finished naru turns, terminal) it is read
 * from the transcript — question and approval waits show only while the tool
 * call is still open (§5.1).
 *
 * M11 (everyday-flow §5.3): "mine" is only an agent stopped on a question or an
 * approval. A finished turn that asks something back stays idle with
 * `waiting: 'confirm'` (the line's "정할 것"). §5.4: an idle session with a
 * pending schedule the user or Claude set is "scheduled".
 */
export function sessionStatus(
  last: StatusTurn | null,
  board: BoardSnapshot,
  now = Date.now(),
  { scheduled = false }: { scheduled?: boolean } = {},
): { status: FlowStatus; waiting: FlowWaiting } {
  const boardIsCurrent = board && (!last || Date.parse(last.started_at) <= Date.parse(board.lastActivityAt) + 60_000);
  const live = board && boardIsCurrent ? BOARD_LIVE_STATUS[board.state] : undefined;
  if (board && live) {
    const waiting: FlowWaiting = live === 'mine' ? (board.waitingKind === 'question' ? 'question' : 'approval') : null;
    return { status: live, waiting };
  }
  const idle = { status: scheduled ? 'scheduled' : 'idle', waiting: null } as const;
  if (!last) return idle;
  if (last.outcome === 'running') {
    if (last.waiting === 'question' || last.waiting === 'approval') return { status: 'mine', waiting: last.waiting };
    return now - Date.parse(last.ended_at) < RUNNING_STALE_MS ? { status: 'running', waiting: null } : idle;
  }
  if (last.outcome === 'limit') return { status: 'limit', waiting: null };
  if (handsDecisionBack(last)) return { ...idle, waiting: 'confirm' };
  return idle;
}

function parseJsonArray<T>(value: string): T[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function presentTurn(row: WorkLogRow) {
  return {
    index: row.turn_index,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    ask: row.ask,
    answer: row.answer,
    preview: row.preview,
    toolCount: row.tool_count,
    files: parseJsonArray<string>(row.files),
    commits: parseJsonArray<{ hash: string; subject: string }>(row.commits),
    outcome: row.outcome,
    waiting: row.waiting,
    asksUser: Number(row.asks_user) === 1,
    kind: row.kind,
    head: row.head,
    body: row.body,
    topicChanged: row.topic_changed === null ? null : row.topic_changed === 1,
    summarizedAt: row.summarized_at,
    anchor: row.anchor ?? null,
    links: keepPreviewLinks(parseJsonArray<string>(row.links ?? '[]'), [...DEFAULT_PREVIEW_DOMAINS, ...(readSummarizerSettings().previewDomains ?? [])]),
  };
}

/**
 * A turn's source (sec-presets: work the secretary sent counts as work the user sent). For a turn that began with a message the secretary sent,
 * `relay` carries the source, how it was passed on and the transcribed original.
 * The message that went to the session has nothing appended, so the session screen draws its small “비서가 전함” ("passed on by the secretary") mark from
 * this field. Otherwise null.
 */
function withRelays(sessionId: string, turns: WorkLogRow[]) {
  return attachSecretaryRelays(sessionId, turns);
}

function parseTopics(value: string | null | undefined): unknown[] {
  try {
    const parsed = JSON.parse(value ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function presentDigest(row: SessionDigestRow | null) {
  if (!row || row.last_turn_index < 0) return null;
  return {
    title: row.title,
    status: row.status_line,
    next: row.next,
    waiting: row.waiting,
    topics: parseTopics(row.topics),
    lastTurnIndex: row.last_turn_index,
    summarizedAt: row.summarized_at,
  };
}

/** Marked done, and nothing happened since (a newer turn brings it back). */
function isDone(sessionId: string, last: WorkLogRow | null): boolean {
  const doneAt = workLogDb.getDoneAt(sessionId);
  return Boolean(doneAt && (!last || Date.parse(doneAt) >= Date.parse(last.ended_at)));
}

function projectInfo(projectPath: string | null) {
  if (!projectPath) return { projectId: null, projectName: null };
  const project = projectsDb.getProjectPath(projectPath);
  return {
    projectId: project?.project_id ?? null,
    projectName: project?.custom_project_name || path.basename(projectPath),
  };
}

export function createFlowRouter(dependencies: FlowRouteDependencies): express.Router {
  const router = express.Router();
  const now = dependencies.now ?? Date.now;

  router.get('/day', (request, response) => {
    const range = dayRange(typeof request.query.date === 'string' ? request.query.date : undefined, now());
    if (!range) {
      response.status(400).json({ error: 'date must be YYYY-MM-DD' });
      return;
    }
    // summarize=0: a reader that must not start summaries (the hub's morning briefing, everyday-flow §5.9).
    if (dependencies.summarizer && request.query.summarize !== '0') {
      const quietBefore = new Date(now() - readSummarizerSettings().quietMinutes * 60_000).toISOString();
      dependencies.summarizer.requestQuiet(workLogDb.listUnsummarizedSessions(range.from, range.to, quietBefore, SUMMARY_REQUEST_LIMIT));
    }
    const spans = workLogDb.listSessionsBetween(range.from, range.to);
    const scheduled = sessionsWithUserSchedule(spans.map((span) => span.session_id));
    const sessions = spans.flatMap((span) => {
      const session = sessionsDb.getSessionById(span.session_id);
      if (!session) return [];
      const last = workLogDb.getLastTurn(span.session_id);
      const { status, waiting } = sessionStatus(last, dependencies.boardSnapshot(span.session_id), now(), { scheduled: scheduled.has(span.session_id) });
      const projectPath = session.project_path ?? span.project_path;
      const digest = workLogDb.getDigest(span.session_id);
      return [{
        sessionId: span.session_id,
        provider: session.provider,
        title: session.custom_name,
        archived: Number(session.isArchived) === 1,
        projectPath,
        ...projectInfo(projectPath),
        status,
        waiting,
        turnCount: span.turn_count,
        firstStartedAt: span.first_started_at,
        lastEndedAt: span.last_ended_at,
        // `ask` (2026-11-10, flow river map): a running row says what it was asked, not the reply's first words.
        latest: last ? { index: last.turn_index, head: last.head, preview: last.preview, ask: askLine(last.ask), endedAt: last.ended_at, outcome: last.outcome } : null,
        next: digest?.next ?? null,
        waitingFor: digest?.waiting ?? null,
        done: isDone(span.session_id, last),
      }];
    });
    response.json({ ...range, sessions });
  });

  router.get('/sessions/:sessionId/turns', (request, response) => {
    const sessionId = String(request.params.sessionId);
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      response.status(404).json({ error: 'Session not found' });
      return;
    }
    const limit = Math.min(Math.max(Number(request.query.limit) || 200, 1), 1000);
    const turns = workLogDb.listTurns(sessionId, limit);
    const last = turns[turns.length - 1] ?? null;
    const { status, waiting } = sessionStatus(last, dependencies.boardSnapshot(sessionId), now(), { scheduled: sessionsWithUserSchedule([sessionId]).has(sessionId) });
    const digest = workLogDb.getDigest(sessionId);
    if (dependencies.summarizer && request.query.summarize !== '0' && last && last.turn_index > (digest?.last_turn_index ?? -1)
      && now() - Date.parse(last.ended_at) > readSummarizerSettings().quietMinutes * 60_000) {
      dependencies.summarizer.requestQuiet([sessionId]);
    }
    response.json({
      sessionId,
      title: session.custom_name,
      nameSource: session.name_source,
      projectPath: session.project_path,
      ...projectInfo(session.project_path),
      status,
      waiting,
      done: isDone(sessionId, last),
      summary: presentDigest(digest),
      turns: withRelays(sessionId, turns).map(({ row, relay }) => ({ ...presentTurn(row), relay })),
    });
  });

  router.post('/sessions/:sessionId/retitle', express.json(), async (request, response) => {
    const sessionId = String(request.params.sessionId);
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      response.status(404).json({ error: 'Session not found' });
      return;
    }
    if (!dependencies.summarizer) {
      response.status(503).json({ error: 'The summarizer is not running' });
      return;
    }
    // 자동 제목으로 되돌리기 ("back to the automatic title"): the user's own name gives way to the summarizer's.
    if (request.body?.reset === true && session.name_source === 'manual') {
      sessionsDb.updateSessionCustomName(sessionId, session.custom_name ?? '', 'auto');
    }
    const result = await dependencies.summarizer.summarizeNow(sessionId, true);
    const after = sessionsDb.getSessionById(sessionId);
    response.status(result.done ? 200 : 502).json({ ...result, title: after?.custom_name ?? null, nameSource: after?.name_source ?? null });
  });

  const digestScope = (scope: unknown, projectId: unknown): DigestScope | null => {
    if (scope === 'computer') return { kind: 'computer' };
    if (scope === 'overall') return { kind: 'overall' };
    if (scope === 'topics') return { kind: 'topics' };
    if (scope !== 'project' || typeof projectId !== 'string') return null;
    const projectPath = projectsDb.getProjectPathById(projectId);
    return projectPath ? { kind: 'project', projectPath } : null;
  };

  router.get('/digest', (request, response) => {
    const range = dayRange(typeof request.query.date === 'string' ? request.query.date : undefined, now());
    const scope = digestScope(request.query.scope, request.query.projectId);
    if (!range || !scope) {
      response.status(400).json({ error: 'date must be YYYY-MM-DD and scope project (with projectId) or computer' });
      return;
    }
    if (!dependencies.digests) {
      response.status(503).json({ error: 'Day digests are not running' });
      return;
    }
    // build=0: the stored digest only, no rebuild (the morning briefing reads without model calls).
    response.json(dependencies.digests.get(scope, range, { autoBuild: request.query.build !== '0' }));
  });

  router.post('/digest/rebuild', express.json(), async (request, response) => {
    const range = dayRange(typeof request.body?.date === 'string' ? request.body.date : undefined, now());
    const scope = digestScope(request.body?.scope, request.body?.projectId);
    if (!range || !scope || !dependencies.digests) {
      response.status(400).json({ error: 'date must be YYYY-MM-DD and scope project (with projectId) or computer' });
      return;
    }
    try {
      const usage = await dependencies.digests.rebuild(scope, range);
      response.json({ ...dependencies.digests.get(scope, range, { autoBuild: false }), usage });
    } catch (error) {
      response.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.post('/sessions/:sessionId/done', express.json(), (request, response) => {
    const sessionId = String(request.params.sessionId);
    if (!sessionsDb.getSessionById(sessionId)) {
      response.status(404).json({ error: 'Session not found' });
      return;
    }
    const done = request.body?.done !== false;
    workLogDb.setDone(sessionId, done ? new Date(now()).toISOString() : null);
    response.json({ sessionId, done });
  });

  // Answering from the flow: the question / approval a session waits on, shaped for the flow.
  router.get('/sessions/:sessionId/pending', (request, response) => {
    const sessionId = String(request.params.sessionId);
    if (!sessionsDb.getSessionById(sessionId)) {
      response.status(404).json({ error: 'Session not found' });
      return;
    }
    response.json({ pending: pendingViews(dependencies.pendingApprovals?.(sessionId) ?? []) });
  });

  router.post('/sessions/:sessionId/answer', express.json(), (request, response) => {
    const sessionId = String(request.params.sessionId);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const requestId = typeof body.requestId === 'string' ? body.requestId : '';
    const entry = (dependencies.pendingApprovals?.(sessionId) ?? []).find((item) => (item as PendingEntry | null)?.requestId === requestId) as PendingEntry | undefined;
    if (!requestId || !entry || !dependencies.resolveApproval) {
      response.status(404).json({ error: 'That request is no longer waiting.' });
      return;
    }
    const result = answerDecision(entry, body);
    if ('error' in result) {
      response.status(400).json({ error: result.error });
      return;
    }
    dependencies.resolveApproval(requestId, result.decision);
    response.json({ success: true });
  });

  // A short reply to a question the last turn asked in words (정할 것): a new turn, like the chat's send.
  router.post('/sessions/:sessionId/reply', express.json(), async (request, response, next) => {
    try {
      const sessionId = String(request.params.sessionId);
      const content = typeof request.body?.content === 'string' ? request.body.content.trim() : '';
      if (!sessionsDb.getSessionById(sessionId) || !dependencies.sendReply) {
        response.status(404).json({ error: 'Session not found' });
        return;
      }
      if (!content) {
        response.status(400).json({ error: 'Write a reply first.' });
        return;
      }
      const user = (request as RequestWithUser).user;
      const userId = Number(user?.id ?? user?.userId) || null;
      // A detached turn's promise settles when the turn ends, which for a turn that asks again is
      // never: answer as soon as it is clear the turn started (a refusal comes back at once).
      const run = dependencies.sendReply({ sessionId, userId, content: content.slice(0, 20_000) });
      run.catch(() => {});
      const result = await Promise.race([run, new Promise<{ started: boolean; error: string | null }>((resolve) => { setTimeout(() => resolve({ started: true, error: null }), REPLY_SETTLE_MS).unref?.(); })]);
      response.status(result.started ? 202 : 409).json(result);
    } catch (error) {
      next(error);
    }
  });

  // The settings screen offers the gateway route only on a computer that has one.
  const withGateway = <T extends object>(settings: T): T & { gateway?: { name: string; route: string } } => {
    const gateway = dependencies.gateway?.() ?? null;
    return gateway ? { ...settings, gateway } : settings;
  };

  router.get('/settings', (_request, response) => {
    response.json(withGateway(readSummarizerSettings()));
  });

  router.put('/settings', express.json(), (request, response) => {
    response.json(withGateway(writeSummarizerSettings(request.body ?? {})));
  });

  return router;
}
