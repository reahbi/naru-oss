import path from 'node:path';

import type {
  CreateAndOpenWorktreeResult,
  CreateWorktreeInput,
  GitCommandRunner,
  StartWorktreeInput,
} from '@/shared/types.js';
import { AppError, NARU_WORKTREE_LABEL_KEY, worktreeLabelMarker } from '@/shared/utils.js';
import {
  listWorktreePorcelainEntries,
  validateWorktreeBranchName,
} from '@/modules/worktrees/services/worktree-git.service.js';

/** How much of the request is kept as the worktree's name in the sidebar. */
const LABEL_MAX_LENGTH = 24;

/** How long a name the person typed may be. */
const NAME_MAX_LENGTH = 60;

/** How many same-minute branch names are tried before giving up. */
const BRANCH_NAME_ATTEMPTS = 20;

/** The git config key (per branch) holding the commit a naru worktree started from. */
export const WORKTREE_START_CONFIG_KEY = 'narubase';

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * The branch a worktree started at `now` is tried under: `wt/MMDD-HHmm`.
 *
 * It is only ever read by git. The person sees the label taken from their
 * request, which cannot serve as a branch name because it is usually Korean
 * and branch names here are restricted to ASCII.
 */
export function buildWorktreeBranchName(now: Date, attempt = 0): string {
  const stamp = `${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return attempt === 0 ? `wt/${stamp}` : `wt/${stamp}-${attempt + 1}`;
}

/** The opening of the request, on one line, short enough for a sidebar row. */
export function buildWorktreeLabel(label: string | null | undefined): string {
  const collapsed = (label ?? '').replace(/\s+/g, ' ').trim();
  const characters = Array.from(collapsed);
  if (characters.length <= LABEL_MAX_LENGTH) {
    return collapsed;
  }
  return `${characters.slice(0, LABEL_MAX_LENGTH).join('').trimEnd()}…`;
}

/** The name the person typed, on one line; empty when they left it to naru. */
export function normalizeWorktreeName(name: string | null | undefined): string {
  return Array.from((name ?? '').replace(/\s+/g, ' ').trim()).slice(0, NAME_MAX_LENGTH).join('').trim();
}

/** The typed name as a branch name, or null when git (as restricted here) would not take it — Korean, spaces. */
export function worktreeNameAsBranch(name: string): string | null {
  try {
    return validateWorktreeBranchName(name);
  } catch {
    return null;
  }
}

async function branchExists(branch: string, repositoryRoot: string, runGit: GitCommandRunner): Promise<boolean> {
  const { stdout } = await runGit(['branch', '--list', branch, '--format=%(refname:short)'], repositoryRoot);
  return stdout.split('\n').some((line) => line.trim() === branch);
}

/**
 * naru: starts a worktree for a conversation without asking the person for a
 * base or a folder, and for a name only if they want to give one.
 *
 * Left unnamed, the branch is named after the minute it was made. It always starts from what
 * the original checkout has checked out, so two conversations begun together
 * work on the same starting point. The project is registered as
 * "<repo> · <label>", which the sidebar shows as just the label under the
 * repository it belongs to. The label is the opening of the request until the
 * conversation has a title of its own (see `attachWorktreeLinks`).
 *
 * The starting commit is written to the branch's git config. Without it, a
 * worktree nobody has touched yet and one whose work was all merged back look
 * the same to git — both have nothing ahead of the original.
 */
export async function startWorktree(
  input: StartWorktreeInput,
  dependencies: {
    runGit: GitCommandRunner;
    createAndOpen: (input: CreateWorktreeInput) => Promise<CreateAndOpenWorktreeResult>;
    now?: () => Date;
  },
): Promise<CreateAndOpenWorktreeResult> {
  const { createAndOpen, runGit } = dependencies;
  const now = (dependencies.now ?? (() => new Date()))();

  const entries = await listWorktreePorcelainEntries(input.projectPath, runGit);
  const repositoryRoot = entries[0].path;

  // A name the person typed is used as it is. One that also works as a branch
  // name becomes the branch — an existing branch of that name is checked out,
  // as the worktrees panel does — and any other keeps the automatic branch.
  const givenName = normalizeWorktreeName(input.name);
  let branch: string | null = givenName ? worktreeNameAsBranch(givenName) : null;
  for (let attempt = 0; !branch && attempt < BRANCH_NAME_ATTEMPTS; attempt += 1) {
    const candidate = buildWorktreeBranchName(now, attempt);
    if (!(await branchExists(candidate, repositoryRoot, runGit))) {
      branch = candidate;
      break;
    }
  }
  if (!branch) {
    throw new AppError('Could not find a free branch name for the worktree', {
      code: 'WORKTREE_BRANCH_NAME_EXHAUSTED',
      statusCode: 409,
    });
  }

  const repoName = path.basename(repositoryRoot);
  const label = givenName || buildWorktreeLabel(input.label) || branch;
  const displayName = `${repoName} · ${label}`;
  const result = await createAndOpen({
    projectPath: input.projectPath,
    branch,
    baseBranch: null,
    displayName,
  });

  if (!givenName) {
    try {
      // The opening of a request is a poor name. This mark lets the project
      // list swap it for the conversation's title later, for as long as nobody
      // has renamed the worktree by hand. A name the person typed gets no mark.
      await runGit(['config', `branch.${branch}.${NARU_WORKTREE_LABEL_KEY}`, worktreeLabelMarker(displayName)], repositoryRoot);
    } catch (error) {
      console.warn('[Worktrees] could not mark the worktree name as automatic:', error instanceof Error ? error.message : error);
    }
  }

  try {
    const { stdout } = await runGit(['rev-parse', 'HEAD'], result.worktreePath);
    const startSha = stdout.trim();
    if (startSha) {
      await runGit(['config', `branch.${branch}.${WORKTREE_START_CONFIG_KEY}`, startSha], repositoryRoot);
    }
  } catch (error) {
    // The worktree works without it; only "merged" stays undetected.
    console.warn('[Worktrees] could not record where the worktree started:', error instanceof Error ? error.message : error);
  }

  return result;
}
