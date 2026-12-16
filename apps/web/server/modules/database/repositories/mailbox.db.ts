import { getConnection } from '@/modules/database/connection.js';

/**
 * naru (M16, docs/specs/channels.md): the mailbox. Outside news (a review
 * answer, a purchase, an inquiry) arrives in the user's own Cloudflare mailbox
 * Worker; the hub fetches it every minute and keeps it here, one row per item.
 * Additive: new tables, nothing else changes.
 */
export const NARU_MAILBOX_TABLES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS mailbox_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    url TEXT NOT NULL,
    naru_key TEXT NOT NULL,
    last_seq INTEGER NOT NULL DEFAULT 0,
    last_poll_at TEXT,
    last_error TEXT
);
CREATE TABLE IF NOT EXISTS mailbox_channels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    project_path TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mailbox_items (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    seq INTEGER NOT NULL UNIQUE,
    kind TEXT,
    label TEXT,
    todo INTEGER NOT NULL DEFAULT 1,
    title TEXT NOT NULL,
    body TEXT,
    link TEXT,
    group_key TEXT,
    data TEXT,
    occurred_at TEXT,
    received_at TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'new',
    session_id TEXT,
    session_title TEXT,
    result TEXT,
    started_at TEXT,
    done_at TEXT
);
CREATE TABLE IF NOT EXISTS mailbox_rules (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    instruction TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mailbox_items_received ON mailbox_items(received_at);
CREATE INDEX IF NOT EXISTS idx_mailbox_items_state ON mailbox_items(state);
`;

export type MailboxItemState = 'new' | 'working' | 'done';

/** M16 step 3 (channels.md §4): "[kind]가 오면 → [instruction]" ("when [kind] arrives → [instruction]"). Made off; the user turns it on. */
export type MailboxRuleRow = { id: string; channel_id: string; kind: string; instruction: string; enabled: number; created_at: string };

export type MailboxConfigRow = {
  url: string;
  naru_key: string;
  last_seq: number;
  last_poll_at: string | null;
  last_error: string | null;
  auto_paused: number;
};

export type MailboxChannelRow = { id: string; name: string; project_path: string; created_at: string };

export type MailboxItemRow = {
  id: string;
  channel_id: string;
  seq: number;
  kind: string | null;
  label: string | null;
  todo: number;
  title: string;
  body: string | null;
  link: string | null;
  group_key: string | null;
  data: string | null;
  occurred_at: string | null;
  received_at: string;
  state: MailboxItemState;
  session_id: string | null;
  session_title: string | null;
  result: string | null;
  started_at: string | null;
  done_at: string | null;
  rule_id: string | null;
};

const db = () => getConnection();

export const mailboxDb = {
  getConfig(): MailboxConfigRow | null {
    return (db().prepare('SELECT url, naru_key, last_seq, last_poll_at, last_error, auto_paused FROM mailbox_config WHERE id = 1').get() as MailboxConfigRow | undefined) ?? null;
  },
  /** Keeps `last_seq` when only the key or address changes, so nothing is fetched twice. */
  setConfig(url: string, naruKey: string): void {
    db().prepare(`INSERT INTO mailbox_config (id, url, naru_key) VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET url = excluded.url, naru_key = excluded.naru_key, last_error = NULL`).run(url, naruKey);
  },
  notePoll(at: string, lastSeq: number | null, error: string | null): void {
    if (lastSeq === null) db().prepare('UPDATE mailbox_config SET last_poll_at = ?, last_error = ? WHERE id = 1').run(at, error);
    else db().prepare('UPDATE mailbox_config SET last_poll_at = ?, last_error = ?, last_seq = MAX(last_seq, ?) WHERE id = 1').run(at, error, lastSeq);
  },

  listChannels(): MailboxChannelRow[] {
    return db().prepare('SELECT * FROM mailbox_channels ORDER BY created_at').all() as MailboxChannelRow[];
  },
  getChannel(id: string): MailboxChannelRow | null {
    return (db().prepare('SELECT * FROM mailbox_channels WHERE id = ?').get(id) as MailboxChannelRow | undefined) ?? null;
  },
  addChannel(row: MailboxChannelRow): void {
    db().prepare('INSERT OR REPLACE INTO mailbox_channels (id, name, project_path, created_at) VALUES (@id, @name, @project_path, @created_at)').run(row);
  },
  removeChannel(id: string): void {
    db().prepare('DELETE FROM mailbox_channels WHERE id = ?').run(id);
  },

  /** Returns false when that mailbox sequence number is already stored. */
  insertItem(row: Omit<MailboxItemRow, 'state' | 'session_id' | 'session_title' | 'result' | 'started_at' | 'done_at' | 'rule_id'>): boolean {
    const result = db().prepare(`INSERT OR IGNORE INTO mailbox_items
      (id, channel_id, seq, kind, label, todo, title, body, link, group_key, data, occurred_at, received_at)
      VALUES (@id, @channel_id, @seq, @kind, @label, @todo, @title, @body, @link, @group_key, @data, @occurred_at, @received_at)`).run(row);
    return result.changes > 0;
  },
  getItem(id: string): MailboxItemRow | null {
    return (db().prepare('SELECT * FROM mailbox_items WHERE id = ?').get(id) as MailboxItemRow | undefined) ?? null;
  },
  listItems(limit = 300): MailboxItemRow[] {
    // Newest `limit`, returned oldest first (the screen reads like a conversation).
    return (db().prepare('SELECT * FROM mailbox_items ORDER BY received_at DESC, seq DESC LIMIT ?').all(limit) as MailboxItemRow[]).reverse();
  },
  listWorking(): MailboxItemRow[] {
    return db().prepare("SELECT * FROM mailbox_items WHERE state = 'working' AND session_id IS NOT NULL").all() as MailboxItemRow[];
  },
  markWorking(id: string, sessionId: string, sessionTitle: string, at: string, ruleId: string | null = null): boolean {
    return db().prepare("UPDATE mailbox_items SET state = 'working', session_id = ?, session_title = ?, started_at = ?, result = NULL, done_at = NULL, rule_id = ? WHERE id = ? AND state != 'working'")
      .run(sessionId, sessionTitle, at, ruleId, id).changes > 0;
  },
  /** How many items a rule started since `since` (the daily cap). */
  countStartedByRule(ruleId: string, since: string): number {
    return (db().prepare('SELECT COUNT(*) AS n FROM mailbox_items WHERE rule_id = ? AND started_at >= ?').get(ruleId, since) as { n: number }).n;
  },
  /** An item of the same group (card, order) already being worked on. */
  workingInGroup(channelId: string, group: string): boolean {
    return Boolean(db().prepare("SELECT 1 FROM mailbox_items WHERE channel_id = ? AND group_key = ? AND state = 'working'").get(channelId, group));
  },

  listRules(): MailboxRuleRow[] {
    return db().prepare('SELECT * FROM mailbox_rules ORDER BY created_at').all() as MailboxRuleRow[];
  },
  getRule(id: string): MailboxRuleRow | null {
    return (db().prepare('SELECT * FROM mailbox_rules WHERE id = ?').get(id) as MailboxRuleRow | undefined) ?? null;
  },
  /** Claude's add or change: always lands switched off. */
  putRule(row: Omit<MailboxRuleRow, 'enabled'>): void {
    db().prepare(`INSERT INTO mailbox_rules (id, channel_id, kind, instruction, enabled, created_at) VALUES (@id, @channel_id, @kind, @instruction, 0, @created_at)
      ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, instruction = excluded.instruction, enabled = 0`).run(row);
  },
  setRuleEnabled(id: string, enabled: boolean): boolean {
    return db().prepare('UPDATE mailbox_rules SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id).changes > 0;
  },
  removeRule(id: string): boolean {
    return db().prepare('DELETE FROM mailbox_rules WHERE id = ?').run(id).changes > 0;
  },
  setAutoPaused(paused: boolean): void {
    db().prepare('UPDATE mailbox_config SET auto_paused = ? WHERE id = 1').run(paused ? 1 : 0);
  },
  setResult(id: string, result: string | null, done: boolean, at: string): void {
    if (done) db().prepare("UPDATE mailbox_items SET result = ?, state = 'done', done_at = ? WHERE id = ?").run(result, at, id);
    else db().prepare('UPDATE mailbox_items SET result = ? WHERE id = ?').run(result, id);
  },
  markDone(id: string, at: string): boolean {
    return db().prepare("UPDATE mailbox_items SET state = 'done', done_at = ? WHERE id = ? AND state != 'done'").run(at, id).changes > 0;
  },
  reopen(id: string): boolean {
    return db().prepare("UPDATE mailbox_items SET state = 'new', done_at = NULL, session_id = NULL, session_title = NULL, result = NULL, started_at = NULL WHERE id = ?").run(id).changes > 0;
  },
};
