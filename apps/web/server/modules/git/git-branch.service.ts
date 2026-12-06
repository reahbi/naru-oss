import type { GitProcessRunner } from '@/shared/types.js';
import { AppError, getGitErrorDetails, normalizeProjectPath } from '@/shared/utils.js';

export type ParsedGitBranchList = {
  branches: string[];
  localBranches: string[];
  remoteBranches: string[];
  remoteRefs: string[];
};

export type GitLocalBranchInfo = {
  name: string;
  isCurrent: boolean;
  isMerged: boolean;
  worktreePath: string | null;
  lastCommitDate: string | null;
  lastCommitSubject: string | null;
};

type DeleteLocalBranchInput = {
  projectPath: string;
  branch: string;
  force: boolean;
  runCommand: GitProcessRunner;
};

type DeleteLocalBranchesInput = {
  projectPath: string;
  branches: string[];
  force: boolean;
  runCommand: GitProcessRunner;
};

export type DeleteLocalBranchesResult = {
  deleted: string[];
  failed: Array<{ branch: string; code?: string; error: string }>;
};

const comparablePath = (value: string): string =>
  process.platform === 'win32' ? value.toLowerCase() : value;

/** Maps branch names checked out in other linked worktrees to their worktree path. */
function parseWorktreeBranches(porcelainOutput: string, currentProjectPath: string): Map<string, string> {
  const map = new Map<string, string>();
  const currentNormalized = comparablePath(normalizeProjectPath(currentProjectPath));
  let entryPath: string | null = null;
  let entryBranch: string | null = null;

  const flush = () => {
    if (entryPath && entryBranch && comparablePath(entryPath) !== currentNormalized) {
      map.set(entryBranch, entryPath);
    }
    entryPath = null;
    entryBranch = null;
  };

  for (const rawLine of porcelainOutput.split('\n')) {
    const line = rawLine.trimEnd();
    if (!line) {
      flush();
      continue;
    }
    if (line.startsWith('worktree ')) {
      flush();
      entryPath = normalizeProjectPath(line.slice('worktree '.length));
    } else if (line.startsWith('branch ')) {
      entryBranch = line.slice('branch '.length).replace(/^refs\/heads\//, '').trim() || null;
    }
  }
  flush();
  return map;
}

/**
 * Strips git's status prefixes (`* ` for current branch, `+ ` for branches
 * checked out in another linked worktree) and drops detached-HEAD markers.
 */
function stripBranchListMarker(rawLine: string): string | null {
  const cleaned = rawLine.trim().replace(/^[*+]\s+/, '');
  if (!cleaned || cleaned.startsWith('(') || cleaned.includes('->')) {
    return null;
  }
  return cleaned;
}

/** Parses `git branch -a` output cleanly even when linked worktrees emit `+ branch`. */
export function parseGitBranchList(stdout: string): ParsedGitBranchList {
  const rawLines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.includes('->'));

  const localBranches: string[] = [];
  const seenLocal = new Set<string>();
  const remoteRefs: string[] = [];
  const remoteBranches: string[] = [];
  const seenRemote = new Set<string>();

  for (const line of rawLines) {
    if (line.startsWith('remotes/')) {
      const ref = line.replace(/^remotes\//, '');
      remoteRefs.push(ref);
      continue;
    }

    const name = stripBranchListMarker(line);
    if (name && !seenLocal.has(name)) {
      seenLocal.add(name);
      localBranches.push(name);
    }
  }

  for (const ref of remoteRefs) {
    const shortName = ref.replace(/^[^/]+\//, '');
    if (shortName && !seenLocal.has(shortName) && !seenRemote.has(shortName)) {
      seenRemote.add(shortName);
      remoteBranches.push(shortName);
    }
  }

  const branches = [...localBranches, ...remoteBranches];
  return { branches, localBranches, remoteBranches, remoteRefs };
}

/**
 * Inspects local branches with merge status (against HEAD), linked-worktree
 * attachment, and latest commit metadata for the sidebar cleanup dialog and
 * Git panel's Branches tab.
 */
export async function listLocalBranchDetails(input: {
  projectPath: string;
  runCommand: GitProcessRunner;
}): Promise<GitLocalBranchInfo[]> {
  const { projectPath, runCommand } = input;
  const fieldSeparator = '\x1f';

  const { stdout: refsOutput } = await runCommand(
    'git',
    [
      'for-each-ref',
      '--sort=-committerdate',
      `--format=%(refname:short)%1f%(HEAD)%1f%(committerdate:iso-strict)%1f%(subject)`,
      'refs/heads',
    ],
    { cwd: projectPath },
  );

  const mergedBranches = new Set<string>();
  try {
    const { stdout: mergedOutput } = await runCommand(
      'git',
      ['branch', '--merged', 'HEAD'],
      { cwd: projectPath },
    );
    for (const line of mergedOutput.split('\n')) {
      const name = stripBranchListMarker(line);
      if (name) {
        mergedBranches.add(name);
      }
    }
  } catch {
    // Repositories without a HEAD commit have nothing merged yet.
  }

  let worktreeByBranch = new Map<string, string>();
  try {
    const { stdout: worktreeOutput } = await runCommand(
      'git',
      ['worktree', 'list', '--porcelain'],
      { cwd: projectPath },
    );
    worktreeByBranch = parseWorktreeBranches(worktreeOutput, projectPath);
  } catch {
    // Non-fatal: branch listing still works without worktree cross-references.
  }

  const details: GitLocalBranchInfo[] = [];
  for (const rawLine of refsOutput.split('\n')) {
    if (!rawLine.trim()) continue;
    const [nameRaw, headMarker, dateRaw, subjectRaw] = rawLine.split(fieldSeparator);
    const name = nameRaw?.trim();
    if (!name) continue;
    const isCurrent = headMarker?.trim() === '*';
    details.push({
      name,
      isCurrent,
      isMerged: !isCurrent && mergedBranches.has(name),
      worktreePath: isCurrent ? null : (worktreeByBranch.get(name) ?? null),
      lastCommitDate: dateRaw?.trim() || null,
      lastCommitSubject: subjectRaw?.trim() || null,
    });
  }

  // Keep the current branch first so the list stays anchored at the top.
  details.sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));
  return details;
}

function classifyBranchDeleteError(branch: string, error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }

  const details = getGitErrorDetails(error);
  const lower = details.toLowerCase();

  if (lower.includes('not fully merged')) {
    return new AppError(
      `Branch "${branch}" is not fully merged. Use force delete to remove it anyway.`,
      { code: 'GIT_BRANCH_NOT_MERGED', statusCode: 409, details },
    );
  }

  if (lower.includes('used by worktree') || lower.includes('checked out at')) {
    return new AppError(
      `Branch "${branch}" is checked out in a worktree. Remove the worktree first.`,
      { code: 'GIT_BRANCH_IN_WORKTREE', statusCode: 409, details },
    );
  }

  if (lower.includes('not found')) {
    return new AppError(
      `Branch "${branch}" was not found.`,
      { code: 'GIT_BRANCH_NOT_FOUND', statusCode: 404, details },
    );
  }

  return new AppError(details || `Failed to delete branch "${branch}"`, {
    code: 'GIT_BRANCH_DELETE_FAILED',
    statusCode: 500,
    details,
  });
}

/** Used by the Git routes module to safely delete a non-current local branch. */
export async function deleteLocalBranch(input: DeleteLocalBranchInput): Promise<string> {
  const { stdout: currentBranch } = await input.runCommand(
    'git',
    ['branch', '--show-current'],
    { cwd: input.projectPath },
  );

  if (currentBranch.trim() === input.branch) {
    throw new AppError('Cannot delete the currently checked-out branch', {
      code: 'GIT_CURRENT_BRANCH_DELETE',
      statusCode: 400,
    });
  }

  const deleteFlag = input.force ? '-D' : '-d';
  try {
    const { stdout } = await input.runCommand(
      'git',
      ['branch', deleteFlag, '--', input.branch],
      { cwd: input.projectPath },
    );
    return stdout;
  } catch (error) {
    throw classifyBranchDeleteError(input.branch, error);
  }
}

/** Deletes multiple local branches in sequence and reports per-branch outcomes. */
export async function deleteLocalBranches(input: DeleteLocalBranchesInput): Promise<DeleteLocalBranchesResult> {
  const uniqueBranches = Array.from(new Set(input.branches.map((branch) => branch.trim()).filter(Boolean)));
  const deleted: string[] = [];
  const failed: DeleteLocalBranchesResult['failed'] = [];

  for (const branch of uniqueBranches) {
    try {
      await deleteLocalBranch({
        projectPath: input.projectPath,
        branch,
        force: input.force,
        runCommand: input.runCommand,
      });
      deleted.push(branch);
    } catch (error) {
      const appError = error instanceof AppError ? error : classifyBranchDeleteError(branch, error);
      failed.push({
        branch,
        code: appError.code,
        error: appError.message,
      });
    }
  }

  return { deleted, failed };
}
