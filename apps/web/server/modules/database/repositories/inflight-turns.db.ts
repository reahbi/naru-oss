import { getConnection } from '@/modules/database/connection.js';

/** naru (M2): a Claude turn that was running; see NARU_INFLIGHT_TURNS_TABLE_SCHEMA_SQL. */
export type InflightTurnRow = {
  session_id: string;
  user_id: number;
  run_id: string;
  options: string;
  started_at: string;
};

export const inflightTurnsDb = {
  /** Records (or takes over) the running turn of a session. */
  start(input: { sessionId: string; userId: number; runId: string; options: unknown }): void {
    getConnection().prepare(
      `INSERT INTO naru_inflight_turns (session_id, user_id, run_id, options, started_at)
       VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(session_id) DO UPDATE SET user_id = excluded.user_id, run_id = excluded.run_id,
         options = excluded.options, started_at = excluded.started_at`,
    ).run(input.sessionId, input.userId, input.runId, JSON.stringify(input.options ?? {}));
  },

  /** Removes the row only if this run still owns it (a newer turn may have taken over). */
  finish(sessionId: string, runId: string): void {
    getConnection().prepare('DELETE FROM naru_inflight_turns WHERE session_id = ? AND run_id = ?').run(sessionId, runId);
  },

  /** Rows left behind by a server that stopped mid-turn; removed as they are read. */
  takeAll(): InflightTurnRow[] {
    const db = getConnection();
    return db.transaction(() => {
      const rows = db.prepare('SELECT session_id, user_id, run_id, options, started_at FROM naru_inflight_turns').all() as InflightTurnRow[];
      db.prepare('DELETE FROM naru_inflight_turns').run();
      return rows;
    })();
  },

  list(): InflightTurnRow[] {
    return getConnection().prepare('SELECT session_id, user_id, run_id, options, started_at FROM naru_inflight_turns').all() as InflightTurnRow[];
  },
};
