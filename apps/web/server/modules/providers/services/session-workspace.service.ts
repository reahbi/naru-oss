/**
 * naru: where a session is actually working right now.
 *
 * A session stays listed under the project it was started in, but its work
 * often happens in another git worktree of the same repository:
 *
 * - Claude moved into one (`EnterWorktree`, or a `cd` that stuck). Claude stamps
 *   every transcript row with the `cwd` it ran in, so the newest row says so.
 * - Claude was asked to "branch off" and made a worktree beside the original,
 *   then works there command by command (`cd ../repo-feature && …`, writing
 *   `/…/repo-feature/src/x.ts`). The session's own `cwd` never changes; only
 *   the paths its recent file writes and commands point at do. Those are matched
 *   against the repository's worktrees, newer calls counting for more.
 *
 * The chat header shows the result as a badge, and every sidebar row carries it
 * (`workTree`), so a conversation that branched off says where it went.
 */
import fsSync from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { sessionsDb } from '@/modules/database/index.js';
import type { GitCommandRunner, WorktreePorcelainEntry } from '@/shared/types.js';
import { AppError, readLinkedWorktree } from '@/shared/utils.js';
import { parseWorktreeListPorcelain, runGitCommand } from '@/modules/worktrees/services/worktree-git.service.js';

type SessionRow = NonNullable<ReturnType<typeof sessionsDb.getSessionById>>;

export type SessionWorktree = {
  /** Short name: the folder name, less the repository's own name in front ("repo-feature" → "feature"). */
  name: string;
  /** Absolute path of the worktree's top level. */
  path: string;
  /** False once the folder has been removed; the session still points there. */
  exists: boolean;
  /** The worktree's branch, when it is on one. */
  branch?: string | null;
};

export type SessionWorkspace = {
  /** The session's latest working directory, or null when the transcript has none. */
  cwd: string | null;
  branch: string | null;
  /** Set only when the session is working in a linked worktree other than its project folder. */
  worktree: SessionWorktree | null;
  /**
   * True when the session works in its project folder and that folder is the
   * original of a repository that has other worktrees — the one case where
   * saying "original" tells the user something.
   */
  inOriginal?: boolean;
};

/** What a sidebar row carries: the worktree a conversation works in, if any. */
export type SessionWorkTreeSummary = { name: string; path: string; branch: string | null };

type SessionWorkspaceDependencies = {
  getSessionById: (sessionId: string) => SessionRow | null | undefined;
  fileExists: (filePath: string) => boolean;
  statFile: (filePath: string) => { mtimeMs: number; size: number } | null;
  readTextFileTail: (filePath: string, maxBytes: number) => Promise<string>;
  runGit: GitCommandRunner;
  now: () => number;
};

/**
 * The newest rows are at the end. Tool results can be large, so this reaches
 * back far enough to hold a few dozen tool calls.
 */
const WORKSPACE_TAIL_BYTES = 2 * 1024 * 1024;

/** How many of the newest tool calls that touched the repository are weighed. */
const RECENT_CALLS = 24;
/** Each older call counts this much less than the one after it. */
const CALL_DECAY = 0.75;
/**
 * A repository's worktree list is reread when its `.git/worktrees` folder
 * changes (a worktree was added or removed), and at least this often (a
 * worktree switched branch).
 */
const WORKTREE_LIST_TTL_MS = 30_000;
/** A cached answer is rechecked this often even when its transcript has not changed (a worktree can be removed). */
const RESULT_TTL_MS = 60_000;

/** Claude's default worktree home (`EnterWorktree`), used to name a removed one. */
const CLAUDE_WORKTREE_PATTERN = /[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/;

/** Tools whose input names the file they change. Reads are left out: looking at the original is common. */
const FILE_WRITE_TOOLS: Record<string, string> = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
};
/** Tools that run a shell command; any absolute path in it counts. */
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell']);

const defaultDependencies: SessionWorkspaceDependencies = {
  getSessionById: (sessionId) => sessionsDb.getSessionById(sessionId),
  fileExists: (filePath) => fsSync.existsSync(filePath),
  statFile: (filePath) => {
    try {
      const stat = fsSync.statSync(filePath);
      return { mtimeMs: stat.mtimeMs, size: stat.size };
    } catch {
      return null;
    }
  },
  readTextFileTail: async (filePath, maxBytes) => {
    const handle = await fsp.open(filePath, 'r');
    try {
      const { size } = await handle.stat();
      if (size <= maxBytes) {
        return await handle.readFile({ encoding: 'utf8' });
      }
      const buffer = Buffer.alloc(maxBytes);
      await handle.read(buffer, 0, maxBytes, size - maxBytes);
      const content = buffer.toString('utf8');
      // Drop the partial first row (and any split multi-byte character).
      const firstNewline = content.indexOf('\n');
      return firstNewline === -1 ? '' : content.slice(firstNewline + 1);
    } finally {
      await handle.close();
    }
  },
  runGit: runGitCommand,
  now: () => Date.now(),
};

/** Returns the `cwd` and `gitBranch` of the newest transcript row that has a `cwd`. */
export function findLatestTranscriptLocation(content: string): { cwd: string; gitBranch: string | null } | null {
  const lines = content.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line || !line.includes('"cwd"')) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      if (typeof row.cwd === 'string' && row.cwd) {
        const gitBranch = typeof row.gitBranch === 'string' && row.gitBranch && row.gitBranch !== 'HEAD'
          ? row.gitBranch
          : null;
        return { cwd: row.cwd, gitBranch };
      }
    } catch {
      // A torn or foreign row; keep looking further up.
    }
  }
  return null;
}

// Not after a word, a dot, "~", "-", "/" or ":" — so `a/b`, `~/x`, URLs and the "/" in `C:/x` are left out.
const POSIX_PATH = /(?<![\w.~\-/:])\/[^\s'"`;|&()<>{}$*?]+/g;
const WINDOWS_PATH = /(?<![\w])[A-Za-z]:[\\/][^\s'"`;|&()<>{}$*?]+/g;

/**
 * Absolute paths written in a shell command, as this computer spells them.
 * Git Bash spells `C:\x` as `/c/x`; on Windows that is turned back so it can
 * match a worktree path. The other system's paths are dropped: on a Mac,
 * `C:\x` would otherwise resolve against the server's own folder.
 */
export function absolutePathsInCommand(command: string, platform: NodeJS.Platform = process.platform): string[] {
  const trim = (value: string) => value.replace(/[,.:]+$/, '');
  if (platform !== 'win32') {
    return (command.match(POSIX_PATH) ?? []).map(trim);
  }
  const gitBash = (command.match(POSIX_PATH) ?? []).flatMap((value) => {
    const match = /^\/([A-Za-z])(\/.*)?$/.exec(trim(value));
    return match ? [`${match[1].toUpperCase()}:${match[2] ?? '/'}`] : [];
  });
  return [...(command.match(WINDOWS_PATH) ?? []).map(trim), ...gitBash];
}

/** Whether a path is absolute on this computer (a Windows path is not, on a Mac). */
const isAbsoluteHere = (value: string) =>
  process.platform === 'win32' ? path.win32.isAbsolute(value) && /^[A-Za-z]:[\\/]/.test(value) : path.posix.isAbsolute(value);

/** `cd <dir>` at the start of a command or after `&&`, `;`, `|` or a newline. */
const CD_TARGET = /(?:^|[;&|\n])\s*cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)/g;

/**
 * Folders a command moves into with `cd`, resolved against the folder the
 * command ran in, so `cd ../repo-feature && …` counts as that worktree.
 * `cd -`, `cd ~…` and variables are skipped.
 */
export function cdTargetsInCommand(command: string, cwd: string | null): string[] {
  const targets: string[] = [];
  for (const match of command.matchAll(CD_TARGET)) {
    const target = match[1].replace(/^["']|["']$/g, '');
    if (!target || target === '-' || target.startsWith('~') || target.includes('$')) continue;
    if (isAbsoluteHere(target)) targets.push(target);
    else if (cwd) targets.push(path.resolve(cwd, target));
  }
  return targets;
}

/**
 * The paths each recent tool call worked on, oldest first: the file a write
 * tool changed, or for a command the folders it `cd`s into and the absolute
 * paths it names. A command naming no folder ran where the session was, so it
 * counts for the `cwd` of its row. Reads and other tools are left out.
 */
export function findRecentToolPaths(content: string): string[][] {
  const calls: string[][] = [];
  for (const line of content.split('\n')) {
    if (!line.includes('"tool_use"')) continue;
    let row: { type?: unknown; cwd?: unknown; message?: { content?: unknown } };
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row.type !== 'assistant' || !Array.isArray(row.message?.content)) continue;
    const cwd = typeof row.cwd === 'string' && row.cwd ? row.cwd : null;
    for (const block of row.message.content as Array<Record<string, unknown>>) {
      if (block?.type !== 'tool_use' || typeof block.name !== 'string') continue;
      const input = (block.input ?? {}) as Record<string, unknown>;
      const fileKey = FILE_WRITE_TOOLS[block.name];
      let paths: string[] = [];
      if (fileKey && typeof input[fileKey] === 'string') {
        paths = [input[fileKey] as string];
      } else if (COMMAND_TOOLS.has(block.name) && typeof input.command === 'string') {
        paths = [...cdTargetsInCommand(input.command, cwd), ...absolutePathsInCommand(input.command)];
        if (paths.length === 0 && cwd) paths = [cwd];
      }
      const absolute = [...new Set(paths.filter(isAbsoluteHere))];
      if (absolute.length > 0) calls.push(absolute);
    }
  }
  return calls;
}

const comparable = (value: string) => {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

function samePath(a: string, b: string): boolean {
  return comparable(a) === comparable(b);
}

/** The worktree holding `target`: the longest worktree path it sits under (worktrees can nest in the original). */
function worktreeContaining(entries: WorktreePorcelainEntry[], target: string): WorktreePorcelainEntry | null {
  const wanted = comparable(target);
  let best: WorktreePorcelainEntry | null = null;
  let bestLength = -1;
  for (const entry of entries) {
    const root = comparable(entry.path);
    if ((wanted === root || wanted.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) && root.length > bestLength) {
      best = entry;
      bestLength = root.length;
    }
  }
  return best;
}

/**
 * Which of the repository's worktrees the recent calls worked in: each call
 * gives its worktrees a weight that shrinks with age, and the heaviest wins.
 * Returns null when no recent call touched the repository.
 */
export function pickWorkingWorktree(
  calls: string[][],
  entries: WorktreePorcelainEntry[],
): WorktreePorcelainEntry | null {
  const touched: WorktreePorcelainEntry[][] = [];
  for (let index = calls.length - 1; index >= 0 && touched.length < RECENT_CALLS; index -= 1) {
    const hits = new Set<WorktreePorcelainEntry>();
    for (const target of calls[index]) {
      const entry = worktreeContaining(entries, target);
      if (entry) hits.add(entry);
    }
    if (hits.size > 0) touched.push([...hits]);
  }
  if (touched.length === 0) return null;

  const scores = new Map<WorktreePorcelainEntry, number>();
  touched.forEach((hits, age) => {
    for (const entry of hits) scores.set(entry, (scores.get(entry) ?? 0) + CALL_DECAY ** age);
  });
  let winner: WorktreePorcelainEntry | null = null;
  let best = -1;
  // `touched` runs newest first, so on a tie the newer worktree is met first and kept.
  for (const hits of touched) {
    for (const entry of hits) {
      const score = scores.get(entry) ?? 0;
      if (score > best) {
        winner = entry;
        best = score;
      }
    }
  }
  return winner;
}

/** "budget-sheet-vector-score-p0" under "budget-sheet" reads as "vector-score-p0". */
export function worktreeShortName(worktreePath: string, originalPath: string | null): string {
  const name = path.basename(worktreePath);
  const original = originalPath ? path.basename(originalPath) : '';
  for (const separator of ['-', '_', '.']) {
    const prefix = `${original}${separator}`;
    if (original && name.length > prefix.length && name.startsWith(prefix)) {
      return name.slice(prefix.length);
    }
  }
  return name;
}

export function createSessionWorkspaceService(overrides: Partial<SessionWorkspaceDependencies> = {}) {
  const dependencies = { ...defaultDependencies, ...overrides };
  const worktreeLists = new Map<string, { at: number; signature: string; entries: WorktreePorcelainEntry[] }>();
  const results = new Map<string, {
    at: number;
    mtimeMs: number;
    size: number;
    projectPath: string | null;
    signature: string;
    result: SessionWorkspace;
  }>();

  /**
   * Changes whenever a worktree is added to or removed from the repository:
   * git keeps one folder per worktree under the original's `.git/worktrees`.
   */
  async function worktreeSignature(projectPath: string | null): Promise<string> {
    if (!projectPath) return '';
    const linked = await readLinkedWorktree(projectPath);
    const stat = dependencies.statFile(path.join(linked?.mainRoot ?? projectPath, '.git', 'worktrees'));
    return stat ? String(stat.mtimeMs) : 'none';
  }

  /** The repository's live worktrees (original first), or [] when the folder is not in one. */
  async function listWorktrees(projectPath: string, signature: string): Promise<WorktreePorcelainEntry[]> {
    const key = comparable(projectPath);
    const cached = worktreeLists.get(key);
    if (cached && cached.signature === signature && dependencies.now() - cached.at < WORKTREE_LIST_TTL_MS) {
      return cached.entries;
    }
    let entries: WorktreePorcelainEntry[] = [];
    try {
      const { stdout } = await dependencies.runGit(['worktree', 'list', '--porcelain'], projectPath);
      entries = parseWorktreeListPorcelain(stdout).filter((entry) => !entry.isPrunable);
    } catch {
      entries = [];
    }
    worktreeLists.set(key, { at: dependencies.now(), signature, entries });
    return entries;
  }

  /**
   * `previous` is the last answer for this transcript. When the newest calls no
   * longer say anything about the repository (a stretch of work in some other
   * folder, or tool results large enough to push the calls out of the tail),
   * that answer stands rather than flipping back to "original".
   */
  async function compute(session: SessionRow, previous: SessionWorkspace | null, signature: string): Promise<SessionWorkspace> {
    const empty: SessionWorkspace = { cwd: null, branch: null, worktree: null };
    // provider-parity step 4: only Claude stamps rows with its cwd and leaves tool calls
    // in its own shape; a Codex or Gemini conversation is read from its project folder
    // (its branch, or the worktree that folder is), without the branched-off guess.
    const isClaude = session.provider === 'claude';
    const content = isClaude ? await dependencies.readTextFileTail(session.jsonl_path as string, WORKSPACE_TAIL_BYTES) : '';
    const location = isClaude
      ? findLatestTranscriptLocation(content)
      : (session.project_path ? { cwd: session.project_path, gitBranch: null } : null);
    const projectPath = session.project_path;
    const cwd = location?.cwd ?? null;
    let branch = location?.gitBranch ?? null;

    // 1. The session itself moved into a worktree.
    if (cwd && !dependencies.fileExists(cwd)) {
      // The worktree was removed after the session last ran there.
      const match = CLAUDE_WORKTREE_PATTERN.exec(cwd);
      if (match) {
        const worktreePath = cwd.slice(0, match.index + match[0].length);
        return { cwd, branch, worktree: { name: match[1], path: worktreePath, exists: false, branch } };
      }
    } else if (cwd) {
      try {
        const { stdout } = await dependencies.runGit(
          ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir', '--abbrev-ref', 'HEAD'],
          cwd,
        );
        const [topLevel, gitDir, commonDir, head] = stdout.split(/\r?\n/).map((line) => line.trim());
        branch = head && head !== 'HEAD' ? head : branch;
        const isLinkedWorktree = Boolean(topLevel && gitDir && commonDir) && !samePath(gitDir, commonDir);
        // A worktree opened as its own project is already named by the project.
        if (isLinkedWorktree && !(projectPath && samePath(topLevel, projectPath))) {
          const original = path.dirname(commonDir);
          return {
            cwd,
            branch,
            worktree: { name: worktreeShortName(topLevel, original), path: topLevel, exists: true, branch },
          };
        }
      } catch {
        // Not a git folder, or git is missing: fall through to the tool calls.
      }
    }

    // 2. The session works in another worktree command by command.
    if (!projectPath || !dependencies.fileExists(projectPath)) return cwd ? { ...empty, cwd, branch } : empty;
    const entries = await listWorktrees(projectPath, signature);
    if (entries.length < 2) return { cwd, branch, worktree: null };
    const original = entries[0];
    const picked = pickWorkingWorktree(findRecentToolPaths(content), entries);
    // Kept only while the session itself has not moved: one that came back out of
    // a worktree (`ExitWorktree`) is where its cwd says.
    const kept = !picked && previous?.worktree?.exists && previous.cwd === cwd
      ? entries.find((entry) => samePath(entry.path, previous.worktree!.path)) ?? null
      : null;
    const winner = picked ?? kept;
    if (winner && !samePath(winner.path, projectPath) && !samePath(winner.path, original.path)) {
      return {
        cwd,
        branch,
        worktree: {
          name: worktreeShortName(winner.path, original.path),
          path: winner.path,
          exists: true,
          branch: winner.branch,
        },
      };
    }
    // Working in the original: either the project is the original, or a worktree
    // project's session went back to work there. Saying "original" tells the user
    // that none of the other worktrees is being changed.
    const worksInOriginal = winner
      ? samePath(winner.path, original.path)
      : samePath(original.path, projectPath);
    return {
      cwd,
      branch: worksInOriginal ? original.branch ?? branch : branch,
      worktree: null,
      inOriginal: worksInOriginal,
    };
  }

  /** Answers from the cache while the transcript is unchanged. */
  async function resolve(session: SessionRow): Promise<SessionWorkspace> {
    const empty: SessionWorkspace = { cwd: null, branch: null, worktree: null };
    // A transcript file is what the cache follows; Claude's carries a per-row cwd and its tool calls.
    if (!session.jsonl_path || !session.jsonl_path.endsWith('.jsonl')) return empty;
    const stat = dependencies.statFile(session.jsonl_path);
    if (!stat) return empty;
    const signature = await worktreeSignature(session.project_path);
    const cached = results.get(session.jsonl_path);
    if (
      cached
      && cached.mtimeMs === stat.mtimeMs
      && cached.size === stat.size
      && cached.projectPath === session.project_path
      && cached.signature === signature
      && dependencies.now() - cached.at < RESULT_TTL_MS
    ) {
      return cached.result;
    }
    const previous = cached?.projectPath === session.project_path ? cached.result : null;
    const result = await compute(session, previous, signature);
    results.set(session.jsonl_path, {
      at: dependencies.now(),
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      projectPath: session.project_path,
      signature,
      result,
    });
    return result;
  }

  return {
    async getSessionWorkspace(sessionId: string): Promise<SessionWorkspace> {
      const session = dependencies.getSessionById(sessionId);
      if (!session) {
        throw new AppError(`Session "${sessionId}" was not found.`, {
          code: 'SESSION_NOT_FOUND',
          statusCode: 404,
        });
      }
      return resolve(session);
    },

    /**
     * The worktree each session works in, for sidebar rows. Sessions that are
     * not Claude's, or work in their project folder, map to null. Never throws:
     * a row without a tag is better than a list that fails to load.
     */
    async getSessionWorkTrees(sessionIds: string[]): Promise<Map<string, SessionWorkTreeSummary | null>> {
      const answers = new Map<string, SessionWorkTreeSummary | null>();
      const queue = [...new Set(sessionIds)];
      const worker = async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          try {
            const session = dependencies.getSessionById(id);
            const result = session ? await resolve(session) : null;
            const worktree = result?.worktree;
            answers.set(id, worktree && worktree.exists
              ? { name: worktree.name, path: worktree.path, branch: worktree.branch ?? null }
              : null);
          } catch {
            answers.set(id, null);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(6, queue.length) }, worker));
      return answers;
    },
  };
}

export const sessionWorkspaceService = createSessionWorkspaceService();
