import { randomUUID } from 'node:crypto';
import { getConnection } from '@/modules/database/connection.js';

export const NARU_PAGE_COMMENTS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS page_comments (
    id TEXT PRIMARY KEY,
    project_path TEXT NOT NULL,
    session_id TEXT,
    url_pattern TEXT NOT NULL,
    selector TEXT,
    x_pct REAL,
    y_pct REAL,
    note TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    reply TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_page_comments_project_url
    ON page_comments(project_path, url_pattern, status);
`;

export type PageCommentStatus = 'open' | 'resolved';

export type PageCommentRow = {
  id: string;
  project_path: string;
  session_id: string | null;
  url_pattern: string;
  selector: string | null;
  x_pct: number | null;
  y_pct: number | null;
  note: string;
  status: PageCommentStatus;
  reply: string | null;
  created_at: string;
  updated_at: string;
};

/** Normalizes a URL to origin + pathname so query params/hashes don't break pin matching. */
export function normalizeUrlPattern(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') || parsed.origin;
  } catch {
    return rawUrl.trim().slice(0, 500);
  }
}

export const pageCommentsDb = {
  list(filter: { projectPath: string; url?: string | null; status?: PageCommentStatus | 'all' }): PageCommentRow[] {
    const db = getConnection();
    const clauses = ['project_path = ?'];
    const params: unknown[] = [filter.projectPath];
    if (filter.url) {
      clauses.push('url_pattern = ?');
      params.push(normalizeUrlPattern(filter.url));
    }
    if (filter.status && filter.status !== 'all') {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    return db
      .prepare(`SELECT * FROM page_comments WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC LIMIT 100`)
      .all(...params) as PageCommentRow[];
  },

  get(id: string): PageCommentRow | null {
    return (getConnection().prepare('SELECT * FROM page_comments WHERE id = ?').get(id) as PageCommentRow | undefined) ?? null;
  },

  create(input: {
    projectPath: string;
    sessionId?: string | null;
    url: string;
    selector?: string | null;
    xPct?: number | null;
    yPct?: number | null;
    note: string;
  }): PageCommentRow {
    const id = `pc_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const urlPattern = normalizeUrlPattern(input.url);
    getConnection()
      .prepare(
        `INSERT INTO page_comments (id, project_path, session_id, url_pattern, selector, x_pct, y_pct, note, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open')`
      )
      .run(
        id,
        input.projectPath,
        input.sessionId ?? null,
        urlPattern,
        input.selector ? input.selector.slice(0, 500) : null,
        typeof input.xPct === 'number' && Number.isFinite(input.xPct) ? input.xPct : null,
        typeof input.yPct === 'number' && Number.isFinite(input.yPct) ? input.yPct : null,
        input.note.trim().slice(0, 4000),
      );
    return this.get(id) as PageCommentRow;
  },

  update(
    id: string,
    patch: { note?: string; reply?: string | null; status?: PageCommentStatus },
  ): PageCommentRow | null {
    const current = this.get(id);
    if (!current) return null;
    const nextNote = patch.note !== undefined ? patch.note.trim().slice(0, 4000) : current.note;
    const nextReply = patch.reply !== undefined ? (patch.reply ? patch.reply.trim().slice(0, 4000) : null) : current.reply;
    const nextStatus: PageCommentStatus = patch.status === 'resolved' ? 'resolved' : patch.status === 'open' ? 'open' : current.status;
    getConnection()
      .prepare(
        `UPDATE page_comments
         SET note = ?, reply = ?, status = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(nextNote, nextReply, nextStatus, id);
    return this.get(id);
  },

  remove(id: string): boolean {
    return getConnection().prepare('DELETE FROM page_comments WHERE id = ?').run(id).changes > 0;
  },
};
