import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import { sessionsDb } from '@/modules/database/index.js';
import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';
import { normalizeSessionName, readFileTimestamps } from '@/shared/utils.js';
import { stripNaruContext } from '@/shared/naru-context.js';
import { isSecretaryRoom } from '@/modules/secretary/index.js';

type AgySummaryRow = {
  conversation_id: string;
  title: string;
  preview: string;
  step_count: number;
  last_modified_time: string;
  workspace_uris: string;
  parent_conversation_id: string;
  /** agy marks a conversation it ended on purpose; naru keeps those out (specs/gemini-agy.md E-3). */
  killed: number;
};

/**
 * Session indexer for Google Antigravity CLI (`agy`) conversations stored in
 * `~/.gemini/antigravity-cli/conversation_summaries.db` and
 * `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`.
 */
export type GeminiSessionSynchronizerDependencies = {
  /** The home folder agy's store sits in; the tests point this at a temporary one. */
  homedir?: () => string;
};

export class GeminiSessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly provider = 'gemini' as const;
  private readonly dependencies: GeminiSessionSynchronizerDependencies;

  constructor(dependencies: GeminiSessionSynchronizerDependencies = {}) {
    this.dependencies = dependencies;
  }

  private getAgyDataDir(): string {
    return path.join((this.dependencies.homedir ?? os.homedir)(), '.gemini', 'antigravity-cli');
  }

  private getSummariesDbPath(): string {
    return path.join(this.getAgyDataDir(), 'conversation_summaries.db');
  }

  private getTranscriptPath(conversationId: string): string {
    return path.join(
      this.getAgyDataDir(),
      'brain',
      conversationId,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
  }

  private parseWorkspacePath(workspaceUrisJson: string): string {
    try {
      const uris = JSON.parse(workspaceUrisJson);
      if (!Array.isArray(uris)) {
        return '';
      }
      for (const entry of uris) {
        if (typeof entry !== 'string' || !entry.trim()) {
          continue;
        }
        if (entry.startsWith('file://')) {
          try {
            return fileURLToPath(entry);
          } catch {
            continue;
          }
        }
        return entry.trim();
      }
    } catch {
      // Ignore malformed JSON.
    }
    return '';
  }

  private querySummaries(conversationId?: string): AgySummaryRow[] {
    const dbPath = this.getSummariesDbPath();
    if (!fs.existsSync(dbPath)) {
      return [];
    }

    let db: Database.Database | null = null;
    try {
      db = new Database(dbPath, { readonly: true, fileMustExist: true });
      const sql = conversationId
        ? `SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, parent_conversation_id, killed
           FROM conversation_summaries
           WHERE conversation_id = ?`
        : `SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, parent_conversation_id, killed
           FROM conversation_summaries
           WHERE step_count > 0
             AND (parent_conversation_id = '' OR parent_conversation_id IS NULL)
             AND (killed = 0 OR killed IS NULL)`;
      const stmt = db.prepare(sql);
      return (conversationId ? stmt.all(conversationId) : stmt.all()) as AgySummaryRow[];
    } catch {
      return [];
    } finally {
      db?.close();
    }
  }

  private async upsertRow(row: AgySummaryRow, since?: Date): Promise<string | null> {
    if (!row.conversation_id || row.step_count <= 0 || row.parent_conversation_id) {
      return null;
    }

    if (Number(row.killed) === 1) {
      return null;
    }

    // naru (2026-12-03): only conversations naru started are chats. Every
    // `agy -p` run — a script Claude wrote, a probe, a terminal — is a new agy
    // conversation; listing those filled a project's sidebar with dozens of
    // one-shot runs. naru's own chats carry an app id bound to agy's id; a row
    // under agy's own id was imported from outside and is no longer kept fresh.
    const own = sessionsDb.getSessionByProviderSessionId(row.conversation_id);
    if (!own || own.provider !== this.provider || own.session_id === row.conversation_id) {
      return null;
    }

    const projectPath = this.parseWorkspacePath(row.workspace_uris);
    if (!projectPath) {
      return null;
    }
    // naru (sec-multi-ai): the voice secretary's Gemini brain talks in its own
    // empty folder; those throwaway conversations are not chats to list.
    if (isSecretaryRoom(projectPath)) {
      return null;
    }

    const transcriptPath = this.getTranscriptPath(row.conversation_id);
    if (!fs.existsSync(transcriptPath)) {
      return null;
    }

    const timestamps = await readFileTimestamps(transcriptPath);
    const updatedAt = row.last_modified_time && Number.isFinite(Date.parse(row.last_modified_time))
      ? new Date(row.last_modified_time).toISOString()
      : timestamps.updatedAt;

    if (since && updatedAt && Date.parse(updatedAt) < since.getTime()) {
      return null;
    }

    const rawName = stripNaruContext(row.title || row.preview || '').trim();
    const sessionName = rawName
      ? normalizeSessionName(rawName, 'Untitled Gemini Session')
      : undefined;

    // naru (2026-11-22, specs/gemini-agy.md E-3): the name is marked `auto` so a
    // later pass can replace it. agy writes a conversation's title and preview
    // only after the first steps, and a chat started inside naru already holds
    // the placeholder name the gateway gave it — without this the row kept
    // "Untitled Session" for ever (its app id differs from agy's conversation
    // id, which the sessions table reads as "a name someone chose"). A rename by
    // the user is `manual` and still wins.
    return sessionsDb.createSession(
      row.conversation_id,
      this.provider,
      projectPath,
      sessionName,
      timestamps.createdAt,
      updatedAt,
      transcriptPath,
      sessionName ? 'auto' : undefined,
    );
  }

  /**
   * Scans Antigravity CLI conversation summaries and upserts sessions into DB.
   */
  async synchronize(since?: Date): Promise<number> {
    const rows = this.querySummaries();
    let processed = 0;

    for (const row of rows) {
      const id = await this.upsertRow(row, since);
      if (id) {
        processed += 1;
      }
    }

    return processed;
  }

  /**
   * Synchronizes one Antigravity CLI transcript file when notified by the watcher.
   */
  async synchronizeFile(filePath: string): Promise<string | null> {
    if (path.basename(filePath) !== 'transcript.jsonl') {
      return null;
    }

    const normalized = filePath.replace(/\\/g, '/');
    const match = normalized.match(/\/brain\/([^/]+)\/\.system_generated\/logs\/transcript\.jsonl$/);
    if (!match) {
      return null;
    }

    const conversationId = match[1];
    const rows = this.querySummaries(conversationId);
    if (rows.length === 0) {
      return null;
    }

    return this.upsertRow(rows[0]);
  }
}
