const USER_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_login DATETIME,
    is_active BOOLEAN DEFAULT 1,
    git_name TEXT,
    git_email TEXT,
    has_completed_onboarding BOOLEAN DEFAULT 0
);
`;

export const API_KEYS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS api_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    key_name TEXT NOT NULL,
    api_key TEXT UNIQUE NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_used DATETIME,
    is_active BOOLEAN DEFAULT 1,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

export const USER_CREDENTIALS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS user_credentials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    credential_name TEXT NOT NULL,
    credential_type TEXT NOT NULL, -- 'github_token', 'gitlab_token', 'bitbucket_token', etc.
    credential_value TEXT NOT NULL,
    description TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    is_active BOOLEAN DEFAULT 1,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

export const USER_NOTIFICATION_PREFERENCES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS user_notification_preferences (
    user_id INTEGER PRIMARY KEY,
    preferences_json TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

export const VAPID_KEYS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS vapid_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_key TEXT NOT NULL,
    private_key TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`;

export const PUSH_SUBSCRIPTIONS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    keys_p256dh TEXT NOT NULL,
    keys_auth TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

export const NOTIFICATION_CHANNEL_ENDPOINTS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS notification_channel_endpoints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    channel TEXT NOT NULL,
    endpoint_id TEXT NOT NULL,
    label TEXT,
    metadata_json TEXT,
    enabled BOOLEAN DEFAULT 1,
    last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, channel, endpoint_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

export const PROJECTS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
    project_id TEXT PRIMARY KEY NOT NULL,
    project_path TEXT NOT NULL UNIQUE,
    custom_project_name TEXT DEFAULT NULL,
    isStarred BOOLEAN DEFAULT 0,
    isArchived BOOLEAN DEFAULT 0
);
`;

export const SCHEDULED_MESSAGES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS scheduled_messages (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    content TEXT NOT NULL,
    -- Composer preferences (model, effort, permission mode, attachments) as
    -- they were when the message was scheduled, so it runs the way the user
    -- set it up rather than however the session is configured hours later.
    options TEXT NOT NULL DEFAULT '{}',
    -- UTC. The client sends an absolute instant so the schedule does not move
    -- when the user changes time zone between scheduling and firing.
    scheduled_for DATETIME NOT NULL,
    -- pending | sent | failed | cancelled | missed (naru M11)
    status TEXT NOT NULL DEFAULT 'pending',
    -- Why a failed one failed, shown next to it in the composer.
    failure_reason TEXT,
    -- Minutes between sends for a repeating message; NULL for a one-shot.
    repeat_every_minutes INTEGER,
    -- naru (M11): clock repeat in this computer's local time. 'daily' | 'weekdays', with 'HH:MM'.
    repeat_kind TEXT,
    repeat_time TEXT,
    -- naru (M11): who set it — 'user' (screen) | 'claude' (naru schedule_message tool). NULL = user.
    created_by TEXT,
    -- naru (M11): the slot that was not sent because the computer was off or the server down.
    missed_at DATETIME,
    -- naru (일정 화면): the weekday of a 'weekly' repeat (0 = Sunday), set while paused, and a run limit.
    repeat_weekday INTEGER,
    repeat_weekdays TEXT,
    repeat_cron TEXT,
    session_mode TEXT NOT NULL DEFAULT 'reuse',
    worktree_enabled INTEGER NOT NULL DEFAULT 0,
    paused_at DATETIME,
    max_runs INTEGER,
    run_count INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
);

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
`;

// naru (M2 turn recovery): one row per Claude turn while it runs. A row left
// behind means the server died mid-turn; startup turns it into a "이어서" resume.
export const NARU_INFLIGHT_TURNS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS naru_inflight_turns (
    session_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    run_id TEXT NOT NULL,
    -- The run's permission mode, tools settings, model and effort (JSON).
    options TEXT NOT NULL DEFAULT '{}',
    started_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`;

// naru (docs/specs/cross-model-subagents.md): one row per run_agent call — work one
// conversation handed another AI. The child conversation is a hidden session; this row is
// its card in the parent's agent rail and the report the parent is woken with.
export const NARU_SUBAGENT_RUNS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS naru_subagent_runs (
    id TEXT PRIMARY KEY,
    parent_session_id TEXT NOT NULL,
    child_session_id TEXT NOT NULL,
    user_id INTEGER,
    -- The parent's permission mode, tools settings, model and effort when it called (JSON).
    parent_options TEXT NOT NULL DEFAULT '{}',
    provider TEXT NOT NULL,
    model TEXT,
    effort TEXT,
    role TEXT NOT NULL,
    prompt TEXT NOT NULL,
    -- running | completed | failed | stopped | interrupted
    status TEXT NOT NULL DEFAULT 'running',
    result_text TEXT,
    error_message TEXT,
    wake_parent INTEGER NOT NULL DEFAULT 1,
    -- naru (T4): optional git worktree isolation metadata (folder is always removed on finish).
    worktree_path TEXT,
    worktree_branch TEXT,
    worktree_base_commit TEXT,
    worktree_cleanup_status TEXT,
    worktree_diff_stat TEXT,
    worktree_commits INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    woken_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_naru_subagent_runs_parent ON naru_subagent_runs(parent_session_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_naru_subagent_runs_child ON naru_subagent_runs(child_session_id);
`;

// naru (M4, docs/specs/kanban.md §4): one work card per session that naru ran,
// keyed by the app session id. The card body is JSON (purpose, criteria,
// closer, locks, checklist, evidence, decisions, …); state and activity are
// columns for sorting. Transitions are kept separately (bridge recordTransition).
// naru (M6): notifications the user snoozed from the push notification ("remind me
// in 1 hour"); the payload is sent again when due_at passes.
export const NARU_SNOOZED_NOTIFICATIONS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS naru_snoozed_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    payload TEXT NOT NULL,
    due_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_naru_snoozed_due ON naru_snoozed_notifications(due_at);
`;

export const NARU_BOARD_TABLES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS board_cards (
    session_id TEXT PRIMARY KEY,
    project_path TEXT,
    state TEXT NOT NULL DEFAULT 'idle',
    data TEXT NOT NULL DEFAULT '{}',
    last_activity_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_board_cards_project ON board_cards(project_path);
CREATE TABLE IF NOT EXISTS board_transitions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    from_state TEXT,
    to_state TEXT NOT NULL,
    cause TEXT,
    at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_board_transitions_session ON board_transitions(session_id);
`;

/**
 * naru (M10, docs/specs/flow.md §5.1): the work log — one row per turn, built
 * from the session's transcript outside the conversation. `kind`/`head`/`body`,
 * `topic_changed` and `summarized_at` are the summarizer's (step 2) and are
 * never touched when a turn is parsed again.
 * `work_log_files` remembers, per transcript, where its last (possibly still
 * open) turn starts, so a change re-reads only that turn and what follows.
 */
export const NARU_WORK_LOG_TABLES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS work_log (
    session_id TEXT NOT NULL,
    turn_index INTEGER NOT NULL,
    project_path TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    ask TEXT NOT NULL DEFAULT '',
    answer TEXT NOT NULL DEFAULT '',
    preview TEXT NOT NULL DEFAULT '',
    tool_count INTEGER NOT NULL DEFAULT 0,
    files TEXT NOT NULL DEFAULT '[]',
    commits TEXT NOT NULL DEFAULT '[]',
    outcome TEXT NOT NULL DEFAULT 'done',
    waiting TEXT,
    asks_user INTEGER NOT NULL DEFAULT 0,
    kind TEXT,
    head TEXT,
    body TEXT,
    topic_changed INTEGER,
    summarized_at TEXT,
    anchor TEXT,
    links TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (session_id, turn_index)
);
CREATE INDEX IF NOT EXISTS idx_work_log_ended ON work_log(ended_at);
CREATE INDEX IF NOT EXISTS idx_work_log_project_ended ON work_log(project_path, ended_at);
CREATE TABLE IF NOT EXISTS work_log_files (
    jsonl_path TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    turn_offset INTEGER NOT NULL DEFAULT 0,
    turn_index INTEGER NOT NULL DEFAULT 0,
    size INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_work_log_files_session ON work_log_files(session_id);
CREATE TABLE IF NOT EXISTS session_digest (
    session_id TEXT PRIMARY KEY,
    title TEXT,
    status_line TEXT,
    next TEXT,
    waiting TEXT,
    topics TEXT NOT NULL DEFAULT '[]',
    last_turn_index INTEGER NOT NULL DEFAULT -1,
    topic_change_streak INTEGER NOT NULL DEFAULT 0,
    summarized_at TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    last_usage TEXT,
    deck_head TEXT,
    deck_line TEXT
);
-- M11 (everyday-flow §5.7): naru's Stop, as the server saw it. The CLI dies with
-- the command it was running and leaves no interrupt row, so the stop is kept
-- here and the turn it falls in reads 'stopped' however often it is re-parsed.
CREATE TABLE IF NOT EXISTS work_log_stops (
    session_id TEXT NOT NULL,
    stopped_at TEXT NOT NULL,
    PRIMARY KEY (session_id, stopped_at)
);
CREATE TABLE IF NOT EXISTS flow_done (
    session_id TEXT PRIMARY KEY,
    done_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS day_digest (
    scope TEXT NOT NULL,
    date TEXT NOT NULL,
    data TEXT NOT NULL,
    input_marker TEXT NOT NULL,
    made_at TEXT NOT NULL,
    usage TEXT,
    PRIMARY KEY (scope, date)
);
`;

export const SESSIONS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'claude',
    -- The session id used by the provider CLI/SDK on disk (JSONL file name,
    -- store.db folder, sqlite row id, ...). \`session_id\` is the stable
    -- app-facing id that the frontend uses for the whole session lifetime;
    -- \`provider_session_id\` is filled in once the provider announces its own
    -- id mid-run, or equals \`session_id\` for sessions discovered on disk.
    provider_session_id TEXT,
    custom_name TEXT,
    -- naru: who set \`custom_name\` — 'manual' (the user renamed it), 'card'
    -- (a short title from the work card; nothing writes it since update_card
    -- left the turn on 2026-11-02) or 'auto' (Claude's ai-title or
    -- a placeholder). NULL on rows from before the column; the Claude
    -- synchronizer classifies those on its next pass.
    name_source TEXT,
    -- naru (2026-12-08): 1 while a session made before its first message (the
    -- phone's "새 작업") has not been sent anything. A draft is in no list and
    -- is deleted, not archived; the first message turns it into a conversation.
    is_draft INTEGER NOT NULL DEFAULT 0,
    -- naru (docs/specs/cross-model-subagents.md): the conversation that handed this one its
    -- work with run_agent. A child is in no list; it shows as a card in its parent's agent rail.
    subagent_parent_session_id TEXT,
    project_path TEXT,
    jsonl_path TEXT,
    -- Model and reasoning effort this session runs with. Written when the user
    -- changes either selection and on every send, so reopening a session
    -- restores its exact runtime configuration instead of provider defaults.
    model TEXT,
    effort TEXT,
    -- Explicit Codex speed for this session and model. NULL inherits Codex's own setting.
    codex_speed TEXT,
    -- Explicit Claude Fast mode for this session and model (1 = on, 0 = off). NULL inherits Settings/CLI default.
    fast_mode INTEGER,
    -- The app session this one was branched from, NULL for sessions created
    -- normally. Informational only: a fork is a fully independent provider
    -- session, and deleting the source does not affect it.
    forked_from_session_id TEXT,
    -- naru (worktree-parity-and-defaults): worktree prepared mid-session by
    -- naru's prepare_worktree tool for Codex / Gemini sessions whose own cwd
    -- stays on the original checkout. Persisted so Turn 2+ and server restarts
    -- keep the mapping and merge instructions.
    prepared_worktree_path TEXT,
    prepared_worktree_branch TEXT,
    isArchived BOOLEAN DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (session_id),
    FOREIGN KEY (project_path) REFERENCES projects(project_path)
    ON DELETE SET NULL
    ON UPDATE CASCADE
);
`;

export const LAST_SCANNED_AT_SQL = `
CREATE TABLE IF NOT EXISTS scan_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_scanned_at TIMESTAMP NULL
);
`;

export const APP_CONFIG_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS app_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`;

/**
 * Persistent custom-model library used by the Providers module.
 *
 * Only user-created models are stored here. Predefined models remain source-
 * controlled in each provider's `-models.provider.ts` adapter so they can be
 * updated without migrating application data. `model_id` is unique only within
 * a provider because different CLIs can accept the same identifier.
 *
 * `effort_values` (JSON array of level ids) and `effort_default` hold the
 * reasoning-effort levels the user declared for the model; both stay NULL when
 * none were declared. They sit after the timestamps so fresh installs match the
 * column order that `runMigrations` produces on upgraded databases.
 */
export const PROVIDER_MODELS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS provider_models (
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
);
`;

/**
 * Per-user application preferences that used to live in browser localStorage.
 *
 * One row per (user, key); `preference_value` is always a JSON document so a
 * key can hold a scalar (`"dark"`), a flag (`false`) or a whole settings blob
 * without the schema having to know which. Keeping them server-side is what
 * makes a preference follow the user from one device to another.
 */
export const USER_PREFERENCES_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS user_preferences (
    user_id INTEGER NOT NULL,
    preference_key TEXT NOT NULL,
    preference_value TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, preference_key),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

/**
 * Unsent composer text and queued messages, per user and per chat scope.
 *
 * `draft_scope` is a session id, or `project:<projectId>` for a chat that has
 * not been sent yet and therefore has no session. Storing this server-side is
 * what lets a message typed on a laptop be finished on a phone.
 */
export const SESSION_DRAFTS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS session_drafts (
    user_id INTEGER NOT NULL,
    draft_scope TEXT NOT NULL,
    draft_text TEXT NOT NULL DEFAULT '',
    queued_message TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, draft_scope),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

/**
 * Provider sessions an app session has moved off, and must never move back to.
 *
 * Editing a message on a provider that cannot resume a transcript partway
 * (Codex) is done by branching: the conversation is copied up to the edited
 * turn and the app session follows the copy. The original transcript is left
 * on disk untouched — nothing is deleted — but it is no longer the session's,
 * and the indexer would otherwise rediscover it on its next full scan and hand
 * the session back to the version the user edited away from.
 */
export const SUPERSEDED_PROVIDER_SESSIONS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS superseded_provider_sessions (
    provider_session_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    session_id TEXT NOT NULL,
    -- The transcript the session left behind. Recorded because the session row
    -- stops pointing at it, and "delete this conversation from disk" has to
    -- reach every file the conversation ever lived in.
    jsonl_path TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (provider_session_id, provider)
);
`;

export const INIT_SCHEMA_SQL = `
-- Initialize authentication database
PRAGMA foreign_keys = ON;

${USER_TABLE_SCHEMA_SQL}
-- Indexes for performance for user lookups
CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
CREATE INDEX IF NOT EXISTS idx_users_active ON users(is_active);

${API_KEYS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_api_keys_key ON api_keys(api_key);
CREATE INDEX IF NOT EXISTS idx_api_keys_user_id ON api_keys(user_id);
CREATE INDEX IF NOT EXISTS idx_api_keys_active ON api_keys(is_active);

${USER_CREDENTIALS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_user_credentials_user_id ON user_credentials(user_id);
CREATE INDEX IF NOT EXISTS idx_user_credentials_type ON user_credentials(credential_type);
CREATE INDEX IF NOT EXISTS idx_user_credentials_active ON user_credentials(is_active);

${USER_NOTIFICATION_PREFERENCES_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_user_notification_preferences_user_id ON user_notification_preferences(user_id);

${VAPID_KEYS_TABLE_SCHEMA_SQL}

${PUSH_SUBSCRIPTIONS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON push_subscriptions(user_id);

${NOTIFICATION_CHANNEL_ENDPOINTS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_notification_channel_endpoints_user_channel ON notification_channel_endpoints(user_id, channel);
CREATE INDEX IF NOT EXISTS idx_notification_channel_endpoints_enabled ON notification_channel_endpoints(enabled);

${PROJECTS_TABLE_SCHEMA_SQL}
-- NOTE: These indexes are created in migrations after legacy table-shape repairs.
-- Creating them here can fail on upgraded installs where projects lacks those columns.

${SESSIONS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_session_ids_lookup ON sessions(session_id);
-- NOTE: This index is created in migrations after sessions is rebuilt to include project_path.
-- Creating it here can fail on upgraded installs where the legacy sessions table has no project_path.

${LAST_SCANNED_AT_SQL}

${APP_CONFIG_TABLE_SCHEMA_SQL}

${PROVIDER_MODELS_TABLE_SCHEMA_SQL}
CREATE INDEX IF NOT EXISTS idx_provider_models_provider_order
ON provider_models(provider, sort_order, id);

${USER_PREFERENCES_TABLE_SCHEMA_SQL}

${SESSION_DRAFTS_TABLE_SCHEMA_SQL}

${SUPERSEDED_PROVIDER_SESSIONS_TABLE_SCHEMA_SQL}
`;
