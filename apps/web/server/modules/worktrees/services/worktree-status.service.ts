import type {
  GitCommandRunner,
  ListWorktreesInput,
  WorktreeStatusResult,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';
import {
  findWorktreeEntryByPath,
  listWorktreePorcelainEntries,
} from '@/modules/worktrees/services/worktree-git.service.js';
import { WORKTREE_START_CONFIG_KEY } from '@/modules/worktrees/services/worktree-start.service.js';

const NOT_LINKED: WorktreeStatusResult = {
  linked: false,
  worktreePath: null,
  branch: null,
  baseBranch: null,
  mainPath: null,
  ahead: 0,
  behind: 0,
  uncommittedCount: 0,
  changedFileCount: 0,
  merged: false,
};

const nonEmptyLines = (output: string) => output.split('\n').filter((line) => line.trim().length > 0);

/** The path a `git status --porcelain` line is about (the new one, for a rename). */
function statusLinePath(line: string): string {
  const entry = line.slice(3);
  const renamedTo = entry.lastIndexOf(' -> ');
  return (renamedTo >= 0 ? entry.slice(renamedTo + 4) : entry).trim();
}

/**
 * naru: where the worktree at `projectPath` stands against the original
 * checkout — what the strip above a worktree's conversations shows.
 *
 * A project that is not a linked worktree (the original itself, a folder
 * inside one, or no repository at all) answers `linked: false` rather than
 * failing: the strip simply stays away.
 *
 * `changedFileCount` is the number of files that differ from the original,
 * whether the difference is committed on this branch or still uncommitted, so
 * it does not drop to zero the moment Claude commits its work.
 */
export async function getWorktreeStatus(
  input: ListWorktreesInput,
  dependencies: { runGit: GitCommandRunner },
): Promise<WorktreeStatusResult> {
  const { runGit } = dependencies;

  let entries;
  let entry;
  try {
    entries = await listWorktreePorcelainEntries(input.projectPath, runGit);
    entry = findWorktreeEntryByPath(entries, input.projectPath);
  } catch (error) {
    if (error instanceof AppError && (error.code === 'NOT_A_GIT_REPOSITORY' || error.code === 'WORKTREE_NOT_FOUND')) {
      return NOT_LINKED;
    }
    throw error;
  }

  const main = entries[0];
  if (entry.path === main.path) {
    return NOT_LINKED;
  }

  const baseBranch = main.branch;
  const branch = entry.branch;

  const statusLines = nonEmptyLines((await runGit(['status', '--porcelain'], entry.path)).stdout);
  const changedPaths = new Set(statusLines.map(statusLinePath));

  let ahead = 0;
  let behind = 0;
  if (baseBranch && branch) {
    try {
      const { stdout } = await runGit(['rev-list', '--left-right', '--count', `${baseBranch}...${branch}`], main.path);
      const [behindRaw, aheadRaw] = stdout.trim().split(/\s+/);
      ahead = Number.parseInt(aheadRaw ?? '0', 10) || 0;
      behind = Number.parseInt(behindRaw ?? '0', 10) || 0;
    } catch {
      // An unborn branch has nothing to compare.
    }

    try {
      // Three dots: what this branch changed since it left the original, not
      // what the original changed since.
      const { stdout } = await runGit(['diff', '--name-only', `${baseBranch}...HEAD`], entry.path);
      for (const changedPath of nonEmptyLines(stdout)) {
        changedPaths.add(changedPath.trim());
      }
    } catch {
      // Same as above: the uncommitted count still stands.
    }
  }

  let startSha: string | null = null;
  if (branch) {
    try {
      const { stdout } = await runGit(['config', '--get', `branch.${branch}.${WORKTREE_START_CONFIG_KEY}`], main.path);
      startSha = stdout.trim() || null;
    } catch {
      // Not a worktree naru started; "merged" is then never claimed.
    }
  }

  const merged = Boolean(branch && baseBranch)
    && ahead === 0
    && statusLines.length === 0
    && startSha !== null
    && entry.headSha !== null
    && entry.headSha !== startSha;

  return {
    linked: true,
    worktreePath: entry.path,
    branch,
    baseBranch,
    mainPath: main.path,
    ahead,
    behind,
    uncommittedCount: statusLines.length,
    changedFileCount: changedPaths.size,
    merged,
  };
}
