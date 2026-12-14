import { getConnection } from '@/modules/database/connection.js';

/** naru (M4): a work card row; `data` is the card body as JSON. */
export type BoardCardRow = {
  session_id: string;
  project_path: string | null;
  state: string;
  data: string;
  last_activity_at: string;
  created_at: string;
};

export type BoardTransitionRow = {
  id: number;
  session_id: string;
  from_state: string | null;
  to_state: string;
  cause: string | null;
  at: string;
};

export const boardDb = {
  getCard(sessionId: string): BoardCardRow | null {
    return (getConnection().prepare('SELECT * FROM board_cards WHERE session_id = ?').get(sessionId) as BoardCardRow | undefined) ?? null;
  },

  saveCard(row: BoardCardRow): void {
    getConnection().prepare(`
      INSERT INTO board_cards (session_id, project_path, state, data, last_activity_at, created_at)
      VALUES (@session_id, @project_path, @state, @data, @last_activity_at, @created_at)
      ON CONFLICT(session_id) DO UPDATE SET project_path = excluded.project_path, state = excluded.state,
        data = excluded.data, last_activity_at = excluded.last_activity_at
    `).run(row);
  },

  listCards(projectPath?: string | null, options?: { recentSinceIso?: string | null }): BoardCardRow[] {
    const db = getConnection();
    const cutoff = options?.recentSinceIso ?? null;
    if (projectPath && cutoff) {
      return db.prepare(
        "SELECT * FROM board_cards WHERE project_path = ? AND (state != 'done' OR last_activity_at >= ?)",
      ).all(projectPath, cutoff) as BoardCardRow[];
    }
    if (cutoff) {
      return db.prepare(
        "SELECT * FROM board_cards WHERE state != 'done' OR last_activity_at >= ?",
      ).all(cutoff) as BoardCardRow[];
    }
    return (projectPath
      ? db.prepare('SELECT * FROM board_cards WHERE project_path = ?').all(projectPath)
      : db.prepare('SELECT * FROM board_cards').all()) as BoardCardRow[];
  },

  recordTransition(sessionId: string, fromState: string | null, toState: string, cause: string, at: string): void {
    getConnection().prepare('INSERT INTO board_transitions (session_id, from_state, to_state, cause, at) VALUES (?, ?, ?, ?, ?)')
      .run(sessionId, fromState, toState, cause, at);
  },

  listTransitions(sessionId: string): BoardTransitionRow[] {
    return getConnection().prepare('SELECT * FROM board_transitions WHERE session_id = ? ORDER BY id').all(sessionId) as BoardTransitionRow[];
  },

  deleteCard(sessionId: string): void {
    getConnection().prepare('DELETE FROM board_cards WHERE session_id = ?').run(sessionId);
  },
};
