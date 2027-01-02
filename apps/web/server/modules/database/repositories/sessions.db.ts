import { getConnection } from '@/modules/database/connection.js';
import { projectsDb, registeredProjectClause } from '@/modules/database/repositories/projects.db.js';
import { normalizeProjectPath } from '@/shared/utils.js';

type SessionRow = {
  session_id: string;
  provider: string;
  provider_session_id: string | null;
  project_path: string | null;
  jsonl_path: string | null;
  custom_name: string | null;
  /** naru: who set `custom_name` (see SessionNameSource); NULL on rows not yet classified. */
  name_source: string | null;
  /** Model this session runs with; NULL until the app records one for it. */
  model: string | null;
  /** Reasoning effort this session runs with; NULL until the app records one. */
  effort: string | null;
  codex_speed?: string | null;
  fast_mode?: number | null;
  /** The app session this one was branched from; NULL unless it is a fork. */
  forked_from_session_id: string | null;
  /** naru: 1 until the first message (a session opened before anything was typed); see schema. */
  is_draft: number;
  /** naru (cross-model-subagents): the conversation that handed this one its work; such a child is in no list. */
  subagent_parent_session_id: string | null;
  /** naru (worktree-parity-and-defaults): worktree prepared mid-session for Codex/Gemini. */
  prepared_worktree_path?: string | null;
  prepared_worktree_branch?: string | null;
  isArchived: number;
  created_at: string;
  updated_at: string;
};

type RecentSessionsPage = {
  sessions: SessionRow[];
  total: number;
};

/**
 * naru: who set a session's name. 'manual' (the user renamed it — a CLI
 * `/rename`, the sidebar, or a fork's chosen name) and 'card' (a short title
 * from the work card; unused since update_card left the turn) are kept by every later sync; 'auto' (Claude's
 * ai-title, or the first prompt until one exists) is replaced freely.
 */
export type SessionNameSource = 'manual' | 'card' | 'auto';

const SESSION_ROW_COLUMNS =
  'session_id, provider, provider_session_id, project_path, jsonl_path, custom_name, name_source, model, effort, codex_speed, fast_mode, forked_from_session_id, is_draft, subagent_parent_session_id, prepared_worktree_path, prepared_worktree_branch, isArchived, created_at, updated_at';

const SQLITE_UTC_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function normalizeTimestamp(value?: string): string | null {
  if (!value) return null;

  // SQLite CURRENT_TIMESTAMP is stored as UTC without a timezone suffix.
  // Normalize it here so every session reader returns canonical ISO strings
  // and the sidebar never interprets fresh rows as local-time "hours old".
  const normalizedValue = SQLITE_UTC_TIMESTAMP_REGEX.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value;

  const parsed = new Date(normalizedValue);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed.toISOString();
}

function normalizeSessionRow<T extends SessionRow | null | undefined>(row: T): T {
  if (!row) {
    return row;
  }

  return {
    ...row,
    created_at: normalizeTimestamp(row.created_at) ?? row.created_at,
    updated_at: normalizeTimestamp(row.updated_at) ?? row.updated_at,
  };
}

function normalizeSessionRows(rows: SessionRow[]): SessionRow[] {
  return rows.map((row) => normalizeSessionRow(row) as SessionRow);
}

function normalizeProjectPathForProvider(provider: string, projectPath: string): string {
  void provider;
  return normalizeProjectPath(projectPath);
}

export const sessionsDb = {
  /**
   * Upserts one session row discovered on disk by a provider synchronizer.
   *
   * The given id is the provider-native session id. Rows are keyed by
   * `provider_session_id` so a session that was first created by the app
   * (with an app-allocated `session_id`) is updated in place once its
   * transcript shows up on disk, instead of producing a duplicate row.
   *
   * Project (naru): a fork keeps the project the app gave it. The transcript's
   * first row carries the folder the *source* conversation started in, and a
   * copy split off into a git worktree belongs to the worktree's project — the
   * folder its turns run in — not to the one it was copied out of.
   *
   * Naming (naru): a 'manual' or 'card' name is never replaced here. When the
   * caller passes `nameSource` it has weighed the existing name itself (the
   * Claude synchronizer does), so its name is written as given. Without one,
   * an app-created row keeps its existing name and synchronizer names only
   * update rows that were themselves created by indexing provider storage.
   */
  createSession(
    providerSessionId: string,
    provider: string,
    projectPath: string,
    customName?: string,
    createdAt?: string,
    updatedAt?: string,
    jsonlPath?: string | null,
    nameSource?: SessionNameSource,
  ): string {
    const db = getConnection();
    const createdAtValue = normalizeTimestamp(createdAt);
    const updatedAtValue = normalizeTimestamp(updatedAt);
    const normalizedProjectPath = normalizeProjectPathForProvider(provider, projectPath);

    // First, ensure the project path is recorded in the projects table,
    // since it's a foreign key in the sessions table.
    projectsDb.ensureProjectRow(normalizedProjectPath);

    const params = {
      providerSessionId,
      provider,
      projectPath: normalizedProjectPath,
      jsonlPath: jsonlPath ?? null,
      createdAt: createdAtValue,
      updatedAt: updatedAtValue,
      customName: customName ?? null,
      nameSource: nameSource ?? null,
    };

    const existing = db
      .prepare(
        `SELECT session_id FROM sessions
         WHERE provider_session_id = ? AND provider = ?
         LIMIT 1`
      )
      .get(providerSessionId, provider) as { session_id: string } | undefined;

    if (existing) {
      db.prepare(
        `UPDATE sessions SET
           provider = @provider,
           updated_at = COALESCE(@updatedAt, CURRENT_TIMESTAMP),
           project_path = CASE WHEN forked_from_session_id IS NOT NULL THEN project_path ELSE @projectPath END,
           jsonl_path = @jsonlPath,
           isArchived = CASE WHEN @updatedAt IS NULL OR julianday(@updatedAt) > julianday(updated_at) THEN 0 ELSE isArchived END,
           custom_name = CASE
             WHEN name_source IN ('manual', 'card') AND custom_name IS NOT NULL THEN custom_name
             WHEN @nameSource IS NOT NULL THEN COALESCE(@customName, custom_name)
             WHEN session_id <> provider_session_id AND custom_name IS NOT NULL THEN custom_name
             ELSE COALESCE(@customName, custom_name)
           END,
           name_source = CASE
             WHEN name_source IN ('manual', 'card') AND custom_name IS NOT NULL THEN name_source
             ELSE COALESCE(@nameSource, name_source)
           END
         WHERE session_id = @sessionId`
      ).run({ ...params, sessionId: existing.session_id });

      return existing.session_id;
    }

    // Sessions created outside the app (directly via the provider CLI) are
    // keyed by the provider-native id for both columns. The ON CONFLICT path
    // covers legacy rows that predate the provider_session_id mapping.
    db.prepare(
      `INSERT INTO sessions (session_id, provider, provider_session_id, custom_name, name_source, project_path, jsonl_path, isArchived, created_at, updated_at)
       VALUES (@providerSessionId, @provider, @providerSessionId, @customName, @nameSource, @projectPath, @jsonlPath, 0, COALESCE(@createdAt, CURRENT_TIMESTAMP), COALESCE(@updatedAt, CURRENT_TIMESTAMP))
       ON CONFLICT(session_id) DO UPDATE SET
         provider = excluded.provider,
         provider_session_id = excluded.provider_session_id,
         updated_at = excluded.updated_at,
         project_path = CASE WHEN sessions.forked_from_session_id IS NOT NULL THEN sessions.project_path ELSE excluded.project_path END,
         jsonl_path = excluded.jsonl_path,
         isArchived = CASE WHEN @updatedAt IS NULL OR julianday(excluded.updated_at) > julianday(sessions.updated_at) THEN 0 ELSE sessions.isArchived END,
         custom_name = CASE
           WHEN sessions.name_source IN ('manual', 'card') AND sessions.custom_name IS NOT NULL THEN sessions.custom_name
           WHEN @nameSource IS NOT NULL THEN COALESCE(excluded.custom_name, sessions.custom_name)
           WHEN sessions.session_id <> sessions.provider_session_id AND sessions.custom_name IS NOT NULL
             THEN sessions.custom_name
           ELSE COALESCE(excluded.custom_name, sessions.custom_name)
         END,
         name_source = CASE
           WHEN sessions.name_source IN ('manual', 'card') AND sessions.custom_name IS NOT NULL THEN sessions.name_source
           ELSE COALESCE(@nameSource, sessions.name_source)
         END`
    ).run(params);

    return providerSessionId;
  },

  /**
   * Inserts one app-allocated session row before any provider run happens.
   *
   * The session gateway uses this when the frontend starts a brand-new chat:
   * `session_id` is the stable app-facing id, while `provider_session_id`
   * stays NULL until the provider runtime announces its own id and
   * `assignProviderSessionId` records the mapping. `customName` is derived
   * from the first visible CloudCLI message by the sessions service.
   */
  createAppSession(
    sessionId: string,
    provider: string,
    projectPath: string,
    customName?: string,
    draft = false,
    subagentParentSessionId: string | null = null,
  ): string {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPathForProvider(provider, projectPath);

    projectsDb.ensureProjectRow(normalizedProjectPath);

    // naru: the first-prompt name is only a placeholder ('auto') until Claude
    // writes an ai-title or a card title.
    db.prepare(
      `INSERT INTO sessions (session_id, provider, provider_session_id, custom_name, name_source, project_path, jsonl_path, is_draft, subagent_parent_session_id, isArchived, created_at, updated_at)
       VALUES (?, ?, NULL, ?, 'auto', ?, NULL, ?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    ).run(sessionId, provider, customName ?? null, normalizedProjectPath, draft ? 1 : 0, subagentParentSessionId);

    return sessionId;
  },

  /**
   * Inserts a session that already has its provider artifact on disk.
   *
   * Unlike `createAppSession` this writes `provider_session_id` and
   * `jsonl_path` immediately, because a fork's transcript file exists before
   * the row does — and the filesystem watcher would otherwise index it as an
   * unrelated session under its own id.
   */
  createForkedSession(input: {
    sessionId: string;
    provider: string;
    projectPath: string;
    customName: string | null;
    providerSessionId: string;
    jsonlPath: string;
    forkedFromSessionId: string;
    model: string | null;
    effort: string | null;
  }): string {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPathForProvider(input.provider, input.projectPath);

    projectsDb.ensureProjectRow(normalizedProjectPath);

    // The watcher may already have created a row for the new transcript. Its
    // id is the provider-native one, which is what this row claims, so replace
    // it rather than leaving two sidebar entries for one conversation.
    db.transaction(() => {
      db.prepare('DELETE FROM sessions WHERE session_id = ? AND session_id <> ?')
        .run(input.providerSessionId, input.sessionId);
      db.prepare(
        // naru: a fork's name ("<title> (fork)" or the one chosen) is deliberate, so it is 'manual'.
        `INSERT INTO sessions (session_id, provider, provider_session_id, custom_name, name_source, project_path, jsonl_path, model, effort, forked_from_session_id, isArchived, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
      ).run(
        input.sessionId,
        input.provider,
        input.providerSessionId,
        input.customName,
        normalizedProjectPath,
        input.jsonlPath,
        input.model,
        input.effort,
        input.forkedFromSessionId,
      );
    })();

    return input.sessionId;
  },

  /**
   * naru (cross-provider session handoff): creates an app-owned session on a
   * different AI provider that continues from an existing conversation. Unlike
   * `createForkedSession`, the target provider has no transcript file on disk yet
   * (`provider_session_id` and `jsonl_path` stay NULL until the first turn).
   */
  createHandoffSession(input: {
    sessionId: string;
    provider: string;
    projectPath: string;
    customName: string | null;
    forkedFromSessionId: string;
    model: string | null;
    effort: string | null;
  }): string {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPathForProvider(input.provider, input.projectPath);

    projectsDb.ensureProjectRow(normalizedProjectPath);

    const hasName = Boolean(input.customName && input.customName.trim());
    const nameSource: SessionNameSource = hasName ? 'manual' : 'auto';
    db.prepare(
      `INSERT INTO sessions (session_id, provider, provider_session_id, custom_name, name_source, project_path, jsonl_path, model, effort, forked_from_session_id, is_draft, subagent_parent_session_id, isArchived, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, 0, NULL, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    ).run(
      input.sessionId,
      input.provider,
      hasName ? input.customName!.trim() : 'Untitled Session',
      nameSource,
      normalizedProjectPath,
      input.model ?? null,
      input.effort ?? null,
      input.forkedFromSessionId,
    );

    return input.sessionId;
  },

  /**
   * Records the provider-native session id for one app-allocated session.
   *
   * If the filesystem watcher indexed the provider transcript before this
   * mapping was recorded (a duplicate row keyed by the provider id exists),
   * the duplicate is merged into the app row: its transcript path and name
   * are adopted and the duplicate row is removed. Runs in a transaction so
   * the sidebar can never observe both rows at once.
   */
  assignProviderSessionId(sessionId: string, providerSessionId: string): void {
    const db = getConnection();

    const merge = db.transaction(() => {
      const duplicate = db
        .prepare(
          `SELECT ${SESSION_ROW_COLUMNS} FROM sessions
           WHERE (session_id = ? OR provider_session_id = ?)
             AND session_id <> ?
           LIMIT 1`
        )
        .get(providerSessionId, providerSessionId, sessionId) as SessionRow | undefined;

      if (duplicate) {
        db.prepare('DELETE FROM sessions WHERE session_id = ?').run(duplicate.session_id);
        db.prepare(
          `UPDATE sessions SET
             provider_session_id = ?,
             jsonl_path = COALESCE(jsonl_path, ?),
             custom_name = COALESCE(custom_name, ?),
             updated_at = CURRENT_TIMESTAMP
           WHERE session_id = ?`
        ).run(providerSessionId, duplicate.jsonl_path, duplicate.custom_name, sessionId);
        return;
      }

      db.prepare(
        `UPDATE sessions SET
           provider_session_id = ?,
           updated_at = CURRENT_TIMESTAMP
         WHERE session_id = ?`
      ).run(providerSessionId, sessionId);
    });

    merge();
  },

  /**
   * Moves one session onto a different provider session and transcript.
   *
   * Only editing a message on a provider that has to branch to rewind (Codex)
   * does this — an ordinary run keeps the same provider session for its whole
   * life. `assignProviderSessionId` cannot be used for it: that one keeps the
   * existing `jsonl_path` on purpose, so a session repointed with it would
   * claim the new thread while still reading the old transcript.
   *
   * The watcher may already have indexed the new transcript under its own id.
   * That row is the same conversation this one is about to become, so it is
   * replaced rather than left behind as a second sidebar entry.
   */
  repointSessionToProviderSession(
    sessionId: string,
    input: { providerSessionId: string; jsonlPath: string },
  ): void {
    const db = getConnection();

    db.transaction(() => {
      db.prepare('DELETE FROM sessions WHERE session_id = ? AND session_id <> ?')
        .run(input.providerSessionId, sessionId);
      db.prepare(
        `UPDATE sessions SET
           provider_session_id = ?,
           jsonl_path = ?,
           updated_at = CURRENT_TIMESTAMP
         WHERE session_id = ?`
      ).run(input.providerSessionId, input.jsonlPath, sessionId);
    })();
  },

  /**
   * Detaches a session from its provider session so the next run starts a new
   * one.
   *
   * Used when an edit replaces the very first prompt: there is no conversation
   * left to branch from, so the session starts over instead.
   */
  detachProviderSession(sessionId: string): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions SET
         provider_session_id = NULL,
         jsonl_path = NULL,
         updated_at = CURRENT_TIMESTAMP
       WHERE session_id = ?`
    ).run(sessionId);
  },

  /**
   * Records that a session has left a provider session behind for good.
   *
   * The transcript stays on disk, which is deliberate — the abandoned attempt
   * is recoverable — but the indexer must not offer it back, and on a session
   * discovered from disk (whose app id *is* the provider id) rediscovering it
   * would repoint the row at the conversation the user edited away from.
   */
  markProviderSessionSuperseded(input: {
    providerSessionId: string;
    provider: string;
    sessionId: string;
    jsonlPath: string | null;
  }): void {
    const db = getConnection();
    db.prepare(
      `INSERT INTO superseded_provider_sessions (provider_session_id, provider, session_id, jsonl_path)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(provider_session_id, provider) DO UPDATE SET
         session_id = excluded.session_id,
         jsonl_path = excluded.jsonl_path,
         created_at = CURRENT_TIMESTAMP`
    ).run(input.providerSessionId, input.provider, input.sessionId, input.jsonlPath);
  },

  isProviderSessionSuperseded(providerSessionId: string, provider: string): boolean {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT 1 AS found FROM superseded_provider_sessions
         WHERE provider_session_id = ? AND provider = ?
         LIMIT 1`
      )
      .get(providerSessionId, provider) as { found: number } | undefined;

    return Boolean(row);
  },

  /**
   * Transcripts one session has left behind, for the caller that deletes a
   * conversation from disk.
   *
   * A conversation edited more than once has lived in more than one file, and
   * the session row only ever points at the newest.
   */
  getSupersededTranscriptPaths(sessionId: string): string[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT jsonl_path FROM superseded_provider_sessions
         WHERE session_id = ? AND jsonl_path IS NOT NULL`
      )
      .all(sessionId) as Array<{ jsonl_path: string }>;

    return rows.map((row) => row.jsonl_path);
  },

  /**
   * Forgets what a session left behind, once the session itself is gone.
   *
   * Without this the record outlives the row it was written for and keeps the
   * indexer refusing a transcript that no longer belongs to anything — a
   * conversation invisible to the app and impossible to delete through it.
   */
  clearSupersededProviderSessions(sessionId: string): void {
    const db = getConnection();
    db.prepare('DELETE FROM superseded_provider_sessions WHERE session_id = ?').run(sessionId);
  },

  /**
   * Records the model one session runs with.
   *
   * Called both when the user picks a model for the session and on every send,
   * so the row always reflects what the session last ran with and reopening it
   * restores that model instead of a catalog default.
   */
  setSessionModel(sessionId: string, model: string, codexSpeed?: string, claudeFast?: boolean): void {
    const db = getConnection();
    const fastValue = typeof claudeFast === 'boolean' ? (claudeFast ? 1 : 0) : null;
    db.prepare(
      `UPDATE sessions
       SET model = ?,
           codex_speed = COALESCE(?, CASE WHEN model = ? THEN codex_speed END),
           fast_mode = COALESCE(?, CASE WHEN model = ? THEN fast_mode END)
       WHERE session_id = ?`
    ).run(model, codexSpeed ?? null, model, fastValue, model, sessionId);
  },

  /**
   * Records the reasoning effort one session runs with.
   *
   * `default` is stored as an explicit choice rather than NULL so reopening
   * the session does not inherit a later per-provider effort preference.
   */
  setSessionEffort(sessionId: string, effort: string): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET effort = ?
       WHERE session_id = ?`
    ).run(effort, sessionId);
  },

  /** Sets a session's name; a rename by the user is 'manual' (the default). */
  updateSessionCustomName(sessionId: string, customName: string, nameSource: SessionNameSource = 'manual'): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET custom_name = ?, name_source = ?
       WHERE session_id = ?`
    ).run(customName, nameSource, sessionId);
  },

  /**
   * naru: gives `name` (source 'auto') to a session that has none yet — empty
   * or an "Untitled …" placeholder — unless someone chose it. True when changed.
   */
  nameUntitledSession(sessionId: string, name: string): boolean {
    const result = getConnection().prepare(
      `UPDATE sessions SET custom_name = ?, name_source = 'auto'
       WHERE session_id = ?
         AND (name_source IS NULL OR name_source = 'auto')
         AND (custom_name IS NULL OR trim(custom_name) = '' OR custom_name LIKE 'Untitled %')`
    ).run(name, sessionId);
    return result.changes > 0;
  },

  /**
   * naru: a short title from the work card (no caller since update_card left
   * the turn on 2026-11-02; kept for the rebuilt kanban). Never replaces a name the
   * user set. Takes the app id or the provider id (a card is keyed by either)
   * and returns the row's app id when the name changed, else null.
   */
  setCardTitle(sessionIdOrProviderSessionId: string, title: string): string | null {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT session_id, custom_name, name_source FROM sessions
         WHERE session_id = ? OR provider_session_id = ?
         ORDER BY session_id = ? DESC
         LIMIT 1`
      )
      .get(sessionIdOrProviderSessionId, sessionIdOrProviderSessionId, sessionIdOrProviderSessionId) as
      | { session_id: string; custom_name: string | null; name_source: string | null }
      | undefined;
    if (!row || (row.name_source === 'manual' && row.custom_name)) {
      return null;
    }
    if (row.custom_name === title && row.name_source === 'card') {
      return null;
    }
    db.prepare(
      `UPDATE sessions SET custom_name = ?, name_source = 'card' WHERE session_id = ?`
    ).run(title, row.session_id);
    return row.session_id;
  },

  /** naru: rows indexed before name sources existed, for one provider. */
  listSessionsWithoutNameSource(provider: string): Array<Pick<SessionRow, 'session_id' | 'provider_session_id' | 'jsonl_path' | 'custom_name'>> {
    const db = getConnection();
    return db
      .prepare(
        `SELECT session_id, provider_session_id, jsonl_path, custom_name FROM sessions
         WHERE provider = ? AND name_source IS NULL AND jsonl_path IS NOT NULL`
      )
      .all(provider) as Array<Pick<SessionRow, 'session_id' | 'provider_session_id' | 'jsonl_path' | 'custom_name'>>;
  },

  /** naru: a session's name and who set it, by app id or provider id. */
  getSessionNameInfo(sessionIdOrProviderSessionId: string): { name: string | null; source: string | null } | null {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT custom_name, name_source FROM sessions
         WHERE session_id = ? OR provider_session_id = ?
         ORDER BY session_id = ? DESC
         LIMIT 1`
      )
      .get(sessionIdOrProviderSessionId, sessionIdOrProviderSessionId, sessionIdOrProviderSessionId) as
      | { custom_name: string | null; name_source: string | null }
      | undefined;
    return row ? { name: row.custom_name, source: row.name_source } : null;
  },

  /** naru (worktree-parity-and-defaults): persist a mid-session prepared worktree for one conversation. */
  setPreparedWorktree(sessionIdOrProviderSessionId: string, worktreePath: string, branch: string | null): boolean {
    if (!sessionIdOrProviderSessionId || !worktreePath) return false;
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT session_id FROM sessions
         WHERE session_id = ? OR provider_session_id = ?
         ORDER BY session_id = ? DESC
         LIMIT 1`
      )
      .get(sessionIdOrProviderSessionId, sessionIdOrProviderSessionId, sessionIdOrProviderSessionId) as
      | { session_id: string }
      | undefined;
    if (!row) return false;
    db.prepare(
      `UPDATE sessions SET prepared_worktree_path = ?, prepared_worktree_branch = ? WHERE session_id = ?`
    ).run(normalizeProjectPath(worktreePath), branch, row.session_id);
    return true;
  },

  /** naru (worktree-parity-and-defaults): reads the prepared worktree recorded on one conversation. */
  getPreparedWorktree(sessionIdOrProviderSessionId: string): { path: string; branch: string | null } | null {
    if (!sessionIdOrProviderSessionId) return null;
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT prepared_worktree_path, prepared_worktree_branch FROM sessions
         WHERE session_id = ? OR provider_session_id = ?
         ORDER BY session_id = ? DESC
         LIMIT 1`
      )
      .get(sessionIdOrProviderSessionId, sessionIdOrProviderSessionId, sessionIdOrProviderSessionId) as
      | { prepared_worktree_path: string | null; prepared_worktree_branch: string | null }
      | undefined;
    if (!row?.prepared_worktree_path) return null;
    return { path: row.prepared_worktree_path, branch: row.prepared_worktree_branch ?? null };
  },

  /** naru (worktree-parity-and-defaults): clears a stale prepared worktree mapping. */
  clearPreparedWorktree(sessionIdOrProviderSessionId: string): void {
    if (!sessionIdOrProviderSessionId) return;
    const db = getConnection();
    db.prepare(
      `UPDATE sessions SET prepared_worktree_path = NULL, prepared_worktree_branch = NULL
       WHERE session_id = ? OR provider_session_id = ?`
    ).run(sessionIdOrProviderSessionId, sessionIdOrProviderSessionId);
  },

  /**
   * naru (cross-model-subagents): whether a session is the hidden child of another
   * conversation's run_agent. Accepts the app id or the provider id.
   */
  isSubagentChild(sessionIdOrProviderSessionId: string): boolean {
    if (!sessionIdOrProviderSessionId) return false;
    const row = getConnection()
      .prepare(
        `SELECT 1 FROM sessions
         WHERE (session_id = ? OR provider_session_id = ?) AND subagent_parent_session_id IS NOT NULL
         LIMIT 1`
      )
      .get(sessionIdOrProviderSessionId, sessionIdOrProviderSessionId);
    return Boolean(row);
  },

  /** naru (cross-model-subagents): the hidden children of a conversation. */
  listSubagentChildIds(parentSessionId: string): string[] {
    return (getConnection()
      .prepare('SELECT session_id FROM sessions WHERE subagent_parent_session_id = ?')
      .all(parentSessionId) as Array<{ session_id: string }>).map((row) => row.session_id);
  },

  getSessionById(sessionId: string): SessionRow | null {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE session_id = ?
         ORDER BY updated_at DESC
         LIMIT 1`
      )
      .get(sessionId) as SessionRow | undefined;

    return normalizeSessionRow(row) ?? null;
  },

  /**
   * Resolves one session row through the provider-native id.
   *
   * The filesystem watcher only knows provider ids (they come from transcript
   * file names), so it uses this lookup to translate disk artifacts back to
   * the app-facing session row before broadcasting sidebar updates.
   */
  getSessionByProviderSessionId(providerSessionId: string): SessionRow | null {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE provider_session_id = ?
         ORDER BY updated_at DESC
         LIMIT 1`
      )
      .get(providerSessionId) as SessionRow | undefined;

    return normalizeSessionRow(row) ?? null;
  },

  /**
   * Finds the newest app-created session for a project that is still waiting
   * for its provider-native id to be recorded.
   *
   * Primary intention: OpenCode can expose a new session in its shared
   * `opencode.db` before the websocket runtime reports that same provider id
   * back to our app. At that moment the sidebar already has an optimistic
   * app-owned session row, but the watcher only knows the provider-native id.
   *
   * Without this lookup, the synchronizer would insert a second row keyed by
   * the provider id, then `assignProviderSessionId()` would merge it a moment
   * later. That eventually self-heals, but on slow networks the user can still
   * briefly see two sidebar sessions for the same conversation.
   *
   * This helper lets the synchronizer claim the pending app row first, so the
   * provider id is attached before any watcher-created row exists. The result
   * is simpler than frontend dedupe and keeps the race resolved at the source.
   */
  findLatestPendingAppSession(provider: string, projectPath: string): SessionRow | null {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPathForProvider(provider, projectPath);
    const row = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE provider = ?
           AND project_path = ?
           AND provider_session_id IS NULL
           AND is_draft = 0
           AND isArchived = 0
         ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, session_id DESC
         LIMIT 1`
      )
      .get(provider, normalizedProjectPath) as SessionRow | undefined;

    return normalizeSessionRow(row) ?? null;
  },

  getAllSessions(): SessionRow[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE isArchived = 0 AND is_draft = 0 AND subagent_parent_session_id IS NULL`
      )
      .all() as SessionRow[];

    return normalizeSessionRows(rows);
  },

  /**
   * Returns one globally ordered page of visible conversations.
   *
   * Pagination happens after archived sessions and sessions belonging to an
   * archived project have been excluded. This keeps the sidebar feed complete
   * and correctly ordered across projects instead of flattening only the
   * per-project slices already loaded by the client.
   */
  getRecentSessionsPage(limit: number, offset: number): RecentSessionsPage {
    const db = getConnection();
    const visibilityClause = `
      sessions.isArchived = 0
      AND sessions.is_draft = 0 AND sessions.subagent_parent_session_id IS NULL
      AND (projects.isArchived IS NULL OR projects.isArchived = 0)
      AND ${registeredProjectClause('projects')}
    `;
    const rows = db
      .prepare(
        `SELECT sessions.*
         FROM sessions
         LEFT JOIN projects ON projects.project_path = sessions.project_path
         WHERE ${visibilityClause}
         ORDER BY julianday(COALESCE(sessions.updated_at, sessions.created_at)) DESC,
                  sessions.session_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(limit, offset) as SessionRow[];
    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sessions
         LEFT JOIN projects ON projects.project_path = sessions.project_path
         WHERE ${visibilityClause}`
      )
      .get() as { count: number } | undefined;

    return {
      sessions: normalizeSessionRows(rows),
      total: Number(countRow?.count ?? 0),
    };
  },

  /**
   * Archived rows are intentionally queried separately so the caller can render
   * them in a dedicated view without reintroducing them into active session lists.
   */
  getArchivedSessions(): SessionRow[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE isArchived = 1 AND is_draft = 0 AND subagent_parent_session_id IS NULL
         ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, session_id DESC`
      )
      .all() as SessionRow[];

    return normalizeSessionRows(rows);
  },

  /**
   * naru: active sessions visible to conversation search — mirrors the sidebar's
   * visible workspace model (non-archived, non-draft, non-archived project, and
   * registered project when discovery is 'registered'), ordered newest first.
   */
  getSearchableActiveSessions(): SessionRow[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT sessions.session_id, sessions.provider, sessions.provider_session_id,
                sessions.project_path, sessions.jsonl_path, sessions.custom_name,
                sessions.name_source, sessions.model, sessions.effort,
                sessions.forked_from_session_id, sessions.is_draft, sessions.subagent_parent_session_id, sessions.isArchived,
                sessions.created_at, sessions.updated_at
         FROM sessions
         LEFT JOIN projects ON projects.project_path = sessions.project_path
         WHERE sessions.isArchived = 0
           AND sessions.is_draft = 0 AND sessions.subagent_parent_session_id IS NULL
           AND (projects.isArchived IS NULL OR projects.isArchived = 0)
           AND (sessions.project_path IS NULL OR ${registeredProjectClause('projects')})
         ORDER BY julianday(COALESCE(sessions.updated_at, sessions.created_at)) DESC,
                  sessions.session_id DESC`
      )
      .all() as SessionRow[];

    return normalizeSessionRows(rows);
  },

  /**
   * naru: every session that belongs in the Archive tab's search — both
   * individually archived sessions and sessions inside an archived project
   * (whose own `sessions.isArchived` stays 0 when the project is archived).
   */
  getArchivedScopeSessions(): SessionRow[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT sessions.session_id, sessions.provider, sessions.provider_session_id,
                sessions.project_path, sessions.jsonl_path, sessions.custom_name,
                sessions.name_source, sessions.model, sessions.effort,
                sessions.forked_from_session_id, sessions.is_draft, sessions.subagent_parent_session_id, sessions.isArchived,
                sessions.created_at, sessions.updated_at
         FROM sessions
         LEFT JOIN projects ON projects.project_path = sessions.project_path
         WHERE sessions.is_draft = 0 AND sessions.subagent_parent_session_id IS NULL
           AND (sessions.isArchived = 1 OR projects.isArchived = 1)
         ORDER BY julianday(COALESCE(sessions.updated_at, sessions.created_at)) DESC,
                  sessions.session_id DESC`
      )
      .all() as SessionRow[];

    return normalizeSessionRows(rows);
  },

  getSessionsByProjectPath(projectPath: string): SessionRow[] {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE project_path = ?
           AND is_draft = 0 AND subagent_parent_session_id IS NULL
           AND isArchived = 0`
      )
      .all(normalizedProjectPath) as SessionRow[];

    return normalizeSessionRows(rows);
  },

  /**
   * Permanent project deletion must see every session row for the path,
   * including archived ones, so their transcript files can be cleaned up.
   */
  getSessionsByProjectPathIncludingArchived(projectPath: string): SessionRow[] {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE project_path = ?`
      )
      .all(normalizedProjectPath) as SessionRow[];

    return normalizeSessionRows(rows);
  },

  getSessionsByProjectPathPage(projectPath: string, limit: number, offset: number): SessionRow[] {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE project_path = ?
           AND is_draft = 0 AND subagent_parent_session_id IS NULL
           AND isArchived = 0
         ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, session_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(normalizedProjectPath, limit, offset) as SessionRow[];

    return normalizeSessionRows(rows);
  },

  /** naru: `archived` counts the project's archive instead (the project row's archive button). */
  countSessionsByProjectPath(projectPath: string, archived = false): number {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    const row = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sessions
         WHERE project_path = ?
           AND is_draft = 0 AND subagent_parent_session_id IS NULL
           AND isArchived = ?`
      )
      .get(normalizedProjectPath, archived ? 1 : 0) as { count: number } | undefined;

    return Number(row?.count ?? 0);
  },

  deleteSessionsByProjectPath(projectPath: string): void {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    db.prepare(`DELETE FROM sessions WHERE project_path = ?`).run(normalizedProjectPath);
  },

  getSessionName(sessionId: string, provider: string): string | null {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT custom_name
         FROM sessions
         WHERE session_id = ? AND provider = ?`
      )
      .get(sessionId, provider) as { custom_name: string | null } | undefined;

    return row?.custom_name ?? null;
  },

  /**
   * Soft-delete and restore both use the same flag update so callers keep the
   * row, metadata, and file path intact while toggling visibility.
   */
  updateSessionIsArchived(sessionId: string, isArchived: boolean): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET isArchived = ?
       WHERE session_id = ?`
    ).run(isArchived ? 1 : 0, sessionId);
  },

  /**
   * naru: the sessions the idle sweep may archive — nothing new has been
   * written to them for `idleDays`.
   *
   * The age is measured in SQLite rather than in JS so the comparison uses the
   * same `julianday(COALESCE(updated_at, created_at))` expression every other
   * ordering query here uses: timestamps are written as UTC ISO strings, and a
   * row that somehow has neither falls back to never being idle.
   */
  getIdleActiveSessionIds(idleDays: number): string[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT session_id
         FROM sessions
         WHERE isArchived = 0
           AND is_draft = 0 AND subagent_parent_session_id IS NULL
           AND COALESCE(updated_at, created_at) IS NOT NULL
           AND julianday('now') - julianday(COALESCE(updated_at, created_at)) >= ?
         ORDER BY julianday(COALESCE(updated_at, created_at)) ASC`
      )
      .all(idleDays) as Array<{ session_id: string }>;

    return rows.map((row) => row.session_id);
  },

  /**
   * naru: archives a whole batch in one transaction, for the idle sweep — its
   * first pass on an install that has never archived anything can carry a
   * thousand ids, and a thousand separate writes would each take the lock.
   */
  archiveSessionsByIds(sessionIds: string[]): number {
    if (sessionIds.length === 0) {
      return 0;
    }

    const db = getConnection();
    const archive = db.prepare('UPDATE sessions SET isArchived = 1 WHERE session_id = ? AND isArchived = 0');
    let archived = 0;

    db.transaction(() => {
      for (const sessionId of sessionIds) {
        archived += archive.run(sessionId).changes;
      }
    })();

    return archived;
  },

  /** naru: a draft gets its first message — it becomes a conversation. True when it was a draft. */
  publishDraftSession(sessionId: string): boolean {
    return getConnection()
      .prepare('UPDATE sessions SET is_draft = 0 WHERE session_id = ? AND is_draft = 1')
      .run(sessionId).changes > 0;
  },

  /** naru: drafts nobody sent anything to for `olderThanHours` — the draft sweep deletes them. */
  getAbandonedDraftSessionIds(olderThanHours: number): string[] {
    return (getConnection()
      .prepare(
        `SELECT session_id FROM sessions
         WHERE is_draft = 1
           AND (julianday('now') - julianday(COALESCE(updated_at, created_at))) * 24 >= ?`
      )
      .all(olderThanHours) as Array<{ session_id: string }>).map((row) => row.session_id);
  },

  deleteSessionById(sessionId: string): boolean {
    const db = getConnection();
    return db.prepare('DELETE FROM sessions WHERE session_id = ?').run(sessionId).changes > 0;
  },

  /** Used by the OpenCode synchronizer to remove indexed child sessions by their native id. */
  deleteSessionByProviderSessionId(providerSessionId: string, provider: string): boolean {
    const db = getConnection();
    return db
      .prepare('DELETE FROM sessions WHERE provider_session_id = ? AND provider = ?')
      .run(providerSessionId, provider).changes > 0;
  },

  /**
   * Lists every indexed session that claims a transcript file on disk.
   *
   * Only rows with a `jsonl_path` are returned, which deliberately excludes
   * app-created sessions still waiting for their first provider write and
   * OpenCode rows (whose transcripts all live inside one shared sqlite file).
   * Used by the session synchronizer to find rows whose transcript has been
   * deleted underneath the index.
   */
  getSessionsWithTranscriptPath(): Array<{ session_id: string; jsonl_path: string }> {
    const db = getConnection();
    return db
      .prepare(
        `SELECT session_id, jsonl_path
         FROM sessions
         WHERE jsonl_path IS NOT NULL AND jsonl_path <> ''`
      )
      .all() as Array<{ session_id: string; jsonl_path: string }>;
  },

  /**
   * naru: repoints one session at the transcript it has been moved to.
   *
   * Claude derives the folder under `~/.claude/projects` from the session's
   * working directory, so a `cd` into a worktree moves the file while the
   * conversation carries on. Only the path moves: `project_path` keeps the
   * session listed under the project the user registered, and `updated_at`
   * stays put because a file being relocated is not activity in the chat.
   */
  updateSessionTranscriptPath(sessionId: string, jsonlPath: string): void {
    const db = getConnection();
    db.prepare('UPDATE sessions SET jsonl_path = ? WHERE session_id = ?').run(jsonlPath, sessionId);
  },
};
