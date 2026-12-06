import { getConnection } from '@/modules/database/connection.js';

/**
 * naru (M13, docs/specs/browser-login.md §6.4): a login Claude handed to the
 * user — one row per `request_browser_login` call. It holds where (computer,
 * browser, tab), what (site, why, what was tried) and how it ended. Nothing the
 * user types is ever stored here. Additive: a new table, nothing else changes.
 */
export const NARU_BROWSER_HANDOFFS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS browser_handoffs (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    user_id INTEGER,
    machine TEXT NOT NULL,
    browser TEXT NOT NULL,
    tab TEXT,
    site TEXT NOT NULL,
    why TEXT NOT NULL,
    tried TEXT,
    reason TEXT,
    run_options TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'waiting',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_browser_handoffs_session ON browser_handoffs(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_browser_handoffs_status ON browser_handoffs(status, expires_at);
`;

export type BrowserHandoffStatus = 'waiting' | 'user' | 'done' | 'failed' | 'expired' | 'cancelled';

export type BrowserHandoffRow = {
  id: string;
  session_id: string;
  user_id: number | null;
  machine: string;
  browser: string;
  tab: string | null;
  site: string;
  why: string;
  tried: string | null;
  reason: string | null;
  run_options: string;
  status: BrowserHandoffStatus;
  created_at: string;
  updated_at: string;
  expires_at: string;
  finished_at: string | null;
};

export const browserHandoffsDb = {
  insert(row: BrowserHandoffRow): void {
    getConnection().prepare(
      `INSERT INTO browser_handoffs (id, session_id, user_id, machine, browser, tab, site, why, tried, reason, run_options, status, created_at, updated_at, expires_at, finished_at)
       VALUES (@id, @session_id, @user_id, @machine, @browser, @tab, @site, @why, @tried, @reason, @run_options, @status, @created_at, @updated_at, @expires_at, @finished_at)`,
    ).run(row);
  },

  get(id: string): BrowserHandoffRow | null {
    return (getConnection().prepare('SELECT * FROM browser_handoffs WHERE id = ?').get(id) as BrowserHandoffRow | undefined) ?? null;
  },

  listForSession(sessionId: string, limit = 20): BrowserHandoffRow[] {
    return getConnection().prepare(
      'SELECT * FROM browser_handoffs WHERE session_id = ? ORDER BY created_at DESC LIMIT ?',
    ).all(sessionId, limit) as BrowserHandoffRow[];
  },

  listOpen(): BrowserHandoffRow[] {
    return getConnection().prepare(
      "SELECT * FROM browser_handoffs WHERE status IN ('waiting', 'user') ORDER BY created_at DESC",
    ).all() as BrowserHandoffRow[];
  },

  /**
   * Moves a row from one of `from` to `to`; false when it was not in one of them
   * (someone else finished it first). The check and the write are one statement.
   */
  transition(id: string, from: BrowserHandoffStatus[], to: BrowserHandoffStatus, at: string, extra: { expiresAt?: string; finished?: boolean } = {}): boolean {
    const placeholders = from.map(() => '?').join(', ');
    const result = getConnection().prepare(
      `UPDATE browser_handoffs
       SET status = ?, updated_at = ?,
           expires_at = COALESCE(?, expires_at),
           finished_at = CASE WHEN ? THEN ? ELSE finished_at END
       WHERE id = ? AND status IN (${placeholders})`,
    ).run(to, at, extra.expiresAt ?? null, extra.finished ? 1 : 0, at, id, ...from);
    return result.changes > 0;
  },

  /** Waiting rows whose time ran out. A row the user is driving right now does not expire under them. */
  listExpired(now: string): BrowserHandoffRow[] {
    return getConnection().prepare(
      "SELECT * FROM browser_handoffs WHERE status = 'waiting' AND expires_at <= ?",
    ).all(now) as BrowserHandoffRow[];
  },
};
