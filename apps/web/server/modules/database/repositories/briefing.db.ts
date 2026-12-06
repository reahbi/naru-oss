import { getConnection } from '@/modules/database/connection.js';

/**
 * naru (M11, docs/specs/everyday-flow.md §5.9): the morning briefing — one row
 * per calendar day, made on the hub. `script` is the short spoken version
 * (under a minute), `long_script` the "더 자세히" one; `asset`/`long_asset`
 * are the mp3 names in the global assets folder (null when no voice backend
 * answered). Additive: a new table, nothing else changes.
 */
export const NARU_BRIEFING_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS briefing (
    date TEXT PRIMARY KEY,
    script TEXT NOT NULL,
    long_script TEXT NOT NULL,
    asset TEXT,
    long_asset TEXT,
    audio_error TEXT,
    audio_attempts INTEGER NOT NULL DEFAULT 0,
    input TEXT,
    made_at TEXT NOT NULL
);
`;

export type BriefingRow = {
  date: string;
  script: string;
  long_script: string;
  asset: string | null;
  long_asset: string | null;
  audio_error: string | null;
  audio_attempts: number;
  input: string | null;
  made_at: string;
};

/** A pending schedule as the briefing reads it (whatever else the table grows). */
export type BriefingScheduleRow = { id: string; session_id: string; content: string; options: string; scheduled_for: string };

export const briefingDb = {
  get(date: string): BriefingRow | null {
    return (getConnection().prepare('SELECT * FROM briefing WHERE date = ?').get(date) as BriefingRow | undefined) ?? null;
  },

  save(row: BriefingRow): void {
    getConnection().prepare(
      `INSERT INTO briefing (date, script, long_script, asset, long_asset, audio_error, audio_attempts, input, made_at)
       VALUES (@date, @script, @long_script, @asset, @long_asset, @audio_error, @audio_attempts, @input, @made_at)
       ON CONFLICT(date) DO UPDATE SET script = excluded.script, long_script = excluded.long_script, asset = excluded.asset,
         long_asset = excluded.long_asset, audio_error = excluded.audio_error, audio_attempts = excluded.audio_attempts,
         input = excluded.input, made_at = excluded.made_at`,
    ).run(row);
  },

  saveAudio(date: string, audio: { asset: string | null; longAsset: string | null; error: string | null }): void {
    getConnection().prepare(
      'UPDATE briefing SET asset = ?, long_asset = ?, audio_error = ?, audio_attempts = audio_attempts + 1 WHERE date = ?',
    ).run(audio.asset, audio.longAsset, audio.error, date);
  },

  /**
   * Pending scheduled messages due in [from, to). Read with `SELECT *` so the
   * schedule store can grow columns (M11 W3) without this query breaking, and
   * an empty list when the table is not there.
   */
  listPendingSchedulesBetween(from: string, to: string): BriefingScheduleRow[] {
    try {
      return getConnection().prepare(
        `SELECT * FROM scheduled_messages WHERE status = 'pending' AND scheduled_for >= ? AND scheduled_for < ? ORDER BY scheduled_for ASC`,
      ).all(from, to) as BriefingScheduleRow[];
    } catch {
      return [];
    }
  },
};
