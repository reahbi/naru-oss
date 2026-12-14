import { getConnection } from '@/modules/database/connection.js';

/**
 * naru (docs/specs/memory.md §4.2): the memory index a conversation was given when it began.
 *
 * Every turn rebuilds naru's instructions, so the index is taken once per conversation and
 * the same text goes into every turn (the prompt cache stays warm). `seen` is what the
 * conversation already knows — the snapshot plus every "[기억 바뀜]" notice it was handed —
 * as `{ "p:name" | "g:name": content hash }`.
 *
 * `naru_memory_outside`: conversations that read text from outside (web, browser, mailbox, other
 * MCP servers) — the AI may not save memories there on its own (§4.3). The first such tool is kept.
 * Additive: two new tables (migrations.ts).
 */
export const NARU_MEMORY_SNAPSHOTS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS naru_memory_snapshots (
    session_id TEXT PRIMARY KEY,
    project_id TEXT,
    text TEXT NOT NULL,
    seen TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS naru_memory_outside (
    session_id TEXT PRIMARY KEY,
    tool TEXT NOT NULL,
    at TEXT NOT NULL
);
`;

export type MemorySnapshotRow = {
  session_id: string;
  project_id: string | null;
  text: string;
  seen: Record<string, string>;
  created_at: string;
};

type RawRow = Omit<MemorySnapshotRow, 'seen'> & { seen: string };

function parseSeen(raw: string): Record<string, string> {
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export const memorySnapshotsDb = {
  get(sessionId: string): MemorySnapshotRow | null {
    const row = getConnection().prepare('SELECT * FROM naru_memory_snapshots WHERE session_id = ?').get(sessionId) as RawRow | undefined;
    return row ? { ...row, seen: parseSeen(row.seen) } : null;
  },

  /** Keeps the first snapshot: a second call for the same conversation changes nothing. Returns the stored row. */
  create(row: Omit<MemorySnapshotRow, 'created_at'> & { created_at?: string }): MemorySnapshotRow {
    getConnection()
      .prepare('INSERT OR IGNORE INTO naru_memory_snapshots (session_id, project_id, text, seen, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.session_id, row.project_id, row.text, JSON.stringify(row.seen), row.created_at ?? new Date().toISOString());
    return this.get(row.session_id)!;
  },

  setSeen(sessionId: string, seen: Record<string, string>): void {
    getConnection().prepare('UPDATE naru_memory_snapshots SET seen = ? WHERE session_id = ?').run(JSON.stringify(seen), sessionId);
  },

  markOutside(sessionId: string, tool: string): void {
    getConnection().prepare('INSERT OR IGNORE INTO naru_memory_outside (session_id, tool, at) VALUES (?, ?, ?)').run(sessionId, tool.slice(0, 200), new Date().toISOString());
  },

  /** The first outside tool this conversation used, or null. */
  outside(sessionId: string): string | null {
    const row = getConnection().prepare('SELECT tool FROM naru_memory_outside WHERE session_id = ?').get(sessionId) as { tool: string } | undefined;
    return row?.tool ?? null;
  },
};

export type MemorySnapshotsDb = typeof memorySnapshotsDb;
