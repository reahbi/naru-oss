import { getConnection } from '@/modules/database/connection.js';

/**
 * naru (M17, docs/specs/side-view.md §5.1–§5.2): the side view's two tables.
 *
 * `session_tabs` — the browser tabs a session opened (or borrowed). Aside does not
 * say who opened a tab, so naru records it when it sees a tab appear across one of
 * the session's own tool calls. Only the tab id, the owner kind and when it was seen
 * are stored: never its address or title (those are the user's page data and are
 * read live when someone looks).
 *
 * `session_view` — whether the side view is open in that session, its width, which
 * tab it shows and whether it follows Claude. One row per session; a session with no
 * row has never had a screen.
 *
 * Additive: two new tables, nothing else changes.
 */
export const NARU_SIDE_VIEW_TABLES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS session_tabs (
    session_id TEXT NOT NULL,
    browser TEXT NOT NULL,
    target_id TEXT NOT NULL,
    owner TEXT NOT NULL,
    first_seen TEXT NOT NULL,
    last_active TEXT NOT NULL,
    closed_at TEXT,
    PRIMARY KEY (session_id, browser, target_id)
);
CREATE INDEX IF NOT EXISTS idx_session_tabs_session ON session_tabs(session_id, last_active);
CREATE TABLE IF NOT EXISTS session_view (
    session_id TEXT PRIMARY KEY,
    open INTEGER NOT NULL DEFAULT 0,
    width INTEGER,
    tab TEXT,
    follow INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
);
`;

/**
 * claude: opened by Claude (Aside REPL or naru Chrome tools) · agent: opened while an Aside agent ran ·
 * borrowed: a user tab Claude attached · user: a naru Chrome tab the person opened in the side view.
 */
export type SessionTabOwner = 'claude' | 'agent' | 'borrowed' | 'user';

export type SessionTabRow = {
  session_id: string;
  browser: string;
  target_id: string;
  owner: SessionTabOwner;
  first_seen: string;
  last_active: string;
  closed_at: string | null;
};

export type SessionViewRow = {
  session_id: string;
  open: number;
  width: number | null;
  tab: string | null;
  follow: number;
  updated_at: string;
};

export const sideViewDb = {
  /** Records a tab for a session; an existing row keeps its owner and first sighting but counts as active again. */
  upsertTab(row: { sessionId: string; browser: string; targetId: string; owner: SessionTabOwner; at: string }): void {
    getConnection().prepare(
      `INSERT INTO session_tabs (session_id, browser, target_id, owner, first_seen, last_active, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT(session_id, browser, target_id) DO UPDATE SET last_active = excluded.last_active, closed_at = NULL`,
    ).run(row.sessionId, row.browser, row.targetId, row.owner, row.at, row.at);
  },

  touchTab(sessionId: string, browser: string, targetId: string, at: string): void {
    getConnection().prepare('UPDATE session_tabs SET last_active = ? WHERE session_id = ? AND browser = ? AND target_id = ?')
      .run(at, sessionId, browser, targetId);
  },

  closeTab(sessionId: string, browser: string, targetId: string, at: string): void {
    getConnection().prepare('UPDATE session_tabs SET closed_at = ? WHERE session_id = ? AND browser = ? AND target_id = ? AND closed_at IS NULL')
      .run(at, sessionId, browser, targetId);
  },

  /** Another session already holds this tab (open row): a tab seen appearing during this session's call is then not its own. */
  claimedElsewhere(sessionId: string, browser: string, targetId: string): boolean {
    return Boolean(getConnection().prepare('SELECT 1 FROM session_tabs WHERE session_id != ? AND browser = ? AND target_id = ? AND closed_at IS NULL LIMIT 1')
      .get(sessionId, browser, targetId));
  },

  /** The tab is surely this session's (Aside named its address): other sessions that took it by timing let go. */
  releaseElsewhere(sessionId: string, browser: string, targetId: string): void {
    getConnection().prepare('DELETE FROM session_tabs WHERE session_id != ? AND browser = ? AND target_id = ?').run(sessionId, browser, targetId);
  },

  /** Newest activity first. */
  listTabs(sessionId: string): SessionTabRow[] {
    return getConnection().prepare('SELECT * FROM session_tabs WHERE session_id = ? ORDER BY last_active DESC').all(sessionId) as SessionTabRow[];
  },

  getView(sessionId: string): SessionViewRow | null {
    return (getConnection().prepare('SELECT * FROM session_view WHERE session_id = ?').get(sessionId) as SessionViewRow | undefined) ?? null;
  },

  saveView(sessionId: string, view: { open: boolean; width: number | null; tab: string | null; follow: boolean }, at: string): void {
    getConnection().prepare(
      `INSERT INTO session_view (session_id, open, width, tab, follow, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET open = excluded.open, width = excluded.width, tab = excluded.tab, follow = excluded.follow, updated_at = excluded.updated_at`,
    ).run(sessionId, view.open ? 1 : 0, view.width, view.tab, view.follow ? 1 : 0, at);
  },
};
