import { getConnection } from '@/modules/database/connection.js';

/**
 * naru (cross-provider session handoff): stores the structured context transferred
 * when the user switches an existing conversation to another AI provider (e.g.
 * Claude Opus -> Gemini Neon, or Gemini -> Claude / Codex).
 *
 * `delivered_at` stays NULL until the target session's first turn actually receives
 * the handoff brief (via UserPromptSubmit hook on Claude, or naru_context preface on
 * Codex / Gemini / other providers). Once delivered, it is never injected again so
 * the prompt cache remains warm and follow-up turns stay lean.
 */
export const NARU_SESSION_HANDOFFS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS naru_session_handoffs (
    session_id TEXT PRIMARY KEY,
    source_session_id TEXT NOT NULL,
    source_provider TEXT NOT NULL,
    source_model TEXT,
    source_title TEXT,
    target_provider TEXT NOT NULL,
    target_model TEXT,
    context_text TEXT NOT NULL,
    preview_text TEXT NOT NULL,
    turn_count INTEGER NOT NULL DEFAULT 0,
    delivered_at TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_naru_session_handoffs_source ON naru_session_handoffs(source_session_id);
`;

export type SessionHandoffRow = {
  session_id: string;
  source_session_id: string;
  source_provider: string;
  source_model: string | null;
  source_title: string | null;
  target_provider: string;
  target_model: string | null;
  context_text: string;
  preview_text: string;
  turn_count: number;
  delivered_at: string | null;
  created_at: string;
  /**
   * naru (docs/specs/handoff-summary.md): 'none' (old rows, mechanical brief only), 'pending' (the
   * target AI is writing the brief), 'ready' (context_text is the written brief), 'fallback' (it
   * failed or ran late; context_text is the mechanical brief).
   */
  summary_status: SessionHandoffSummaryStatus;
  summary_text: string | null;
  summary_error: string | null;
  /** The whole source conversation as text, for the new AI to search when the brief lacks something. */
  transcript_path: string | null;
  summary_done_at: string | null;
};

export type SessionHandoffSummaryStatus = 'none' | 'pending' | 'ready' | 'fallback';

export type CreateSessionHandoffInput = Omit<
  SessionHandoffRow,
  'delivered_at' | 'created_at' | 'summary_status' | 'summary_text' | 'summary_error' | 'transcript_path' | 'summary_done_at'
> & {
  delivered_at?: string | null;
  created_at?: string;
  summary_status?: SessionHandoffSummaryStatus;
  transcript_path?: string | null;
};

export const sessionHandoffsDb = {
  getBySessionId(sessionId: string): SessionHandoffRow | null {
    const row = getConnection()
      .prepare('SELECT * FROM naru_session_handoffs WHERE session_id = ?')
      .get(sessionId) as SessionHandoffRow | undefined;
    return row ?? null;
  },

  getPendingBySessionId(sessionId: string): SessionHandoffRow | null {
    const row = getConnection()
      .prepare('SELECT * FROM naru_session_handoffs WHERE session_id = ? AND delivered_at IS NULL')
      .get(sessionId) as SessionHandoffRow | undefined;
    return row ?? null;
  },

  create(input: CreateSessionHandoffInput): SessionHandoffRow {
    const createdAt = input.created_at ?? new Date().toISOString();
    getConnection()
      .prepare(
        `INSERT INTO naru_session_handoffs (
          session_id, source_session_id, source_provider, source_model, source_title,
          target_provider, target_model, context_text, preview_text, turn_count,
          delivered_at, created_at, summary_status, transcript_path
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.session_id,
        input.source_session_id,
        input.source_provider,
        input.source_model ?? null,
        input.source_title ?? null,
        input.target_provider,
        input.target_model ?? null,
        input.context_text,
        input.preview_text,
        input.turn_count,
        input.delivered_at ?? null,
        createdAt,
        input.summary_status ?? 'none',
        input.transcript_path ?? null,
      );
    return this.getBySessionId(input.session_id)!;
  },

  /** The written brief replaces the mechanical one, unless the first turn already took the mechanical one. */
  markSummaryReady(sessionId: string, input: { contextText: string; summaryText: string; doneAt?: string }): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE naru_session_handoffs
            SET summary_status = 'ready', summary_text = ?, context_text = CASE WHEN delivered_at IS NULL THEN ? ELSE context_text END,
                summary_error = NULL, summary_done_at = ?
          WHERE session_id = ? AND summary_status = 'pending'`,
      )
      .run(input.summaryText, input.contextText, input.doneAt ?? new Date().toISOString(), sessionId);
    return result.changes > 0;
  },

  /** The brief could not be written in time; the mechanical brief (already in context_text) stays. */
  markSummaryFallback(sessionId: string, input: { error: string; contextText?: string | null; doneAt?: string }): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE naru_session_handoffs
            SET summary_status = 'fallback', summary_error = ?,
                context_text = CASE WHEN delivered_at IS NULL AND ? IS NOT NULL THEN ? ELSE context_text END,
                summary_done_at = ?
          WHERE session_id = ? AND summary_status = 'pending'`,
      )
      .run(input.error.slice(0, 1_000), input.contextText ?? null, input.contextText ?? null, input.doneAt ?? new Date().toISOString(), sessionId);
    return result.changes > 0;
  },

  markDelivered(sessionId: string, deliveredAt: string = new Date().toISOString()): boolean {
    const result = getConnection()
      .prepare('UPDATE naru_session_handoffs SET delivered_at = ? WHERE session_id = ? AND delivered_at IS NULL')
      .run(deliveredAt, sessionId);
    return result.changes > 0;
  },

  deleteBySessionId(sessionId: string): void {
    getConnection()
      .prepare('DELETE FROM naru_session_handoffs WHERE session_id = ?')
      .run(sessionId);
  },
};

export type SessionHandoffsDb = typeof sessionHandoffsDb;
