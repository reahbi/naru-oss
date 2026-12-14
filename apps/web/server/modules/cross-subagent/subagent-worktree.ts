import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * naru (T4 & T5): automatic git worktree isolation for cross-model sub-agents
 * (`run_agent(..., worktree: true)`) and scheduled messages (`worktree_enabled`).
 *
 * Lifecycle invariant:
 * - Creates `<repoParent>/<repoName>-worktrees/<prefix>-<shortId>` on branch `naru/<prefix>-<shortId>`.
 * - When the run finishes (completed/failed/stopped/interrupted), auto-commits any uncommitted
 *   changes onto that branch, ALWAYS removes the worktree folder, and deletes the branch if
 *   zero commits were made. Only changed branches remain — zero orphan folders.
 */

export const SUBAGENT_BRANCH_PREFIX = 'naru/xa-';
export const SCHEDULE_BRANCH_PREFIX = 'naru/sched-';
const MAX_DIFF_STAT_CHARS = 1_200;
const GIT_TIMEOUT_MS = 30_000;

function runGit(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const msg = (stderr || error.message || 'git command failed').trim();
          reject(new Error(msg));
          return;
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      },
    );
  });
}

export function isIsolatedBranchName(branch: string | null | undefined): boolean {
  if (!branch) return false;
  return branch.startsWith(SUBAGENT_BRANCH_PREFIX) || branch.startsWith(SCHEDULE_BRANCH_PREFIX);
}

export type PreparedWorktree = {
  repoRoot: string;
  worktreePath: string;
  branch: string;
  baseCommit: string;
  parentDirtyCount: number;
};

export async function prepareIsolatedWorktree(input: {
  repoPath: string;
  runId: string;
  kind: 'xa' | 'sched';
  baseBranch?: string | null;
}): Promise<{ ok: true; worktree: PreparedWorktree } | { ok: false; error: string }> {
  let repoRoot: string;
  try {
    const { stdout } = await runGit(['rev-parse', '--show-toplevel'], input.repoPath);
    repoRoot = stdout.trim();
    if (!repoRoot) return { ok: false, error: 'Project folder is not a git repository.' };
  } catch {
    return { ok: false, error: 'Project folder is not a git repository; cannot isolate in a worktree.' };
  }

  let parentDirtyCount = 0;
  try {
    const { stdout } = await runGit(['status', '--porcelain'], repoRoot);
    parentDirtyCount = stdout.split('\n').filter((line) => line.trim().length > 0).length;
  } catch {
    parentDirtyCount = 0;
  }

  const baseRef = input.baseBranch?.trim() || 'HEAD';
  let baseCommit: string;
  try {
    const { stdout } = await runGit(['rev-parse', '--verify', baseRef], repoRoot);
    baseCommit = stdout.trim();
  } catch (error) {
    return {
      ok: false,
      error: `Could not resolve base branch "${baseRef}": ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const slug = input.runId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || Date.now().toString(36);
  const folderName = `${input.kind}-${slug}`;
  const branch = `naru/${folderName}`;
  const repoParent = path.dirname(repoRoot);
  const repoName = path.basename(repoRoot);
  const worktreesBase = path.join(repoParent, `${repoName}-worktrees`);
  const worktreePath = path.join(worktreesBase, folderName);

  try {
    fs.mkdirSync(worktreesBase, { recursive: true });
    await runGit(['worktree', 'add', '-b', branch, worktreePath, baseCommit], repoRoot);
  } catch (error) {
    return {
      ok: false,
      error: `Could not create isolated worktree: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  return {
    ok: true,
    worktree: {
      repoRoot,
      worktreePath,
      branch,
      baseCommit,
      parentDirtyCount,
    },
  };
}

export type FinalizedWorktree = {
  commits: number;
  diffStat: string | null;
  branchKept: boolean;
  cleanupStatus: 'cleaned' | 'cleanup_failed';
  error?: string;
};

/**
 * Auto-commits any uncommitted changes left inside the isolated worktree,
 * computes commits + diff stat vs baseCommit, ALWAYS removes the worktree folder,
 * and deletes the branch when zero commits were made.
 */
export async function finalizeIsolatedWorktree(input: {
  repoRoot: string;
  worktreePath: string;
  branch: string;
  baseCommit: string;
  label: string;
}): Promise<FinalizedWorktree> {
  // 1. Auto-commit any uncommitted changes inside the worktree before removing it.
  if (fs.existsSync(input.worktreePath)) {
    try {
      const { stdout } = await runGit(['status', '--porcelain'], input.worktreePath);
      if (stdout.trim().length > 0) {
        await runGit(['add', '-A'], input.worktreePath);
        const safeLabel = input.label.replace(/[\r\n"]/g, ' ').trim().slice(0, 60) || 'isolated work';
        await runGit(
          [
            '-c', 'user.name=naru',
            '-c', 'user.email=naru@local',
            'commit',
            '-m', `naru(${safeLabel}): auto-save isolated changes`,
            '--no-verify',
          ],
          input.worktreePath,
        );
      }
    } catch {
      // Best-effort auto-commit; still measure commits and clean up the folder.
    }
  }

  // 2. Measure commits & diff stat relative to baseCommit.
  let commits = 0;
  let diffStat: string | null = null;
  try {
    const { stdout: countOut } = await runGit(['rev-list', '--count', `${input.baseCommit}..${input.branch}`], input.repoRoot);
    commits = Number.parseInt(countOut.trim(), 10) || 0;
    if (commits > 0) {
      const { stdout: statOut } = await runGit(['diff', '--stat', `${input.baseCommit}..${input.branch}`], input.repoRoot);
      const trimmed = statOut.trim();
      diffStat = trimmed ? trimmed.slice(0, MAX_DIFF_STAT_CHARS) : null;
    }
  } catch {
    commits = 0;
  }

  // 3. Always remove the worktree folder.
  let cleanupStatus: 'cleaned' | 'cleanup_failed' = 'cleaned';
  let cleanupError: string | undefined;
  try {
    await removeWorktreeFolder(input.repoRoot, input.worktreePath);
  } catch (error) {
    cleanupStatus = 'cleanup_failed';
    cleanupError = error instanceof Error ? error.message : String(error);
  }

  // 4. Delete branch if no commits were made (and folder was removed so branch isn't checked out).
  let branchKept = commits > 0;
  if (!branchKept && cleanupStatus === 'cleaned') {
    await runGit(['branch', '-D', input.branch], input.repoRoot).catch(() => undefined);
  }

  return {
    commits,
    diffStat,
    branchKept,
    cleanupStatus,
    ...(cleanupError ? { error: cleanupError } : {}),
  };
}

export async function removeWorktreeFolder(repoRoot: string, worktreePath: string): Promise<void> {
  if (fs.existsSync(worktreePath)) {
    try {
      await runGit(['worktree', 'remove', '--force', worktreePath], repoRoot);
    } catch {
      // On Windows file locks or stale registrations, try rmSync + prune.
      fs.rmSync(worktreePath, { recursive: true, force: true });
      await runGit(['worktree', 'prune'], repoRoot).catch(() => undefined);
    }
  } else {
    await runGit(['worktree', 'prune'], repoRoot).catch(() => undefined);
  }
  if (fs.existsSync(worktreePath)) {
    throw new Error(`Worktree folder still exists after removal: ${worktreePath}`);
  }
}

/** Deletes a preserved naru isolated branch (`naru/xa-*` or `naru/sched-*`). */
export async function deleteIsolatedBranch(repoPath: string, branch: string): Promise<{ ok: boolean; error?: string }> {
  if (!isIsolatedBranchName(branch)) {
    return { ok: false, error: 'Only naru isolated branches can be deleted here.' };
  }
  try {
    const { stdout } = await runGit(['rev-parse', '--show-toplevel'], repoPath);
    const repoRoot = stdout.trim();
    await runGit(['branch', '-D', branch], repoRoot);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Keeps only the newest `maxKeep` branches matching `prefix` (for repeating schedules). */
export async function pruneOldIsolatedBranches(repoRoot: string, prefix: string, maxKeep = 5): Promise<number> {
  if (!prefix.startsWith(SCHEDULE_BRANCH_PREFIX)) return 0;
  try {
    const { stdout } = await runGit(
      ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', `refs/heads/${prefix}*`],
      repoRoot,
    );
    const branches = stdout.split('\n').map((b) => b.trim()).filter(Boolean);
    const stale = branches.slice(maxKeep);
    for (const branch of stale) {
      await runGit(['branch', '-D', branch], repoRoot).catch(() => undefined);
    }
    return stale.length;
  } catch {
    return 0;
  }
}
