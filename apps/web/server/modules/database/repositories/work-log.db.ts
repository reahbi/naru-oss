import { getConnection } from '@/modules/database/connection.js';

/**
 * naru (2026-11-04; requirement: NARU SCRATCH sessions are not meaningful work, so they stay out of the flow):
 * `naru-scratch` (and the `naru-scratch2`… the e2e scripts make for a while) is
 * where naru's own tests run real turns on every computer. Its sessions are
 * not work, so the flow (map, day digests, morning briefing) and its summaries
 * leave them out. The turns stay in the work log; the sidebar still opens them.
 */
export function isTestProjectPath(projectPath: string | null | undefined): boolean {
  if (!projectPath) return false;
  const name = projectPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
  return /^naru-scratch/i.test(name);
}

/** naru (M10, docs/specs/flow.md §5.1): one turn of one session. `files`/`commits` are JSON arrays. */
export type WorkLogRow = {
  session_id: string;
  turn_index: number;
  project_path: string | null;
  started_at: string;
  ended_at: string;
  ask: string;
  answer: string;
  preview: string;
  tool_count: number;
  files: string;
  commits: string;
  outcome: string;
  waiting: string | null;
  asks_user: number;
  kind: string | null;
  head: string | null;
  body: string | null;
  topic_changed: number | null;
  summarized_at: string | null;
  /** M11 §5.7: the transcript uuid of the prompt that opened the turn (the chat's `transcriptAnchorId`). */
  anchor: string | null;
  /** M11 §5.8: JSON array of the turn's deploy/preview addresses. */
  links: string;
  /**
   * flow-risky: the last reply's last 600 characters when
   * `answer` (the longest reply, clipped at 600) does not already hold it — "main에 합칠까요?" ("merge into main?") usually sits at the end.
   */
  answer_tail?: string | null;
  /** flow-risky: the turn ended asking the user for a hard-to-undo decision (merge · push · deploy · delete), by the text rule. */
  risky?: number;
  /** flow-risky (shadow): the summarizer's own call on the same question; null until summarized. Nothing reads it yet. */
  risky_model?: number | null;
};

/** The columns the transcript parser owns; the summarizer's columns are left alone on re-parse. */
export type WorkLogTurnInput = Pick<WorkLogRow,
  'session_id' | 'turn_index' | 'project_path' | 'started_at' | 'ended_at' | 'ask' | 'answer' | 'preview'
  | 'tool_count' | 'files' | 'commits' | 'outcome' | 'waiting' | 'asks_user'>
  & Partial<Pick<WorkLogRow, 'anchor' | 'links' | 'answer_tail' | 'risky'>>;

/** Where a transcript's last parsed turn starts (bytes) and that turn's index. */
export type WorkLogFileRow = {
  jsonl_path: string;
  session_id: string;
  turn_offset: number;
  turn_index: number;
  size: number;
  updated_at: string;
};

/** naru (M10 §5.2): the summarizer's view of one session. `topics` is a JSON array. */
export type SessionDigestRow = {
  session_id: string;
  title: string | null;
  status_line: string | null;
  next: string | null;
  waiting: string | null;
  topics: string;
  last_turn_index: number;
  topic_change_streak: number;
  summarized_at: string | null;
  attempts: number;
  last_error: string | null;
  last_usage: string | null;
  /** M15 (deck.md §6.1.1): the deck strip's title (≤14 chars) and line (≤36 chars). */
  deck_head?: string | null;
  deck_line?: string | null;
};

/** naru (M10 §5.3): one day's digest of a project ('project:<path>') or of this computer ('computer'). */
export type DayDigestRow = {
  scope: string;
  date: string;
  data: string;
  input_marker: string;
  made_at: string;
  usage: string | null;
};

/** What one summary writes onto its turns. */
export type TurnSummaryInput = { turn_index: number; kind: string; head: string; body: string; topic_changed: boolean };

/** naru (M11, everyday-flow §5.2): the columns a list line needs of a session's newest turn. */
export type WorkLogLineRow = Pick<WorkLogRow,
  'session_id' | 'turn_index' | 'started_at' | 'ended_at' | 'ask' | 'preview' | 'outcome' | 'waiting' | 'asks_user' | 'summarized_at'> & {
  /** The answer's last 400 characters: before a summary, "정할 것" ("to decide") is the paragraph the turn ended asking. */
  answer_tail?: string | null;
};

/** naru (M11 §5.2): the summarizer's two lines a list line can use. */
export type SessionDigestLineRow = Pick<SessionDigestRow, 'session_id' | 'status_line' | 'waiting' | 'last_turn_index'>;

/** A session with turns in a time window, for the flow map (§8.10). */
export type WorkLogSessionSpan = {
  session_id: string;
  project_path: string | null;
  turn_count: number;
  first_started_at: string;
  last_ended_at: string;
};

export const workLogDb = {
  /** Writes parsed turns and the file's new position in one transaction. */
  saveParsedTurns(turns: WorkLogTurnInput[], file: WorkLogFileRow): void {
    const db = getConnection();
    const upsert = db.prepare(`
      INSERT INTO work_log (session_id, turn_index, project_path, started_at, ended_at, ask, answer, preview,
        tool_count, files, commits, outcome, waiting, asks_user, anchor, links, answer_tail, risky)
      VALUES (@session_id, @turn_index, @project_path, @started_at, @ended_at, @ask, @answer, @preview,
        @tool_count, @files, @commits, @outcome, @waiting, @asks_user, @anchor, @links, @answer_tail, @risky)
      ON CONFLICT(session_id, turn_index) DO UPDATE SET project_path = excluded.project_path,
        started_at = excluded.started_at, ended_at = excluded.ended_at, ask = excluded.ask, answer = excluded.answer,
        preview = excluded.preview, tool_count = excluded.tool_count, files = excluded.files,
        commits = excluded.commits, outcome = excluded.outcome, asks_user = excluded.asks_user,
        anchor = excluded.anchor, links = excluded.links, answer_tail = excluded.answer_tail, risky = excluded.risky,
        -- a 'confirm' wait is the summarizer's; the parser only knows question/approval
        waiting = CASE WHEN excluded.waiting IS NULL AND work_log.waiting = 'confirm' AND work_log.ended_at = excluded.ended_at THEN work_log.waiting ELSE excluded.waiting END
    `);
    const saveFile = db.prepare(`
      INSERT INTO work_log_files (jsonl_path, session_id, turn_offset, turn_index, size, updated_at)
      VALUES (@jsonl_path, @session_id, @turn_offset, @turn_index, @size, @updated_at)
      ON CONFLICT(jsonl_path) DO UPDATE SET session_id = excluded.session_id, turn_offset = excluded.turn_offset,
        turn_index = excluded.turn_index, size = excluded.size, updated_at = excluded.updated_at
    `);
    db.transaction(() => {
      for (const turn of turns) upsert.run({ anchor: null, links: '[]', answer_tail: null, risky: 0, ...turn });
      saveFile.run(file);
    })();
  },

  getFile(jsonlPath: string): WorkLogFileRow | null {
    return (getConnection().prepare('SELECT * FROM work_log_files WHERE jsonl_path = ?').get(jsonlPath) as WorkLogFileRow | undefined) ?? null;
  },

  /**
   * M11 §5.7: records naru's Stop and marks the turn it fell in (the newest
   * that started by then) stopped. The row stays: a later re-parse of that
   * turn reads it back (`listStops`). An error or limit outcome is kept.
   */
  recordStop(sessionId: string, stoppedAt: string): boolean {
    const db = getConnection();
    let changed = false;
    db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO work_log_stops (session_id, stopped_at) VALUES (?, ?)').run(sessionId, stoppedAt);
      changed = db.prepare(`
        UPDATE work_log SET outcome = 'stopped', waiting = NULL, asks_user = 0
        WHERE session_id = ? AND outcome IN ('running', 'done')
          AND turn_index = (SELECT MAX(turn_index) FROM work_log WHERE session_id = ? AND started_at <= ?)
      `).run(sessionId, sessionId, stoppedAt).changes > 0;
    })();
    return changed;
  },

  /** The stops of a session at or after `since`, oldest first. */
  listStops(sessionId: string, since: string): string[] {
    return (getConnection().prepare('SELECT stopped_at FROM work_log_stops WHERE session_id = ? AND stopped_at >= ? ORDER BY stopped_at')
      .all(sessionId, since) as Array<{ stopped_at: string }>).map((row) => row.stopped_at);
  },

  /** Forgets a transcript and its session's turns (the file shrank: rewritten, so it is read again from the start). */
  resetSession(sessionId: string, jsonlPath: string): void {
    const db = getConnection();
    db.transaction(() => {
      db.prepare('DELETE FROM work_log WHERE session_id = ?').run(sessionId);
      db.prepare('DELETE FROM session_digest WHERE session_id = ?').run(sessionId);
      db.prepare('DELETE FROM work_log_files WHERE jsonl_path = ?').run(jsonlPath);
    })();
  },

  listTurns(sessionId: string, limit = 500): WorkLogRow[] {
    return getConnection().prepare(`
      SELECT * FROM (SELECT * FROM work_log WHERE session_id = ? ORDER BY turn_index DESC LIMIT ?) ORDER BY turn_index
    `).all(sessionId, limit) as WorkLogRow[];
  },

  getLastTurn(sessionId: string): WorkLogRow | null {
    return (getConnection().prepare('SELECT * FROM work_log WHERE session_id = ? ORDER BY turn_index DESC LIMIT 1').get(sessionId) as WorkLogRow | undefined) ?? null;
  },

  /**
   * naru (M11 §5.2): the newest turn of each session, in one query for a whole
   * list (the sidebar asks for hundreds). `ask` is cut: the line uses 40 chars.
   */
  listLastTurns(sessionIds: string[]): WorkLogLineRow[] {
    if (sessionIds.length === 0) return [];
    return getConnection().prepare(`
      SELECT w.session_id, w.turn_index, w.started_at, w.ended_at, substr(w.ask, 1, 200) AS ask, w.preview, substr(w.answer, -400) AS answer_tail,
        w.outcome, w.waiting, w.asks_user, w.summarized_at
      FROM json_each(?) j
      JOIN work_log w ON w.session_id = j.value
        AND w.turn_index = (SELECT MAX(x.turn_index) FROM work_log x WHERE x.session_id = j.value)
    `).all(JSON.stringify(sessionIds)) as WorkLogLineRow[];
  },

  /** naru (M11 §5.2): the summarizer's status line and waiting text of each session that has one. */
  listDigestLines(sessionIds: string[]): SessionDigestLineRow[] {
    if (sessionIds.length === 0) return [];
    return getConnection().prepare(`
      SELECT d.session_id, d.status_line, d.waiting, d.last_turn_index
      FROM json_each(?) j JOIN session_digest d ON d.session_id = j.value
      WHERE d.last_turn_index >= 0
    `).all(JSON.stringify(sessionIds)) as SessionDigestLineRow[];
  },

  /** Sessions with at least one turn overlapping [from, to). */
  listSessionsBetween(from: string, to: string): WorkLogSessionSpan[] {
    return (getConnection().prepare(`
      SELECT session_id, MAX(project_path) AS project_path, COUNT(*) AS turn_count,
        MIN(started_at) AS first_started_at, MAX(ended_at) AS last_ended_at
      FROM work_log
      WHERE started_at < ? AND ended_at >= ?
      GROUP BY session_id
      ORDER BY last_ended_at DESC
    `).all(to, from) as WorkLogSessionSpan[]).filter((span) => !isTestProjectPath(span.project_path));
  },

  /** Turns after `afterIndex` (oldest first), the summarizer's input. */
  listTurnsAfter(sessionId: string, afterIndex: number, limit = 40): WorkLogRow[] {
    return getConnection().prepare(`
      SELECT * FROM (SELECT * FROM work_log WHERE session_id = ? AND turn_index > ? ORDER BY turn_index DESC LIMIT ?) ORDER BY turn_index
    `).all(sessionId, afterIndex, limit) as WorkLogRow[];
  },

  getDigest(sessionId: string): SessionDigestRow | null {
    return (getConnection().prepare('SELECT * FROM session_digest WHERE session_id = ?').get(sessionId) as SessionDigestRow | undefined) ?? null;
  },

  /** flow-risky (shadow): the summarizer's call on whether the turn ended asking a hard-to-undo decision. */
  setRiskyModel(sessionId: string, turnIndex: number, risky: boolean): void {
    getConnection().prepare('UPDATE work_log SET risky_model = ? WHERE session_id = ? AND turn_index = ?').run(risky ? 1 : 0, sessionId, turnIndex);
  },

  /** Writes one summary: the turns' lines and the session's digest, together. */
  saveSummary(sessionId: string, turns: TurnSummaryInput[], digest: SessionDigestRow, confirmTurn: number | null): void {
    const db = getConnection();
    const at = digest.summarized_at;
    const setTurn = db.prepare(`
      UPDATE work_log SET kind = @kind, head = @head, body = @body, topic_changed = @topic_changed, summarized_at = @at
      WHERE session_id = @session_id AND turn_index = @turn_index
    `);
    const upsertDigest = db.prepare(`
      INSERT INTO session_digest (session_id, title, status_line, next, waiting, topics, last_turn_index, topic_change_streak,
        summarized_at, attempts, last_error, last_usage, deck_head, deck_line)
      VALUES (@session_id, @title, @status_line, @next, @waiting, @topics, @last_turn_index, @topic_change_streak,
        @summarized_at, @attempts, @last_error, @last_usage, @deck_head, @deck_line)
      ON CONFLICT(session_id) DO UPDATE SET title = excluded.title, status_line = excluded.status_line, next = excluded.next,
        waiting = excluded.waiting, topics = excluded.topics, last_turn_index = excluded.last_turn_index,
        topic_change_streak = excluded.topic_change_streak, summarized_at = excluded.summarized_at,
        attempts = excluded.attempts, last_error = excluded.last_error, last_usage = excluded.last_usage,
        deck_head = excluded.deck_head, deck_line = excluded.deck_line
    `);
    db.transaction(() => {
      for (const turn of turns) {
        setTurn.run({ ...turn, topic_changed: turn.topic_changed ? 1 : 0, at, session_id: sessionId });
      }
      // "Needs your confirmation" sits on the last turn; older ones lose it.
      db.prepare("UPDATE work_log SET waiting = NULL WHERE session_id = ? AND waiting = 'confirm'").run(sessionId);
      if (confirmTurn !== null) {
        db.prepare("UPDATE work_log SET waiting = 'confirm' WHERE session_id = ? AND turn_index = ? AND waiting IS NULL").run(sessionId, confirmTurn);
      }
      upsertDigest.run({ deck_head: null, deck_line: null, ...digest });
    })();
  },

  /** Records a failed attempt; the turns keep their free preview. */
  recordSummaryFailure(sessionId: string, error: string): void {
    getConnection().prepare(`
      INSERT INTO session_digest (session_id, attempts, last_error) VALUES (?, 1, ?)
      ON CONFLICT(session_id) DO UPDATE SET attempts = session_digest.attempts + 1, last_error = excluded.last_error
    `).run(sessionId, error.slice(0, 500));
  },

  /** When the user marked the session done in the flow view (it shows again after a newer turn). */
  getDoneAt(sessionId: string): string | null {
    return (getConnection().prepare('SELECT done_at FROM flow_done WHERE session_id = ?').get(sessionId) as { done_at: string } | undefined)?.done_at ?? null;
  },

  setDone(sessionId: string, doneAt: string | null): void {
    const db = getConnection();
    if (doneAt) db.prepare('INSERT INTO flow_done (session_id, done_at) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET done_at = excluded.done_at').run(sessionId, doneAt);
    else db.prepare('DELETE FROM flow_done WHERE session_id = ?').run(sessionId);
  },

  getDayDigest(scope: string, date: string): DayDigestRow | null {
    return (getConnection().prepare('SELECT * FROM day_digest WHERE scope = ? AND date = ?').get(scope, date) as DayDigestRow | undefined) ?? null;
  },

  saveDayDigest(row: DayDigestRow): void {
    getConnection().prepare(`
      INSERT INTO day_digest (scope, date, data, input_marker, made_at, usage) VALUES (@scope, @date, @data, @input_marker, @made_at, @usage)
      ON CONFLICT(scope, date) DO UPDATE SET data = excluded.data, input_marker = excluded.input_marker, made_at = excluded.made_at, usage = excluded.usage
    `).run(row);
  },

  /** Turns of one session inside [from, to), oldest first. */
  listTurnsBetween(sessionId: string, from: string, to: string): WorkLogRow[] {
    return getConnection().prepare(`
      SELECT * FROM work_log WHERE session_id = ? AND started_at < ? AND ended_at >= ? ORDER BY turn_index
    `).all(sessionId, to, from) as WorkLogRow[];
  },

  /** Sessions of [from, to) whose newest turn has no summary yet and ended before `quietBefore`. */
  listUnsummarizedSessions(from: string, to: string, quietBefore: string, limit: number): string[] {
    return (getConnection().prepare(`
      SELECT w.session_id, MAX(w.project_path) AS project_path FROM work_log w
      WHERE w.started_at < ? AND w.ended_at >= ?
      GROUP BY w.session_id
      HAVING MAX(w.ended_at) < ? AND MAX(w.turn_index) > COALESCE((SELECT d.last_turn_index FROM session_digest d WHERE d.session_id = w.session_id), -1)
      ORDER BY MAX(w.ended_at) DESC
    `).all(to, from, quietBefore) as Array<{ session_id: string; project_path: string | null }>)
      .filter((row) => !isTestProjectPath(row.project_path))
      .slice(0, limit)
      .map((row) => row.session_id);
  },

  /**
   * Drops turns that ended before `before` and everything of sessions that no
   * longer exist (deleted for good). Returns the number of turns removed.
   */
  prune(before: string): number {
    const db = getConnection();
    let removed = 0;
    db.transaction(() => {
      removed += db.prepare('DELETE FROM work_log WHERE ended_at < ?').run(before).changes;
      removed += db.prepare('DELETE FROM work_log WHERE session_id NOT IN (SELECT session_id FROM sessions)').run().changes;
      db.prepare('DELETE FROM work_log_stops WHERE stopped_at < ? OR session_id NOT IN (SELECT session_id FROM sessions)').run(before);
      db.prepare('DELETE FROM work_log_files WHERE session_id NOT IN (SELECT session_id FROM sessions)').run();
      db.prepare('DELETE FROM session_digest WHERE session_id NOT IN (SELECT session_id FROM sessions)').run();
      db.prepare('DELETE FROM flow_done WHERE session_id NOT IN (SELECT session_id FROM sessions)').run();
    })();
    return removed;
  },
};
