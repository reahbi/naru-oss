import fs from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

import { sessionsDb } from '@/modules/database/index.js';
import type { NaruTool } from '@/modules/naru-kit/naru-kit.tools.js';
import { sessionWorkspaceService } from '@/modules/providers/services/session-workspace.service.js';
import {
  listWorktreePorcelainEntries,
  runGitCommand,
  validateWorktreeBranchName,
} from '@/modules/worktrees/services/worktree-git.service.js';
import { mergeWorktree } from '@/modules/worktrees/services/worktree-merge.service.js';
import {
  buildWorktreeBranchName,
  WORKTREE_START_CONFIG_KEY,
} from '@/modules/worktrees/services/worktree-start.service.js';
import type { GitCommandRunner } from '@/shared/types.js';
import { normalizeProjectPath, readLinkedWorktree } from '@/shared/utils.js';

export const PREPARE_WORKTREE_TOOL = 'mcp__naru__prepare_worktree';
export const MERGE_WORKTREE_TOOL = 'mcp__naru__merge_worktree';

function sanitizeBranchDir(branch: string): string {
  return branch
    .replace(/[/\\:*?"<>|\s]+/g, '-')
    .replace(/\.+$/g, '')
    .replace(/^-+|-+$/g, '') || 'worktree';
}

/**
 * Finds the enclosing git repository root synchronously (distinguishing an
 * original checkout whose `.git` is a directory from a linked worktree whose
 * `.git` is a file).
 */
export function findGitCheckoutSync(startDir: string | null | undefined): { root: string; isLinked: boolean } | null {
  if (!startDir) return null;
  let current = path.resolve(startDir);
  for (;;) {
    const dotGit = path.join(current, '.git');
    try {
      const stat = fs.statSync(dotGit);
      if (stat.isDirectory()) return { root: current, isLinked: false };
      if (stat.isFile()) return { root: current, isLinked: true };
    } catch {
      // Keep walking up.
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * Synchronous sibling of `readLinkedWorktree` for hot startup paths (such as
 * Codex app-server launch) so reading `.git` adds zero async ticks.
 */
function readLinkedMainRootSync(cwd: string): string | null {
  try {
    const dotGit = path.join(cwd, '.git');
    if (!fs.statSync(dotGit).isFile()) return null;
    const raw = fs.readFileSync(dotGit, 'utf8');
    const match = /^gitdir:\s*(.+)$/m.exec(raw);
    if (!match) return null;
    const gitDir = path.resolve(cwd, match[1].trim());
    const commonDirFile = path.join(gitDir, 'commondir');
    const commonDir = fs.existsSync(commonDirFile)
      ? path.resolve(gitDir, fs.readFileSync(commonDirFile, 'utf8').trim())
      : gitDir;
    return path.dirname(commonDir);
  } catch {
    return null;
  }
}

/**
 * Extra directories outside `cwd` that sandboxed Gemini (`additionalDirectories`)
 * and Codex (`sandbox_workspace_write.writable_roots`) need for worktrees:
 * - Inside a linked worktree: the main repository's `.git` common dir (so `git commit` works
 *   without opening the main checkout's working tree).
 * - Inside an original git checkout: the sibling `<repo>-worktrees` container where
 *   `prepare_worktree` creates isolated worktrees.
 */
export function resolveWorktreeSandboxDirsSync(cwd: string | null | undefined): string[] {
  if (!cwd) return [];
  const checkout = findGitCheckoutSync(cwd);
  if (!checkout) return [];
  if (checkout.isLinked) {
    const mainRoot = readLinkedMainRootSync(checkout.root);
    return mainRoot ? [path.join(mainRoot, '.git')] : [];
  }
  return [path.join(path.dirname(checkout.root), `${path.basename(checkout.root)}-worktrees`)];
}

export async function resolveWorktreeSandboxDirs(cwd: string | null | undefined): Promise<string[]> {
  return resolveWorktreeSandboxDirsSync(cwd);
}

/**
 * Instructions injected on Turn 2+ for a session whose own `cwd` stayed on the
 * original checkout while its work lives in a `prepare_worktree` folder.
 */
export function buildPreparedWorktreeInstructions(input: {
  worktreePath: string;
  branch: string;
  mainRoot: string;
  baseBranch: string;
  hasMergeTool: boolean;
}): string {
  const step4 = input.hasMergeTool
    ? `4. Merge into the original: call \`naru_tool({ action: "worktree.merge" })\` (or run \`git -C "${input.mainRoot}" merge --no-ff ${input.branch}\`). Never stash, reset, check out or otherwise touch uncommitted changes in the original; they belong to other conversations. If git refuses because of them, stop and report it.`
    : `4. Merge into the original: \`git -C "${input.mainRoot}" merge --no-ff ${input.branch}\`. Never stash, reset, check out or otherwise touch uncommitted changes in the original; they belong to other conversations. If git refuses because of them, stop and report it.`;
  return [
    '# Working in a prepared git worktree',
    `This conversation has an isolated git worktree at \`${input.worktreePath}\` on branch \`${input.branch}\`. Your shell's initial directory is still the original checkout (\`${input.mainRoot}\` on branch \`${input.baseBranch}\`), where other conversations may be working right now.`,
    `Keep all file edits inside \`${input.worktreePath}\` and run build/test/git commands from \`${input.worktreePath}\`. Do not edit files in \`${input.mainRoot}\`, and do not call \`worktree.prepare\` again.`,
    'When the user asks to merge this worktree into the original (for example "Merge this worktree into the original" or "원본에 합쳐 줘"), do exactly this, in order:',
    `1. Commit any uncommitted work inside \`${input.worktreePath}\` with a short message that says what changed.`,
    `2. Bring the original's latest commits into the worktree: \`git -C "${input.worktreePath}" merge ${input.baseBranch}\`. If files conflict, resolve them so that both sides' intent survives, then commit.`,
    `3. Run the checks or tests inside \`${input.worktreePath}\` that cover what changed. If they fail, do not merge: stop and tell the user what failed.`,
    step4,
    '5. Tell the user in plain words what was merged. Do not delete this worktree or its branch; the user removes it from the app.',
  ].join('\n');
}

type PrepareWorktreeDeps = {
  runGit?: GitCommandRunner;
  now?: () => Date;
  getPrepared?: (sessionId: string) => { path: string; branch: string | null } | null;
  setPrepared?: (sessionId: string, worktreePath: string, branch: string | null) => boolean;
  invalidateWorkspace?: (sessionId: string) => void;
  pathExists?: (target: string) => boolean;
};

/** Picks a brand-new branch name and non-existing worktree folder; never checks out an existing branch. */
async function pickFreshBranchAndPath(
  repoRoot: string,
  requestedName: string | undefined,
  runGit: GitCommandRunner,
  now: Date,
  pathExists: (target: string) => boolean,
): Promise<{ branch: string; worktreePath: string }> {
  const { stdout } = await runGit(['branch', '--format=%(refname:short)'], repoRoot);
  const existingBranches = new Set(stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  const container = path.join(path.dirname(repoRoot), `${path.basename(repoRoot)}-worktrees`);

  let baseCandidate: string | null = null;
  if (requestedName?.trim()) {
    try {
      baseCandidate = validateWorktreeBranchName(requestedName.trim());
    } catch {
      baseCandidate = null;
    }
  }

  for (let attempt = 0; attempt < 30; attempt += 1) {
    const branch = baseCandidate
      ? (attempt === 0 ? baseCandidate : `${baseCandidate}-${attempt + 1}`)
      : buildWorktreeBranchName(now, attempt);
    const worktreePath = normalizeProjectPath(path.join(container, sanitizeBranchDir(branch)));
    if (!existingBranches.has(branch) && !pathExists(worktreePath)) {
      return { branch, worktreePath };
    }
  }

  const stamp = `${Date.now().toString(36)}`;
  const branch = `wt/${stamp}`;
  return { branch, worktreePath: normalizeProjectPath(path.join(container, sanitizeBranchDir(branch))) };
}

export function createPrepareWorktreeTool(
  options: { cwd: string; appSessionId: () => string | null },
  deps: PrepareWorktreeDeps = {},
): NaruTool {
  const runGit = deps.runGit ?? runGitCommand;
  const now = deps.now ?? (() => new Date());
  const getPrepared = deps.getPrepared ?? ((sid) => sessionsDb.getPreparedWorktree(sid));
  const setPrepared = deps.setPrepared ?? ((sid, wtPath, branch) => sessionsDb.setPreparedWorktree(sid, wtPath, branch));
  const invalidateWorkspace = deps.invalidateWorkspace ?? ((sid) => sessionWorkspaceService.invalidateSession(sid));
  const pathExists = deps.pathExists ?? ((target) => fs.existsSync(target));

  return {
    name: 'prepare_worktree',
    description:
      'Create (or reuse) one isolated git worktree and brand-new branch for this conversation so edits never collide with the original checkout. Maximum one active worktree per conversation.',
    inputSchema: {
      name: z.string().max(60).optional().describe('Optional short ASCII branch name (e.g. "fix/login-bug"); leave blank for an automatic name.'),
      reason: z.string().max(160).optional().describe('Optional short description of the task this worktree isolates.'),
    },
    handler: async (args: { name?: string; reason?: string }) => {
      const sid = options.appSessionId();
      const entries = await listWorktreePorcelainEntries(options.cwd, runGit);
      const mainEntry = entries[0];
      if (!mainEntry?.path) {
        return { content: [{ type: 'text', text: 'Current folder is not a git repository.' }], isError: true };
      }
      const mainRoot = mainEntry.path;
      const baseBranch = mainEntry.branch;
      if (!baseBranch) {
        return { content: [{ type: 'text', text: 'Cannot create a worktree while the main checkout is on a detached HEAD.' }], isError: true };
      }

      // Invariant 1: max 1 active prepared worktree per session (idempotent).
      if (sid) {
        const existing = getPrepared(sid);
        if (existing?.path && pathExists(existing.path)) {
          const live = entries.find((entry) => path.resolve(entry.path) === path.resolve(existing.path));
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                worktreePath: existing.path,
                branch: live?.branch ?? existing.branch,
                mainRoot,
                baseBranch,
                alreadyPrepared: true,
                note: 'This conversation already has an active isolated worktree. Reuse it for all edits and commands.',
              }),
            }],
          };
        }
      }

      let parentDirtyCount = 0;
      try {
        const { stdout } = await runGit(['status', '--porcelain'], mainRoot);
        parentDirtyCount = stdout.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
      } catch {
        parentDirtyCount = 0;
      }

      // Invariant 2: always create a brand-new branch from the main checkout's HEAD.
      const { branch, worktreePath } = await pickFreshBranchAndPath(mainRoot, args?.name, runGit, now(), pathExists);
      const { stdout: headShaOut } = await runGit(['rev-parse', '--verify', 'HEAD'], mainRoot);
      const baseCommit = headShaOut.trim();
      fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
      await runGit(['worktree', 'add', '-b', branch, worktreePath, baseCommit], mainRoot);
      await runGit(['config', `branch.${branch}.${WORKTREE_START_CONFIG_KEY}`, baseCommit], mainRoot).catch(() => undefined);

      if (sid) {
        setPrepared(sid, worktreePath, branch);
        invalidateWorkspace(sid);
      }

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            worktreePath,
            branch,
            mainRoot,
            baseBranch,
            parentDirtyCount,
            alreadyPrepared: false,
            note: parentDirtyCount > 0
              ? `Worktree created from committed HEAD. ${parentDirtyCount} uncommitted file(s) in the original checkout were NOT copied. Do all edits and commands inside worktreePath.`
              : 'Worktree created. Do all edits, tests and git commands inside worktreePath.',
          }),
        }],
      };
    },
  };
}

export function createMergeWorktreeTool(
  options: { cwd: string; worktreePath: string; mainRoot: string },
  deps: { runGit?: GitCommandRunner } = {},
): NaruTool {
  const runGit = deps.runGit ?? runGitCommand;

  return {
    name: 'merge_worktree',
    description:
      'Safely merge this conversation\'s clean, tested git worktree branch back into the original checkout with --no-ff. Refuses if either the worktree or original checkout has uncommitted changes, and never deletes the worktree.',
    inputSchema: {
      message: z.string().max(200).optional().describe('Optional merge commit message.'),
    },
    handler: async (args: { message?: string }) => {
      const result = await mergeWorktree(
        {
          projectPath: options.mainRoot,
          worktreePath: options.worktreePath,
          message: args?.message,
          squash: false,
          removeAfterMerge: false,
        },
        {
          runGit,
          removeWorktree: async () => ({
            removedPath: options.worktreePath,
            branch: null,
            branchDeleted: false,
            archivedProjectId: null,
            archivalError: null,
          }),
        },
      );
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            merged: true,
            sourceBranch: result.mergedBranch,
            targetBranch: result.targetBranch,
            worktreeRemoved: false,
          }),
        }],
      };
    },
  };
}
