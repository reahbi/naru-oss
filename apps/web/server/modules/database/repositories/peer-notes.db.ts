import { getConnection } from '@/modules/database/connection.js';
import { registeredProjectClause } from '@/modules/database/repositories/projects.db.js';

/**
 * naru (docs/specs/claude-tools.md §2.3): notes Claude sessions leave each other.
 *
 * `naru_peer_names`: the name and socket Claude Code gave a naru session's CLI
 * process (its `~/.claude/sessions/<pid>.json`), kept after the process is gone.
 * Claude learns peers by those names, so a reply to a conversation that has
 * gone to rest still names its last process; this is how naru finds it.
 *
 * `naru_peer_notes`: a `SendMessage` naru took over because the conversation
 * it was for was resting. It is handed to that conversation's next turn and
 * then marked delivered. Additive: two new tables (migrations.ts).
 */
export const NARU_PEER_NOTES_TABLES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS naru_peer_names (
    name TEXT PRIMARY KEY,
    socket_path TEXT,
    provider_session_id TEXT NOT NULL,
    seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_naru_peer_names_socket ON naru_peer_names(socket_path);
CREATE TABLE IF NOT EXISTS naru_peer_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_session_id TEXT NOT NULL,
    -- 'note' (kept for the next turn) or 'work' (started a turn there; kept for the hand-off depth).
    kind TEXT NOT NULL DEFAULT 'note',
    from_session_id TEXT,
    from_label TEXT NOT NULL,
    summary TEXT,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL,
    delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_naru_peer_notes_target ON naru_peer_notes(target_session_id, delivered_at);
`;

export type PeerNoteRow = {
  id: number;
  target_session_id: string;
  kind: 'note' | 'work';
  from_session_id: string | null;
  from_label: string;
  summary: string | null;
  message: string;
  created_at: string;
  delivered_at: string | null;
};

/** Notes kept for a resting conversation that never runs again are dropped after this. */
export const PEER_NOTE_TTL_DAYS = 7;
/** At most this many undelivered notes per conversation; the oldest go first. */
export const PEER_NOTE_MAX_PENDING = 20;

const iso = (date: Date) => date.toISOString();

export const peerNotesDb = {
  rememberName(input: { name: string; socketPath: string | null; providerSessionId: string; seenAt?: Date }): void {
    getConnection().prepare(
      `INSERT INTO naru_peer_names (name, socket_path, provider_session_id, seen_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET socket_path = excluded.socket_path,
         provider_session_id = excluded.provider_session_id, seen_at = excluded.seen_at`,
    ).run(input.name, input.socketPath, input.providerSessionId, iso(input.seenAt ?? new Date()));
  },

  /** The provider session a remembered name or socket path last belonged to. */
  providerSessionFor(nameOrSocket: string): string | null {
    const row = getConnection().prepare(
      `SELECT provider_session_id FROM naru_peer_names WHERE name = ? OR socket_path = ?
       ORDER BY seen_at DESC LIMIT 1`,
    ).get(nameOrSocket, nameOrSocket) as { provider_session_id: string } | undefined;
    return row?.provider_session_id ?? null;
  },

  addNote(input: { targetSessionId: string; fromSessionId: string | null; fromLabel: string; summary: string | null; message: string; kind?: 'note' | 'work'; now?: Date }): number {
    const db = getConnection();
    const at = iso(input.now ?? new Date());
    const kind = input.kind ?? 'note';
    return db.transaction(() => {
      const result = db.prepare(
        `INSERT INTO naru_peer_notes (target_session_id, kind, from_session_id, from_label, summary, message, created_at, delivered_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(input.targetSessionId, kind, input.fromSessionId, input.fromLabel, input.summary, input.message, at, kind === 'work' ? at : null);
      db.prepare(
        `DELETE FROM naru_peer_notes WHERE target_session_id = ? AND delivered_at IS NULL AND id NOT IN (
           SELECT id FROM naru_peer_notes WHERE target_session_id = ? AND delivered_at IS NULL ORDER BY id DESC LIMIT ?)`,
      ).run(input.targetSessionId, input.targetSessionId, PEER_NOTE_MAX_PENDING);
      return Number(result.lastInsertRowid);
    })();
  },

  /** Notes one conversation sent another since `since` (the round-trip limit). */
  countSent(fromSessionId: string, targetSessionId: string, since: Date): number {
    const row = getConnection().prepare(
      `SELECT COUNT(*) AS count FROM naru_peer_notes WHERE from_session_id = ? AND target_session_id = ? AND created_at >= ?`,
    ).get(fromSessionId, targetSessionId, iso(since)) as { count: number };
    return Number(row.count);
  },

  pendingFor(targetSessionId: string): PeerNoteRow[] {
    return getConnection().prepare(
      `SELECT * FROM naru_peer_notes WHERE target_session_id = ? AND kind = 'note' AND delivered_at IS NULL ORDER BY id`,
    ).all(targetSessionId) as PeerNoteRow[];
  },

  /** naru-turn (T4): marks notes read once the turn that carried them got going. */
  markDelivered(ids: number[], now: Date = new Date()): void {
    if (!ids.length) return;
    getConnection().prepare(`UPDATE naru_peer_notes SET delivered_at = ? WHERE id IN (${ids.map(() => '?').join(',')}) AND delivered_at IS NULL`)
      .run(iso(now), ...ids);
  },

  /**
   * How many hand-offs led to this conversation: 0 if nobody handed it work in
   * the last day, 1 if a conversation did, 2 if that one had been handed it too…
   */
  handOffDepth(sessionId: string, since: Date, cap = 5): number {
    const db = getConnection();
    const find = db.prepare(
      `SELECT from_session_id FROM naru_peer_notes WHERE target_session_id = ? AND kind = 'work' AND created_at >= ?
       ORDER BY id DESC LIMIT 1`,
    );
    let depth = 0;
    let current: string | null = sessionId;
    const seen = new Set<string>();
    while (current && depth < cap && !seen.has(current)) {
      seen.add(current);
      const row = find.get(current, iso(since)) as { from_session_id: string | null } | undefined;
      if (!row) break;
      depth += 1;
      current = row.from_session_id;
    }
    return depth;
  },

  /** The undelivered notes for a conversation, marked delivered as they are read. */
  takePending(targetSessionId: string, now: Date = new Date()): PeerNoteRow[] {
    const db = getConnection();
    return db.transaction(() => {
      const rows = db.prepare(
        `SELECT * FROM naru_peer_notes WHERE target_session_id = ? AND kind = 'note' AND delivered_at IS NULL ORDER BY id`,
      ).all(targetSessionId) as PeerNoteRow[];
      if (rows.length) {
        db.prepare(`UPDATE naru_peer_notes SET delivered_at = ? WHERE target_session_id = ? AND kind = 'note' AND delivered_at IS NULL`)
          .run(iso(now), targetSessionId);
      }
      return rows;
    })();
  },

  /** App session ids that start with `prefix` (the short id naru shows as `naru:<id>`). */
  sessionIdsWithPrefix(prefix: string): string[] {
    if (!/^[0-9a-zA-Z-]{4,}$/.test(prefix)) return [];
    return (getConnection().prepare(
      `SELECT session_id FROM sessions WHERE session_id LIKE ? AND provider = 'claude' AND subagent_parent_session_id IS NULL LIMIT 2`,
    ).all(`${prefix}%`) as { session_id: string }[]).map((row) => row.session_id);
  },

  /** Recent Claude sessions of registered projects, newest first — what `ListAgents` is told about. */
  recentClaudeSessions(limit: number, anyProvider = false): Array<{ session_id: string; provider_session_id: string | null; project_path: string | null; custom_name: string | null; updated_at: string | null; provider?: string }> {
    // naru-kit: the Codex · Gemini conversation tool lists every AI's conversations (anyProvider).
    return getConnection().prepare(
      `SELECT sessions.session_id, sessions.provider_session_id, sessions.project_path, sessions.custom_name, sessions.provider,
              COALESCE(sessions.updated_at, sessions.created_at) AS updated_at
       FROM sessions LEFT JOIN projects ON projects.project_path = sessions.project_path
       WHERE (sessions.provider = 'claude' OR ${anyProvider ? 1 : 0} = 1) AND sessions.isArchived = 0 AND sessions.provider_session_id IS NOT NULL AND sessions.subagent_parent_session_id IS NULL
         AND (projects.isArchived IS NULL OR projects.isArchived = 0) AND ${registeredProjectClause('projects')}
       ORDER BY julianday(COALESCE(sessions.updated_at, sessions.created_at)) DESC LIMIT ?`,
    ).all(limit) as any[];
  },

  /** A registered, unarchived project by its path, folder name or display name (for `naru:new/<project>`). */
  registeredProjectPath(nameOrPath: string): string | null {
    const wanted = nameOrPath.trim().replace(/[\\/]+$/, '');
    if (!wanted) return null;
    const rows = getConnection().prepare(
      `SELECT project_path, custom_project_name FROM projects WHERE isArchived = 0 AND ${registeredProjectClause('projects')}`,
    ).all() as { project_path: string; custom_project_name: string | null }[];
    const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
    const match = rows.find((row) => row.project_path === wanted)
      ?? rows.find((row) => row.custom_project_name === wanted)
      ?? rows.filter((row) => base(row.project_path) === wanted).sort((a, b) => a.project_path.length - b.project_path.length)[0];
    return match?.project_path ?? null;
  },

  /** Drops notes and remembered names older than the TTL. */
  prune(now: Date = new Date()): void {
    const cutoff = iso(new Date(now.getTime() - PEER_NOTE_TTL_DAYS * 24 * 60 * 60 * 1000));
    const db = getConnection();
    db.prepare('DELETE FROM naru_peer_notes WHERE created_at < ?').run(cutoff);
    db.prepare('DELETE FROM naru_peer_names WHERE seen_at < ?').run(cutoff);
  },
};
