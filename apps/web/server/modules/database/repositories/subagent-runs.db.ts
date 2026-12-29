import { getConnection } from '@/modules/database/connection.js';

/**
 * naru (docs/specs/cross-model-subagents.md): one row per `run_agent` call — work one
 * conversation handed another AI. The child conversation is a hidden session; this row
 * is its card in the parent's agent rail and the report the parent is woken with.
 */
export type SubagentRunStatus = 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted';

export type SubagentRunRow = {
  id: string;
  parent_session_id: string;
  child_session_id: string;
  user_id: number | null;
  parent_options: string;
  provider: string;
  model: string | null;
  effort?: string | null;
  role: string;
  prompt: string;
  status: SubagentRunStatus;
  result_text: string | null;
  error_message: string | null;
  wake_parent: number;
  worktree_path?: string | null;
  worktree_branch?: string | null;
  worktree_base_commit?: string | null;
  worktree_cleanup_status?: string | null;
  worktree_diff_stat?: string | null;
  worktree_commits?: number;
  started_at: string;
  finished_at: string | null;
  woken_at: string | null;
};

const ACTIVE = `status = 'running'`;

export const subagentRunsDb = {
  create(input: {
    id: string;
    parentSessionId: string;
    childSessionId: string;
    userId: number | null;
    parentOptions: Record<string, unknown>;
    provider: string;
    model: string | null;
    effort?: string | null;
    role: string;
    prompt: string;
    wakeParent: boolean;
    worktreePath?: string | null;
    worktreeBranch?: string | null;
    worktreeBaseCommit?: string | null;
    now?: Date;
  }): void {
    getConnection().prepare(
      `INSERT INTO naru_subagent_runs
         (id, parent_session_id, child_session_id, user_id, parent_options, provider, model, effort, role, prompt, status, wake_parent,
          worktree_path, worktree_branch, worktree_base_commit, worktree_cleanup_status, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)`
    ).run(
      input.id, input.parentSessionId, input.childSessionId, input.userId, JSON.stringify(input.parentOptions ?? {}),
      input.provider, input.model, input.effort ?? null, input.role, input.prompt, input.wakeParent ? 1 : 0,
      input.worktreePath ?? null, input.worktreeBranch ?? null, input.worktreeBaseCommit ?? null,
      input.worktreePath ? 'active' : null,
      (input.now ?? new Date()).toISOString(),
    );
  },

  updateWorktreeResult(
    id: string,
    input: {
      branch: string | null;
      cleanupStatus: 'cleaned' | 'cleanup_failed' | 'branch_deleted';
      diffStat: string | null;
      commits: number;
    },
  ): void {
    getConnection().prepare(
      `UPDATE naru_subagent_runs
       SET worktree_branch = ?, worktree_cleanup_status = ?, worktree_diff_stat = ?, worktree_commits = ?
       WHERE id = ?`
    ).run(input.branch, input.cleanupStatus, input.diffStat, input.commits, id);
  },

  listPendingWorktreeCleanup(): SubagentRunRow[] {
    return getConnection()
      .prepare(
        `SELECT * FROM naru_subagent_runs
         WHERE worktree_path IS NOT NULL AND worktree_cleanup_status IN ('active', 'cleanup_failed') AND status != 'running'`
      )
      .all() as SubagentRunRow[];
  },

  get(id: string): SubagentRunRow | null {
    return (getConnection().prepare('SELECT * FROM naru_subagent_runs WHERE id = ?').get(id) as SubagentRunRow | undefined) ?? null;
  },

  /** The running row of a child conversation (at most one runs at a time). */
  activeForChild(childSessionId: string): SubagentRunRow | null {
    return (getConnection()
      .prepare(`SELECT * FROM naru_subagent_runs WHERE child_session_id = ? AND ${ACTIVE} ORDER BY started_at DESC LIMIT 1`)
      .get(childSessionId) as SubagentRunRow | undefined) ?? null;
  },

  listForParent(parentSessionId: string, limit = 30): SubagentRunRow[] {
    return getConnection()
      .prepare('SELECT * FROM naru_subagent_runs WHERE parent_session_id = ? ORDER BY started_at DESC LIMIT ?')
      .all(parentSessionId, limit) as SubagentRunRow[];
  },

  /** Every running row, oldest first (at most MAX_ACTIVE_TOTAL). */
  listActive(): SubagentRunRow[] {
    return getConnection()
      .prepare(`SELECT * FROM naru_subagent_runs WHERE ${ACTIVE} ORDER BY started_at ASC`)
      .all() as SubagentRunRow[];
  },

  countActiveForParent(parentSessionId: string): number {
    const row = getConnection()
      .prepare(`SELECT COUNT(*) AS count FROM naru_subagent_runs WHERE parent_session_id = ? AND ${ACTIVE}`)
      .get(parentSessionId) as { count: number };
    return Number(row?.count ?? 0);
  },

  countActive(): number {
    const row = getConnection().prepare(`SELECT COUNT(*) AS count FROM naru_subagent_runs WHERE ${ACTIVE}`).get() as { count: number };
    return Number(row?.count ?? 0);
  },

  /** Parents that have a child working now (shown as working in the sidebar). */
  parentsWithActiveRuns(): string[] {
    return (getConnection()
      .prepare(`SELECT DISTINCT parent_session_id FROM naru_subagent_runs WHERE ${ACTIVE}`)
      .all() as Array<{ parent_session_id: string }>).map((row) => row.parent_session_id);
  },

  /** Ends a running row. Returns false when it had already ended (stopped by the user, say). */
  finish(id: string, input: { status: Exclude<SubagentRunStatus, 'running'>; resultText?: string | null; errorMessage?: string | null; now?: Date }): boolean {
    return getConnection().prepare(
      `UPDATE naru_subagent_runs SET status = ?, result_text = ?, error_message = ?, finished_at = ?
       WHERE id = ? AND ${ACTIVE}`
    ).run(input.status, input.resultText ?? null, input.errorMessage ?? null, (input.now ?? new Date()).toISOString(), id).changes > 0;
  },

  /** Finished rows whose parent has not been told yet. */
  undeliveredForParent(parentSessionId: string): SubagentRunRow[] {
    return getConnection()
      .prepare(
        `SELECT * FROM naru_subagent_runs
         WHERE parent_session_id = ? AND wake_parent = 1 AND woken_at IS NULL AND status IN ('completed', 'failed', 'interrupted')
         ORDER BY finished_at ASC`
      )
      .all(parentSessionId) as SubagentRunRow[];
  },

  parentsWithUndelivered(): string[] {
    return (getConnection()
      .prepare(
        `SELECT DISTINCT parent_session_id FROM naru_subagent_runs
         WHERE wake_parent = 1 AND woken_at IS NULL AND status IN ('completed', 'failed', 'interrupted')`
      )
      .all() as Array<{ parent_session_id: string }>).map((row) => row.parent_session_id);
  },

  /** Claims rows for one wake. Only the rows this call claimed come back, so two wakes never tell the same report. */
  claimForWake(ids: string[], now: Date = new Date()): string[] {
    const db = getConnection();
    const claimed: string[] = [];
    const claim = db.prepare('UPDATE naru_subagent_runs SET woken_at = ? WHERE id = ? AND woken_at IS NULL');
    db.transaction(() => {
      for (const id of ids) {
        if (claim.run(now.toISOString(), id).changes > 0) claimed.push(id);
      }
    })();
    return claimed;
  },

  /** A wake that could not start gives its rows back. */
  releaseWake(ids: string[]): void {
    const release = getConnection().prepare('UPDATE naru_subagent_runs SET woken_at = NULL WHERE id = ?');
    for (const id of ids) release.run(id);
  },

  /** Startup: rows left running when the server stopped. Their process is gone. */
  interruptRunning(now: Date = new Date()): SubagentRunRow[] {
    const db = getConnection();
    const rows = db.prepare(`SELECT * FROM naru_subagent_runs WHERE ${ACTIVE}`).all() as SubagentRunRow[];
    db.prepare(
      `UPDATE naru_subagent_runs SET status = 'interrupted', finished_at = ?, error_message = COALESCE(error_message, 'naru restarted while it worked')
       WHERE ${ACTIVE}`
    ).run(now.toISOString());
    return rows;
  },

  deleteForParent(parentSessionId: string): void {
    getConnection().prepare('DELETE FROM naru_subagent_runs WHERE parent_session_id = ?').run(parentSessionId);
  },
};
