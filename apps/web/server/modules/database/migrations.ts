import { Database } from 'better-sqlite3';

import {
  APP_CONFIG_TABLE_SCHEMA_SQL,
  LAST_SCANNED_AT_SQL,
  NOTIFICATION_CHANNEL_ENDPOINTS_TABLE_SCHEMA_SQL,
  PROJECTS_TABLE_SCHEMA_SQL,
  PROVIDER_MODELS_TABLE_SCHEMA_SQL,
  PUSH_SUBSCRIPTIONS_TABLE_SCHEMA_SQL,
  SESSION_DRAFTS_TABLE_SCHEMA_SQL,
  SUPERSEDED_PROVIDER_SESSIONS_TABLE_SCHEMA_SQL,
  SCHEDULED_MESSAGES_TABLE_SCHEMA_SQL,
  NARU_INFLIGHT_TURNS_TABLE_SCHEMA_SQL,
  NARU_SUBAGENT_RUNS_TABLE_SCHEMA_SQL,
  NARU_BOARD_TABLES_SCHEMA_SQL,
  NARU_WORK_LOG_TABLES_SCHEMA_SQL,
  NARU_SNOOZED_NOTIFICATIONS_TABLE_SCHEMA_SQL,
  SESSIONS_TABLE_SCHEMA_SQL,
  USER_PREFERENCES_TABLE_SCHEMA_SQL,
  USER_NOTIFICATION_PREFERENCES_TABLE_SCHEMA_SQL,
  VAPID_KEYS_TABLE_SCHEMA_SQL,
} from '@/modules/database/schema.js';
import { NARU_BRIEFING_TABLE_SCHEMA_SQL } from '@/modules/database/repositories/briefing.db.js';
import { NARU_BROWSER_HANDOFFS_TABLE_SCHEMA_SQL } from '@/modules/database/repositories/browser-handoffs.db.js';
import { NARU_SIDE_VIEW_TABLES_SCHEMA_SQL } from '@/modules/database/repositories/side-view.db.js';
import { NARU_MAILBOX_TABLES_SCHEMA_SQL } from '@/modules/database/repositories/mailbox.db.js';
import { NARU_SECRETARY_TABLES_SCHEMA_SQL } from '@/modules/database/repositories/secretary.db.js';
import { NARU_DEVICES_TABLES_SCHEMA_SQL } from '@/modules/database/repositories/devices.db.js';
import { NARU_PEER_NOTES_TABLES_SCHEMA_SQL } from '@/modules/database/repositories/peer-notes.db.js';
import { NARU_MEMORY_SNAPSHOTS_SCHEMA_SQL } from '@/modules/database/repositories/memory-snapshots.db.js';
import { NARU_SESSION_HANDOFFS_SCHEMA_SQL } from '@/modules/database/repositories/session-handoffs.db.js';
import { NARU_PAGE_COMMENTS_SCHEMA_SQL } from '@/modules/side-view/page-comments.db.js';

const SQLITE_UUID_SQL = `
lower(hex(randomblob(4))) || '-' ||
lower(hex(randomblob(2))) || '-' ||
lower(hex(randomblob(2))) || '-' ||
lower(hex(randomblob(2))) || '-' ||
lower(hex(randomblob(6)))
`;

type TableInfoRow = {
  name: string;
  pk: number;
};

const addColumnToTableIfNotExists = (
  db: Database,
  tableName: string,
  columnNames: string[],
  columnName: string,
  columnType: string
) => {
  if (!columnNames.includes(columnName)) {
    console.log(`Running migration: Adding ${columnName} column to ${tableName} table`);
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnType}`);
  }
};

const tableExists = (db: Database, tableName: string): boolean =>
  Boolean(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName)
  );

const getTableInfo = (db: Database, tableName: string): TableInfoRow[] =>
  db.prepare(`PRAGMA table_info(${tableName})`).all() as TableInfoRow[];

const migrateLegacySessionNames = (db: Database): void => {
  const hasLegacySessionNamesTable = tableExists(db, 'session_names');
  const hasSessionsTable = tableExists(db, 'sessions');

  if (!hasLegacySessionNamesTable) {
    return;
  }

  if (hasSessionsTable) {
    console.log('Running migration: Merging session_names into sessions');
    db.exec(`
      INSERT INTO sessions (session_id, provider, custom_name, created_at, updated_at)
      SELECT
        session_id,
        COALESCE(provider, 'claude'),
        custom_name,
        COALESCE(created_at, CURRENT_TIMESTAMP),
        COALESCE(updated_at, CURRENT_TIMESTAMP)
      FROM session_names
      WHERE true
      ON CONFLICT(session_id) DO UPDATE SET
        provider = excluded.provider,
        custom_name = COALESCE(excluded.custom_name, sessions.custom_name),
        created_at = COALESCE(sessions.created_at, excluded.created_at),
        updated_at = COALESCE(excluded.updated_at, sessions.updated_at)
    `);
    db.exec('DROP TABLE session_names');
    return;
  }

  console.log('Running migration: Renaming session_names table to sessions');
  db.exec('ALTER TABLE session_names RENAME TO sessions');
};

const migrateLegacyWorkspaceTableIntoProjects = (db: Database): void => {
  db.exec(PROJECTS_TABLE_SCHEMA_SQL);

  if (!tableExists(db, 'workspace_original_paths')) {
    return;
  }

  console.log('Running migration: Migrating workspace_original_paths data into projects');
  db.exec(`
    INSERT INTO projects (project_id, project_path, custom_project_name, isStarred, isArchived)
    SELECT
      CASE
        WHEN workspace_id IS NULL OR trim(workspace_id) = ''
        THEN ${SQLITE_UUID_SQL}
        ELSE workspace_id
      END,
      workspace_path,
      custom_workspace_name,
      COALESCE(isStarred, 0),
      0
    FROM workspace_original_paths
    WHERE workspace_path IS NOT NULL AND trim(workspace_path) <> ''
    ON CONFLICT(project_path) DO UPDATE SET
      custom_project_name = COALESCE(projects.custom_project_name, excluded.custom_project_name),
      isStarred = COALESCE(projects.isStarred, excluded.isStarred)
  `);
};

const rebuildProjectsTableWithPrimaryKeySchema = (db: Database): void => {
  const hasProjectsTable = tableExists(db, 'projects');
  if (!hasProjectsTable) {
    db.exec(PROJECTS_TABLE_SCHEMA_SQL);
    return;
  }

  const projectsTableInfo = getTableInfo(db, 'projects');
  const columnNames = projectsTableInfo.map((column) => column.name);
  const hasProjectIdPrimaryKey = projectsTableInfo.some(
    (column) => column.name === 'project_id' && column.pk === 1,
  );

  if (hasProjectIdPrimaryKey) {
    addColumnToTableIfNotExists(db, 'projects', columnNames, 'custom_project_name', 'TEXT DEFAULT NULL');
    addColumnToTableIfNotExists(db, 'projects', columnNames, 'isStarred', 'BOOLEAN DEFAULT 0');
    addColumnToTableIfNotExists(db, 'projects', columnNames, 'isArchived', 'BOOLEAN DEFAULT 0');
    db.exec(`
      UPDATE projects
      SET project_id = ${SQLITE_UUID_SQL}
      WHERE project_id IS NULL OR trim(project_id) = ''
    `);
    return;
  }

  console.log('Running migration: Rebuilding projects table to enforce project_id primary key');

  const projectPathExpression = columnNames.includes('project_path')
    ? 'project_path'
    : columnNames.includes('workspace_path')
      ? 'workspace_path'
      : 'NULL';

  const customProjectNameExpression = columnNames.includes('custom_project_name')
    ? 'custom_project_name'
    : columnNames.includes('custom_workspace_name')
      ? 'custom_workspace_name'
      : 'NULL';

  const isStarredExpression = columnNames.includes('isStarred') ? 'COALESCE(isStarred, 0)' : '0';

  const isArchivedExpression = columnNames.includes('isArchived') ? 'COALESCE(isArchived, 0)' : '0';

  const projectIdExpression = columnNames.includes('project_id')
    ? `CASE
         WHEN project_id IS NULL OR trim(project_id) = ''
         THEN ${SQLITE_UUID_SQL}
         ELSE project_id
       END`
    : SQLITE_UUID_SQL;

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN TRANSACTION');
    db.exec('DROP TABLE IF EXISTS projects__new');
    db.exec(`
      CREATE TABLE projects__new (
        project_id TEXT PRIMARY KEY NOT NULL,
        project_path TEXT NOT NULL UNIQUE,
        custom_project_name TEXT DEFAULT NULL,
        isStarred BOOLEAN DEFAULT 0,
        isArchived BOOLEAN DEFAULT 0
      )
    `);
    db.exec(`
      WITH source_rows AS (
        SELECT
          ${projectPathExpression} AS project_path,
          ${customProjectNameExpression} AS custom_project_name,
          ${isStarredExpression} AS isStarred,
          ${isArchivedExpression} AS isArchived,
          ${projectIdExpression} AS candidate_project_id,
          rowid AS source_rowid
        FROM projects
        WHERE ${projectPathExpression} IS NOT NULL AND trim(${projectPathExpression}) <> ''
      ),
      deduped_paths AS (
        SELECT
          project_path,
          custom_project_name,
          isStarred,
          isArchived,
          candidate_project_id,
          source_rowid,
          ROW_NUMBER() OVER (PARTITION BY project_path ORDER BY source_rowid) AS project_path_rank
        FROM source_rows
      ),
      prepared_rows AS (
        SELECT
          CASE
            WHEN ROW_NUMBER() OVER (PARTITION BY candidate_project_id ORDER BY source_rowid) = 1
            THEN candidate_project_id
            ELSE ${SQLITE_UUID_SQL}
          END AS project_id,
          project_path,
          custom_project_name,
          isStarred,
          isArchived
        FROM deduped_paths
        WHERE project_path_rank = 1
      )
      INSERT INTO projects__new (
        project_id,
        project_path,
        custom_project_name,
        isStarred,
        isArchived
      )
      SELECT
        project_id,
        project_path,
        custom_project_name,
        isStarred,
        isArchived
      FROM prepared_rows
    `);
    db.exec('DROP TABLE projects');
    db.exec('ALTER TABLE projects__new RENAME TO projects');
    db.exec('COMMIT');
  } catch (migrationError) {
    db.exec('ROLLBACK');
    throw migrationError;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
};

const rebuildSessionsTableWithProjectSchema = (db: Database): void => {
  const hasSessions = tableExists(db, 'sessions');
  if (!hasSessions) {
    db.exec(SESSIONS_TABLE_SCHEMA_SQL);
    return;
  }

  const sessionsTableInfo = getTableInfo(db, 'sessions');
  const columnNames = sessionsTableInfo.map((column) => column.name);
  const primaryKeyColumns = sessionsTableInfo
    .filter((column) => column.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((column) => column.name);

  const shouldRebuild =
    !columnNames.includes('project_path') ||
    primaryKeyColumns.length !== 1 ||
    primaryKeyColumns[0] !== 'session_id' ||
    !columnNames.includes('provider');

  if (!shouldRebuild) {
    addColumnToTableIfNotExists(db, 'sessions', columnNames, 'jsonl_path', 'TEXT');
    addColumnToTableIfNotExists(db, 'sessions', columnNames, 'isArchived', 'BOOLEAN DEFAULT 0');
    addColumnToTableIfNotExists(db, 'sessions', columnNames, 'created_at', 'DATETIME');
    addColumnToTableIfNotExists(db, 'sessions', columnNames, 'updated_at', 'DATETIME');
    db.exec('UPDATE sessions SET isArchived = COALESCE(isArchived, 0)');
    db.exec('UPDATE sessions SET created_at = COALESCE(created_at, CURRENT_TIMESTAMP)');
    db.exec('UPDATE sessions SET updated_at = COALESCE(updated_at, CURRENT_TIMESTAMP)');
    return;
  }

  console.log('Running migration: Rebuilding sessions table to project-based schema');

  const projectPathExpression = columnNames.includes('project_path')
    ? 'project_path'
    : columnNames.includes('workspace_path')
      ? 'workspace_path'
      : 'NULL';

  const providerExpression = columnNames.includes('provider')
    ? "COALESCE(provider, 'claude')"
    : "'claude'";

  const customNameExpression = columnNames.includes('custom_name')
    ? 'custom_name'
    : 'NULL';

  const jsonlPathExpression = columnNames.includes('jsonl_path')
    ? 'jsonl_path'
    : 'NULL';

  const isArchivedExpression = columnNames.includes('isArchived')
    ? 'COALESCE(isArchived, 0)'
    : '0';

  const createdAtExpression = columnNames.includes('created_at')
    ? 'COALESCE(created_at, CURRENT_TIMESTAMP)'
    : 'CURRENT_TIMESTAMP';

  const updatedAtExpression = columnNames.includes('updated_at')
    ? 'COALESCE(updated_at, CURRENT_TIMESTAMP)'
    : 'CURRENT_TIMESTAMP';

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN TRANSACTION');
    db.exec('DROP TABLE IF EXISTS sessions__new');
    db.exec(`
      CREATE TABLE sessions__new (
        session_id TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'claude',
        custom_name TEXT,
        project_path TEXT,
        jsonl_path TEXT,
        isArchived BOOLEAN DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (session_id),
        FOREIGN KEY (project_path) REFERENCES projects(project_path)
        ON DELETE SET NULL
        ON UPDATE CASCADE
      )
    `);
    db.exec(`
      WITH source_rows AS (
        SELECT
          session_id,
          ${providerExpression} AS provider,
          ${customNameExpression} AS custom_name,
          ${projectPathExpression} AS project_path,
          ${jsonlPathExpression} AS jsonl_path,
          ${isArchivedExpression} AS isArchived,
          ${createdAtExpression} AS created_at,
          ${updatedAtExpression} AS updated_at,
          rowid AS source_rowid
        FROM sessions
        WHERE session_id IS NOT NULL AND trim(session_id) <> ''
      ),
      ranked_rows AS (
        SELECT
          session_id,
          provider,
          custom_name,
          project_path,
          jsonl_path,
          isArchived,
          created_at,
          updated_at,
          ROW_NUMBER() OVER (
            PARTITION BY session_id
            ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, source_rowid DESC
          ) AS session_rank
        FROM source_rows
      )
      INSERT INTO sessions__new (
        session_id,
        provider,
        custom_name,
        project_path,
        jsonl_path,
        isArchived,
        created_at,
        updated_at
      )
      SELECT
        session_id,
        provider,
        custom_name,
        project_path,
        jsonl_path,
        isArchived,
        created_at,
        updated_at
      FROM ranked_rows
      WHERE session_rank = 1
    `);
    db.exec('DROP TABLE sessions');
    db.exec('ALTER TABLE sessions__new RENAME TO sessions');
    db.exec('COMMIT');
  } catch (migrationError) {
    db.exec('ROLLBACK');
    throw migrationError;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
};

/**
 * Adds the `provider_session_id` mapping column used by the session gateway.
 *
 * Rows that existed before this migration were always keyed directly by the
 * provider-native session id, so backfilling `provider_session_id` with
 * `session_id` keeps every legacy row resolvable through the new mapping.
 */
const addProviderSessionIdMapping = (db: Database): void => {
  const sessionsTableInfo = getTableInfo(db, 'sessions');
  const columnNames = sessionsTableInfo.map((column) => column.name);

  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'provider_session_id', 'TEXT');
  db.exec(`
    UPDATE sessions
    SET provider_session_id = session_id
    WHERE provider_session_id IS NULL
  `);
};

/**
 * Adds the `forked_from_session_id` column recording where a branched session
 * came from.
 *
 * Nothing is backfilled: a session that predates forking was not forked.
 */
/**
 * Adds the transcript path to the superseded-session record.
 *
 * Only rows written before this column existed lack it, and there is nothing
 * to backfill from — the session stopped pointing at that file when the row
 * was created — so they keep a NULL and the delete path skips them.
 */
const addSupersededTranscriptPathColumn = (db: Database): void => {
  const columnNames = getTableInfo(db, 'superseded_provider_sessions').map((column) => column.name);
  addColumnToTableIfNotExists(db, 'superseded_provider_sessions', columnNames, 'jsonl_path', 'TEXT');
};

const addScheduledMessageRepeatColumn = (db: Database): void => {
  const columnNames = getTableInfo(db, 'scheduled_messages').map((column) => column.name);
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'repeat_every_minutes', 'INTEGER');
  // naru (M11): additive, so an existing hub DB keeps every row as it was.
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'repeat_kind', 'TEXT');
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'repeat_time', 'TEXT');
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'created_by', 'TEXT');
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'missed_at', 'DATETIME');
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'repeat_weekday', 'INTEGER');
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'repeat_weekdays', 'TEXT');
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'repeat_cron', 'TEXT');
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'session_mode', "TEXT NOT NULL DEFAULT 'reuse'");
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'worktree_enabled', 'INTEGER NOT NULL DEFAULT 0');
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'paused_at', 'DATETIME');
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'max_runs', 'INTEGER');
  addColumnToTableIfNotExists(db, 'scheduled_messages', columnNames, 'run_count', 'INTEGER NOT NULL DEFAULT 0');
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduled_message_runs (
      id TEXT PRIMARY KEY,
      schedule_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      provider TEXT,
      model TEXT,
      worktree_branch TEXT,
      error TEXT,
      started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      finished_at DATETIME
    );
    CREATE INDEX IF NOT EXISTS idx_scheduled_message_runs_schedule
      ON scheduled_message_runs(schedule_id, started_at DESC);
  `);
};

const addForkedFromSessionIdColumn = (db: Database): void => {
  const columnNames = getTableInfo(db, 'sessions').map((column) => column.name);
  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'forked_from_session_id', 'TEXT');
};

/**
 * naru: adds `name_source`, who set a session's `custom_name`.
 *
 * Nothing is backfilled here: telling a name the user typed from one copied
 * out of the first prompt needs the transcript, so the Claude synchronizer
 * classifies NULL rows the next time it reads each file.
 */
const addSessionNameSourceColumn = (db: Database): void => {
  const columnNames = getTableInfo(db, 'sessions').map((column) => column.name);
  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'name_source', 'TEXT');
};

/**
 * naru (2026-12-08): adds `is_draft`. Returns true when the column is new, so
 * the sessions left empty before it (see markEmptySessionsAsDrafts) are
 * swept up once.
 */
const addSessionDraftColumn = (db: Database): boolean => {
  const columnNames = getTableInfo(db, 'sessions').map((column) => column.name);
  if (columnNames.includes('is_draft')) return false;
  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'is_draft', 'INTEGER NOT NULL DEFAULT 0');
  return true;
};

/** naru (cross-model-subagents): the parent of a conversation another one handed work with run_agent. */
const addSessionSubagentParentColumn = (db: Database): void => {
  const columnNames = getTableInfo(db, 'sessions').map((column) => column.name);
  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'subagent_parent_session_id', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_subagent_parent ON sessions(subagent_parent_session_id)');
};

/**
 * naru (2026-12-08): conversations that were opened and never sent anything —
 * no transcript, no turn, still "Untitled …" — become drafts, so they leave the
 * lists and the draft sweep deletes them a day later. The phone made one each
 * time "새 작업" was pressed and left (90 on the hub that day).
 */
const markEmptySessionsAsDrafts = (db: Database): number =>
  db.prepare(
    `UPDATE sessions SET is_draft = 1
     WHERE provider IN ('claude', 'codex', 'gemini')
       AND (jsonl_path IS NULL OR jsonl_path = '')
       AND (custom_name IS NULL OR trim(custom_name) = '' OR custom_name LIKE 'Untitled %')
       AND forked_from_session_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM work_log WHERE work_log.session_id = sessions.session_id)`
  ).run().changes;

/**
 * Adds the `model` column that records which model each session runs with.
 *
 * Left NULL for pre-existing rows on purpose: the model resolver falls back to
 * the provider-native lookup for sessions the app has never sent on, so a
 * backfilled guess would only mask the real value.
 */
/**
 * naru (M3, docs/specs/multi-machine.md §4): projects the user registered
 * (sidebar) versus folders only seen because a session ran there, plus the
 * sidebar's section, order, icon and colour. When the column is first added,
 * starred projects count as registered; everything else waits to be added.
 */
const addNaruProjectColumns = (db: Database): void => {
  const columnNames = getTableInfo(db, 'projects').map((column) => column.name);
  const isFirstRun = !columnNames.includes('isRegistered');
  addColumnToTableIfNotExists(db, 'projects', columnNames, 'isRegistered', 'BOOLEAN DEFAULT 0');
  addColumnToTableIfNotExists(db, 'projects', columnNames, 'section', 'TEXT');
  addColumnToTableIfNotExists(db, 'projects', columnNames, 'sort_order', 'INTEGER');
  addColumnToTableIfNotExists(db, 'projects', columnNames, 'icon', 'TEXT');
  addColumnToTableIfNotExists(db, 'projects', columnNames, 'color', 'TEXT');
  // M4: auto-complete cards Claude closes with evidence (off by default).
  addColumnToTableIfNotExists(db, 'projects', columnNames, 'autoCompleteCards', 'BOOLEAN DEFAULT 0');
  // naru (2026-11-27): when the star was set, so the sidebar's project rail keeps
  // starred projects in the order they were starred (NULL for stars set before).
  addColumnToTableIfNotExists(db, 'projects', columnNames, 'starred_at', 'TEXT');
  if (isFirstRun) {
    db.exec('UPDATE projects SET isRegistered = 1 WHERE isStarred = 1');
  }
};

const addSessionModelColumn = (db: Database): void => {
  const sessionsTableInfo = getTableInfo(db, 'sessions');
  const columnNames = sessionsTableInfo.map((column) => column.name);

  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'model', 'TEXT');
};

/**
 * Adds the `effort` column that records a session's reasoning-effort choice.
 *
 * Existing rows stay NULL so clients can continue falling back to their
 * per-provider preference until the user selects an effort or sends a turn.
 */
const addSessionEffortColumn = (db: Database): void => {
  const sessionsTableInfo = getTableInfo(db, 'sessions');
  const columnNames = sessionsTableInfo.map((column) => column.name);

  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'effort', 'TEXT');
  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'codex_speed', 'TEXT');
  addColumnToTableIfNotExists(db, 'sessions', columnNames, 'fast_mode', 'INTEGER');
};

/**
 * Adds the reasoning-effort metadata columns to the custom-model library.
 *
 * Existing rows stay NULL on purpose: no effort levels were ever declared for
 * them, and a guessed list could offer levels the model rejects. Those models
 * keep hiding the composer's Reasoning section until the user declares levels.
 */
const addProviderModelEffortColumns = (db: Database): void => {
  const columnNames = getTableInfo(db, 'provider_models').map((column) => column.name);
  addColumnToTableIfNotExists(db, 'provider_models', columnNames, 'effort_values', 'TEXT DEFAULT NULL');
  addColumnToTableIfNotExists(db, 'provider_models', columnNames, 'effort_default', 'TEXT DEFAULT NULL');
};

/**
 * Rebuilds `provider_models` when an older database still carries a CHECK
 * constraint that predates the `gemini` provider.
 */
const migrateProviderModelsCheckConstraint = (db: Database): void => {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'provider_models'")
    .get() as { sql?: string } | undefined;
  if (!row?.sql || row.sql.includes("'gemini'")) {
    return;
  }

  console.log('Running migration: Updating provider_models CHECK constraint to allow gemini');
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN TRANSACTION');
    db.exec('DROP TABLE IF EXISTS provider_models__new');
    db.exec(`
      CREATE TABLE provider_models__new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL CHECK (provider IN ('claude', 'cursor', 'codex', 'opencode', 'gemini')),
        model_id TEXT NOT NULL,
        model_name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        effort_values TEXT DEFAULT NULL,
        effort_default TEXT DEFAULT NULL,
        UNIQUE(provider, model_id)
      )
    `);
    db.exec(`
      INSERT INTO provider_models__new (
        id, provider, model_id, model_name, sort_order, created_at, updated_at, effort_values, effort_default
      )
      SELECT
        id, provider, model_id, model_name, sort_order, created_at, updated_at, effort_values, effort_default
      FROM provider_models
    `);
    db.exec('DROP TABLE provider_models');
    db.exec('ALTER TABLE provider_models__new RENAME TO provider_models');
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_provider_models_provider_order
      ON provider_models(provider, sort_order, id)
    `);
    db.exec('COMMIT');
  } catch (migrationError) {
    db.exec('ROLLBACK');
    throw migrationError;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
};

const ensureProjectsForSessionPaths = (db: Database): void => {
  if (!tableExists(db, 'sessions')) {
    return;
  }

  db.exec(`
    INSERT INTO projects (project_id, project_path, custom_project_name, isStarred, isArchived)
    SELECT
      ${SQLITE_UUID_SQL},
      project_path,
      NULL,
      0,
      0
    FROM sessions
    WHERE project_path IS NOT NULL AND trim(project_path) <> ''
    ON CONFLICT(project_path) DO NOTHING
  `);
};

/**
 * naru (2026-11-22, specs/gemini-agy.md A-1): Gemini sessions recorded a model
 * name with the effort baked in (`gemini-4-neon-high`), which the picker no
 * longer lists — the catalog groups those into one model with a Reasoning menu,
 * because agy rejects a suffixed name together with `--effort`. The recorded
 * selection is split the same way, so an existing conversation keeps the exact
 * model and depth it was running and the picker can show its name.
 */
const splitGeminiSessionModelEffort = (db: Database): void => {
  if (!tableExists(db, 'sessions')) {
    return;
  }
  const columns = getTableInfo(db, 'sessions').map((column) => column.name);
  if (!columns.includes('model') || !columns.includes('effort')) {
    return;
  }

  const rows = db.prepare(
    `SELECT session_id, model FROM sessions
     WHERE provider = 'gemini' AND model IS NOT NULL AND model <> ''`,
  ).all() as Array<{ session_id: string; model: string }>;
  const update = db.prepare('UPDATE sessions SET model = ?, effort = ? WHERE session_id = ?');
  let changed = 0;
  for (const row of rows) {
    const match = /^(.+)-(low|medium|high|xhigh|max)$/i.exec(row.model.trim());
    if (!match) {
      continue;
    }
    update.run(match[1], match[2].toLowerCase(), row.session_id);
    changed += 1;
  }
  if (changed > 0) {
    console.log(`Running migration: split ${changed} Gemini session model name(s) into model + effort`);
  }
};

export const runMigrations = (db: Database) => {
  try {
    const usersTableInfo = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
    const userColumnNames = usersTableInfo.map((column) => column.name);

    addColumnToTableIfNotExists(db, 'users', userColumnNames, 'git_name', 'TEXT');
    addColumnToTableIfNotExists(db, 'users', userColumnNames, 'git_email', 'TEXT');
    addColumnToTableIfNotExists(
      db,
      'users',
      userColumnNames,
      'has_completed_onboarding',
      'BOOLEAN DEFAULT 0'
    );

    db.exec(APP_CONFIG_TABLE_SCHEMA_SQL);
    db.exec(USER_NOTIFICATION_PREFERENCES_TABLE_SCHEMA_SQL);
    db.exec(VAPID_KEYS_TABLE_SCHEMA_SQL);
    db.exec(PUSH_SUBSCRIPTIONS_TABLE_SCHEMA_SQL);
    db.exec('CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON push_subscriptions(user_id)');
    db.exec(NOTIFICATION_CHANNEL_ENDPOINTS_TABLE_SCHEMA_SQL);
    db.exec('CREATE INDEX IF NOT EXISTS idx_notification_channel_endpoints_user_channel ON notification_channel_endpoints(user_id, channel)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_notification_channel_endpoints_enabled ON notification_channel_endpoints(enabled)');
    db.exec(PROVIDER_MODELS_TABLE_SCHEMA_SQL);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_provider_models_provider_order
      ON provider_models(provider, sort_order, id)
    `);
    addProviderModelEffortColumns(db);
    migrateProviderModelsCheckConstraint(db);
    db.exec(USER_PREFERENCES_TABLE_SCHEMA_SQL);
    db.exec(SESSION_DRAFTS_TABLE_SCHEMA_SQL);
    db.exec(SUPERSEDED_PROVIDER_SESSIONS_TABLE_SCHEMA_SQL);
    addSupersededTranscriptPathColumn(db);

    db.exec(PROJECTS_TABLE_SCHEMA_SQL);
    rebuildProjectsTableWithPrimaryKeySchema(db);

    migrateLegacyWorkspaceTableIntoProjects(db);
    rebuildSessionsTableWithProjectSchema(db);
    migrateLegacySessionNames(db);
    addProviderSessionIdMapping(db);
    addSessionModelColumn(db);
    addSessionEffortColumn(db);
    addForkedFromSessionIdColumn(db);
    addSessionNameSourceColumn(db);
    const draftColumnAdded = addSessionDraftColumn(db);
    addSessionSubagentParentColumn(db);
    ensureProjectsForSessionPaths(db);
    addNaruProjectColumns(db);
    db.exec(SCHEDULED_MESSAGES_TABLE_SCHEMA_SQL);
    addScheduledMessageRepeatColumn(db);
    db.exec(NARU_INFLIGHT_TURNS_TABLE_SCHEMA_SQL);
    db.exec(NARU_SUBAGENT_RUNS_TABLE_SCHEMA_SQL);
    db.exec(NARU_BOARD_TABLES_SCHEMA_SQL);
    db.exec(NARU_WORK_LOG_TABLES_SCHEMA_SQL);
    if (draftColumnAdded) {
      const drafts = markEmptySessionsAsDrafts(db);
      if (drafts > 0) console.log(`[naru] ${drafts} empty session(s) became drafts`);
    }
    // M10 step 2: the text rule's "asks the user" flag. Logs made before it are
    // read once more from the start (the summarizer's columns are kept).
    const workLogColumns = (db.prepare('PRAGMA table_info(work_log)').all() as { name: string }[]).map((column) => column.name);
    if (!workLogColumns.includes('asks_user')) {
      addColumnToTableIfNotExists(db, 'work_log', workLogColumns, 'asks_user', 'INTEGER NOT NULL DEFAULT 0');
      db.exec('DELETE FROM work_log_files');
    }
    // M11 (everyday-flow §5.7, §5.8): the turn's anchor (its prompt row's uuid) and
    // preview links. Transcripts are read once more from the start to fill them
    // — the startup backfill covers the last 7 days, older ones when they change.
    // Only the parser's columns are rewritten; summaries stay.
    const workLogColumnsNow = (db.prepare('PRAGMA table_info(work_log)').all() as { name: string }[]).map((column) => column.name);
    if (!workLogColumnsNow.includes('anchor')) {
      addColumnToTableIfNotExists(db, 'work_log', workLogColumnsNow, 'anchor', 'TEXT');
      addColumnToTableIfNotExists(db, 'work_log', workLogColumnsNow, 'links', "TEXT NOT NULL DEFAULT '[]'");
      db.exec('DELETE FROM work_log_files');
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_work_log_anchor ON work_log(session_id, anchor)');
    // flow-risky (naru-android plan 2026-11-24-sec-ledger §4): the last reply's tail and the "asks a hard-to-undo
    // decision" flags. Transcripts are read once more from the start to fill them for the last 7 days (summaries stay).
    const workLogColumnsRisky = (db.prepare('PRAGMA table_info(work_log)').all() as { name: string }[]).map((column) => column.name);
    if (!workLogColumnsRisky.includes('risky')) {
      addColumnToTableIfNotExists(db, 'work_log', workLogColumnsRisky, 'answer_tail', 'TEXT');
      addColumnToTableIfNotExists(db, 'work_log', workLogColumnsRisky, 'risky', 'INTEGER NOT NULL DEFAULT 0');
      addColumnToTableIfNotExists(db, 'work_log', workLogColumnsRisky, 'risky_model', 'INTEGER');
      db.exec('DELETE FROM work_log_files');
    }
    // M15 (deck.md §6.1.1): the deck strip's own short title and line, written by the
    // same summary call. Old digests keep them empty until their next summary.
    const digestColumns = (db.prepare('PRAGMA table_info(session_digest)').all() as { name: string }[]).map((column) => column.name);
    addColumnToTableIfNotExists(db, 'session_digest', digestColumns, 'deck_head', 'TEXT');
    addColumnToTableIfNotExists(db, 'session_digest', digestColumns, 'deck_line', 'TEXT');
    db.exec(NARU_SNOOZED_NOTIFICATIONS_TABLE_SCHEMA_SQL);
    // M11 (everyday-flow §5.9): the morning briefing, one row per day.
    db.exec(NARU_BRIEFING_TABLE_SCHEMA_SQL);
    // M13 (browser-login §6.4): logins Claude handed to the user.
    db.exec(NARU_BROWSER_HANDOFFS_TABLE_SCHEMA_SQL);
    // M17 (side-view.md §5.1–§5.2): which tabs a session opened, and its side view's open/closed state.
    db.exec(NARU_SIDE_VIEW_TABLES_SCHEMA_SQL);
    // M16 (channels.md): the mailbox — outside news fetched from the user's Cloudflare Worker.
    db.exec(NARU_MAILBOX_TABLES_SCHEMA_SQL);
    // Voice secretary (secretary.md §기록, "log"): one row per utterance the secretary received. The public stub has an empty string here, so it is skipped.
    if (NARU_SECRETARY_TABLES_SCHEMA_SQL.trim()) {
      db.exec(NARU_SECRETARY_TABLES_SCHEMA_SQL);
      // sec-presets: metadata of a message the secretary sent (source, how it was passed on, the transcribed original). Nothing is appended to the
      // message itself
      addColumnToTableIfNotExists(db, 'secretary_dispatches', (db.prepare('PRAGMA table_info(secretary_dispatches)').all() as { name: string }[]).map((c) => c.name), 'relay', 'TEXT');
      // sec-orch-gate: who sent it, the work taken on, the scope held, and when it started asking
      {
        const dispatchCols = (db.prepare('PRAGMA table_info(secretary_dispatches)').all() as { name: string }[]).map((c) => c.name);
        addColumnToTableIfNotExists(db, 'secretary_dispatches', dispatchCols, 'sender', "TEXT NOT NULL DEFAULT 'front'");
        addColumnToTableIfNotExists(db, 'secretary_dispatches', dispatchCols, 'run', 'TEXT');
        const orchCols = (db.prepare('PRAGMA table_info(secretary_orch_runs)').all() as { name: string }[]).map((c) => c.name);
        addColumnToTableIfNotExists(db, 'secretary_orch_runs', orchCols, 'scope', "TEXT NOT NULL DEFAULT '[]'");
        addColumnToTableIfNotExists(db, 'secretary_orch_runs', orchCols, 'asked_at', 'TEXT');
      }
      // sec-ledger-alert (B6): when a promise is due, when it was brought up aloud, and how many times
      {
        const itemCols = (db.prepare('PRAGMA table_info(secretary_items)').all() as { name: string }[]).map((c) => c.name);
        addColumnToTableIfNotExists(db, 'secretary_items', itemCols, 'due_at', 'TEXT');
        addColumnToTableIfNotExists(db, 'secretary_items', itemCols, 'nudged_at', 'TEXT');
        addColumnToTableIfNotExists(db, 'secretary_items', itemCols, 'nudges', 'INTEGER NOT NULL DEFAULT 0');
      }
      // phone-isolation (2026-12-08): the phone and lane of each secretary utterance, so a sandbox phone's utterances stay out of the real log
      {
        const turnCols = (db.prepare('PRAGMA table_info(secretary_turns)').all() as { name: string }[]).map((c) => c.name);
        addColumnToTableIfNotExists(db, 'secretary_turns', turnCols, 'device', 'TEXT');
        addColumnToTableIfNotExists(db, 'secretary_turns', turnCols, 'lane', 'TEXT');
      }
    }
    // sec-devices (secretary.md §기기, "devices"): the hub's device list and new-device codes; a revoked device's token is refused. Sessions a sandbox
    // phone made (phone-isolation) are here too
    db.exec(NARU_DEVICES_TABLES_SCHEMA_SQL);
    // naru (docs/specs/claude-tools.md §2.3): notes Claude sessions leave each other.
    db.exec(NARU_PEER_NOTES_TABLES_SCHEMA_SQL);
    // naru (docs/specs/memory.md §4.2): the memory index each conversation began with.
    db.exec(NARU_MEMORY_SNAPSHOTS_SCHEMA_SQL);
    // naru (cross-provider session handoff): context carried when continuing a session on another AI.
    db.exec(NARU_SESSION_HANDOFFS_SCHEMA_SQL);
    // naru (docs/specs/handoff-summary.md): the brief is written by the target AI in the background.
    {
      const handoffCols = (db.prepare('PRAGMA table_info(naru_session_handoffs)').all() as { name: string }[]).map((c) => c.name);
      addColumnToTableIfNotExists(db, 'naru_session_handoffs', handoffCols, 'summary_status', "TEXT NOT NULL DEFAULT 'none'");
      addColumnToTableIfNotExists(db, 'naru_session_handoffs', handoffCols, 'summary_text', 'TEXT');
      addColumnToTableIfNotExists(db, 'naru_session_handoffs', handoffCols, 'summary_error', 'TEXT');
      addColumnToTableIfNotExists(db, 'naru_session_handoffs', handoffCols, 'transcript_path', 'TEXT');
      addColumnToTableIfNotExists(db, 'naru_session_handoffs', handoffCols, 'summary_done_at', 'TEXT');
    }
    // naru (T3c): persistent page comments anchored per project URL.
    db.exec(NARU_PAGE_COMMENTS_SCHEMA_SQL);
    // M16 step 3: automatic work — the global stop switch and which rule started an item.
    addColumnToTableIfNotExists(db, 'mailbox_config', (db.prepare('PRAGMA table_info(mailbox_config)').all() as { name: string }[]).map((c) => c.name), 'auto_paused', 'INTEGER NOT NULL DEFAULT 0');
    addColumnToTableIfNotExists(db, 'mailbox_items', (db.prepare('PRAGMA table_info(mailbox_items)').all() as { name: string }[]).map((c) => c.name), 'rule_id', 'TEXT');
    // naru (T4): optional git worktree isolation columns on naru_subagent_runs.
    if (tableExists(db, 'naru_subagent_runs')) {
      const subCols = (db.prepare('PRAGMA table_info(naru_subagent_runs)').all() as { name: string }[]).map((c) => c.name);
      addColumnToTableIfNotExists(db, 'naru_subagent_runs', subCols, 'effort', 'TEXT');
      addColumnToTableIfNotExists(db, 'naru_subagent_runs', subCols, 'worktree_path', 'TEXT');
      addColumnToTableIfNotExists(db, 'naru_subagent_runs', subCols, 'worktree_branch', 'TEXT');
      addColumnToTableIfNotExists(db, 'naru_subagent_runs', subCols, 'worktree_base_commit', 'TEXT');
      addColumnToTableIfNotExists(db, 'naru_subagent_runs', subCols, 'worktree_cleanup_status', 'TEXT');
      addColumnToTableIfNotExists(db, 'naru_subagent_runs', subCols, 'worktree_diff_stat', 'TEXT');
      addColumnToTableIfNotExists(db, 'naru_subagent_runs', subCols, 'worktree_commits', 'INTEGER NOT NULL DEFAULT 0');
    }
    // naru (worktree-parity-and-defaults): persisted mid-session worktree mapping for Codex / Gemini.
    {
      const sessionCols = (db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).map((c) => c.name);
      addColumnToTableIfNotExists(db, 'sessions', sessionCols, 'prepared_worktree_path', 'TEXT');
      addColumnToTableIfNotExists(db, 'sessions', sessionCols, 'prepared_worktree_branch', 'TEXT');
    }

    db.exec('CREATE INDEX IF NOT EXISTS idx_session_ids_lookup ON sessions(session_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_provider_session_id ON sessions(provider_session_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_project_path ON sessions(project_path)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_forked_from ON sessions(forked_from_session_id)');
    // The due-message poll runs on a timer; without this it table-scans.
    db.exec('CREATE INDEX IF NOT EXISTS idx_scheduled_messages_due ON scheduled_messages(status, scheduled_for)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_scheduled_messages_session ON scheduled_messages(session_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_is_archived ON sessions(isArchived)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_projects_is_starred ON projects(isStarred)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_projects_is_archived ON projects(isArchived)');

    db.exec('DROP INDEX IF EXISTS idx_session_names_lookup');
    db.exec('DROP INDEX IF EXISTS idx_sessions_workspace_path');
    db.exec('DROP INDEX IF EXISTS idx_workspace_original_paths_is_starred');
    db.exec('DROP INDEX IF EXISTS idx_workspace_original_paths_workspace_id');

    if (tableExists(db, 'workspace_original_paths')) {
      console.log('Running migration: Dropping legacy workspace_original_paths table');
      db.exec('DROP TABLE workspace_original_paths');
    }

    splitGeminiSessionModelEffort(db);

    db.exec(LAST_SCANNED_AT_SQL);
    console.log('Database migrations completed successfully');
  } catch (error: any) {
    console.error('Error running migrations:', error.message);
    throw error;
  }
};
