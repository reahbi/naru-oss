/**
 * naru: where a session is actually working right now.
 *
 * A session stays listed under the project it was started in, but its work
 * often happens in another git worktree of the same repository:
 *
 * - Claude moved into one (`EnterWorktree`, or a `cd` that stuck). Claude stamps
 *   every transcript row with the `cwd` it ran in, so the newest row says so.
 * - Claude, Codex or Gemini branched off into a worktree beside the original
 *   (via naru's `prepare_worktree` tool or by running `git worktree add`), then
 *   works there command by command or by editing files under that path. Those
 *   paths are matched against the repository's worktrees, newer calls counting
 *   for more, and an explicit `prepared_worktree_path` persisted on the session
 *   row takes precedence immediately without waiting for transcript tail rows.
 *
 * The chat header shows the result as a badge, and every sidebar row carries it
 * (`workTree`), so a conversation that branched off says where it went.
 */
import fsSync from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { sessionsDb } from '@/modules/database/index.js';
import { agyTranscriptPathFor, resolveAgyTranscriptPath } from '@/modules/providers/list/gemini/gemini-sessions.provider.js';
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
  resolveGeminiTranscriptPath?: (session: SessionRow) => string | null;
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

/** Claude tools whose input names the file they change. Reads are left out: looking at the original is common. */
const FILE_WRITE_TOOLS: Record<string, string> = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
};
/** Claude tools that run a shell command; any absolute path in it counts. */
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell']);

/** Gemini (`agy`) tools whose input names the file they change. */
const AGY_FILE_WRITE_TOOLS: Record<string, readonly string[]> = {
  write_file: ['Path', 'TargetFile', 'path', 'file_path'],
  write_to_file: ['Path', 'TargetFile', 'path', 'file_path'],
  edit_file: ['Path', 'TargetFile', 'path', 'file_path'],
  multi_replace_file_content: ['Path', 'TargetFile', 'path', 'file_path'],
  replace_file_content: ['Path', 'TargetFile', 'path', 'file_path'],
  sed_file: ['Path', 'TargetFile', 'path', 'file_path'],
  notebook_edit: ['Path', 'NotebookPath', 'path', 'file_path'],
};

const SUPPORTED_TRACKING_PROVIDERS = new Set(['claude', 'codex', 'gemini']);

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
  resolveGeminiTranscriptPath: (session) => {
    const recorded = session.jsonl_path?.endsWith('.jsonl') ? session.jsonl_path : null;
    const candidate = recorded || (session.provider_session_id ? agyTranscriptPathFor(session.provider_session_id) : null);
    return candidate ? resolveAgyTranscriptPath(candidate) : null;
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
const isAbsoluteHere = (value: string, platform: NodeJS.Platform = process.platform) =>
  platform === 'win32'
    ? path.win32.isAbsolute(value) && /^[A-Za-z]:[\\/]/.test(value)
    : path.posix.isAbsolute(value);

/** Whether a path clearly belongs to another operating system and should be ignored here. */
const isForeignOsPath = (value: string, platform: NodeJS.Platform = process.platform) =>
  platform !== 'win32' && /^[A-Za-z]:[\\/]/.test(value);

/** Resolves a path reported by a tool (absolute or relative to `cwd`) into an absolute path on this OS. */
function resolveToolPath(raw: string, cwd: string | null, platform: NodeJS.Platform = process.platform): string | null {
  const cleaned = raw.trim().replace(/^file:\/\//, '').replace(/^["']|["']$/g, '');
  if (!cleaned || isForeignOsPath(cleaned, platform)) return null;
  if (isAbsoluteHere(cleaned, platform)) return cleaned;
  if (platform === 'win32') {
    const gitBash = /^\/([A-Za-z])(\/.*)?$/.exec(cleaned);
    if (gitBash) return `${gitBash[1].toUpperCase()}:${gitBash[2] ?? '/'}`;
  }
  if (!cwd || !isAbsoluteHere(cwd, platform)) return null;
  return platform === 'win32' ? path.win32.resolve(cwd, cleaned) : path.posix.resolve(cwd, cleaned);
}

/**
 * Unwraps shell wrappers like `['/bin/zsh', '-lc', 'cd ../wt && npm test']`,
 * `['powershell', '-Command', 'Set-Location ../wt; npm test']`, or
 * `bash -lc "cd ../wt && npm test"` so `cdTargetsInCommand` sees the real command.
 */
export function unwrapShellCommand(command: unknown): string {
  if (Array.isArray(command)) {
    const parts = command.map((item) => (typeof item === 'string' ? item : '')).filter(Boolean);
    if (parts.length >= 3) {
      const flag = parts[1].toLowerCase();
      if (flag === '-c' || flag === '-lc' || flag === '-ic' || flag === '/c' || flag === '-command') {
        return parts.slice(2).join(' ');
      }
    }
    return parts.join(' ');
  }
  if (typeof command !== 'string') return '';
  const trimmed = command.trim();
  const wrapped = /^(?:(?:\/?[\w./\\-]+)?(?:ba|z|da|k|a)?sh\s+-(?:l|i)?c|(?:cmd(?:\.exe)?\s+\/c)|(?:(?:powershell|pwsh)(?:\.exe)?\s+-Command))\s+(?:"([\s\S]*)"|'([\s\S]*)'|([\s\S]+))$/i.exec(trimmed);
  if (wrapped) {
    return wrapped[1] ?? wrapped[2] ?? wrapped[3] ?? trimmed;
  }
  return trimmed;
}

/**
 * `cd <dir>`, `cd /d <dir>` (Windows cmd) or `Set-Location <dir>` (PowerShell)
 * at the start of a command or after `&&`, `;`, `|` or a newline.
 */
const CD_TARGET = /(?:^|[;&|\n])\s*(?:cd(?:\s+\/[dD])?|Set-Location(?:\s+-Path)?)\s+("[^"]+"|'[^']+'|[^\s;&|]+)/gi;

/**
 * Folders a command moves into with `cd` / `Set-Location`, resolved against the
 * folder the command ran in, so `cd ../repo-feature && …` counts as that worktree.
 * `cd -`, `cd ~…` and variables are skipped.
 */
export function cdTargetsInCommand(
  command: string,
  cwd: string | null,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const targets: string[] = [];
  const unwrapped = unwrapShellCommand(command);
  for (const match of unwrapped.matchAll(CD_TARGET)) {
    const target = match[1].replace(/^["']|["']$/g, '');
    if (!target || target === '-' || target.startsWith('~') || target.includes('$')) continue;
    const resolved = resolveToolPath(target, cwd, platform);
    if (resolved) targets.push(resolved);
  }
  return targets;
}

/**
 * The paths each recent Claude tool call worked on, oldest first: the file a
 * write tool changed, or for a command the folders it `cd`s into and the
 * absolute paths it names. A command naming no folder ran where the session
 * was, so it counts for the `cwd` of its row. Reads and other tools are left out.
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
        const resolved = resolveToolPath(input[fileKey] as string, cwd);
        if (resolved) paths = [resolved];
      } else if (COMMAND_TOOLS.has(block.name) && typeof input.command === 'string') {
        const unwrapped = unwrapShellCommand(input.command);
        paths = [...cdTargetsInCommand(unwrapped, cwd), ...absolutePathsInCommand(unwrapped)];
        if (paths.length === 0 && cwd) paths = [cwd];
      }
      const absolute = [...new Set(paths.filter((p) => isAbsoluteHere(p)))];
      if (absolute.length > 0) calls.push(absolute);
    }
  }
  return calls;
}

/** agy stores tool arguments as JSON-encoded strings inside transcript rows. */
function readAgyArgument(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || !/^["[{]/.test(trimmed)) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

/** Extracts recent write/command paths from an Antigravity (`agy`) JSONL transcript. */
export function findRecentGeminiToolPaths(content: string, fallbackCwd: string | null): string[][] {
  const calls: string[][] = [];
  for (const line of content.split('\n')) {
    if (!line.includes('PLANNER_RESPONSE') || !line.includes('tool_calls')) continue;
    let row: { type?: unknown; tool_calls?: unknown };
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row.type !== 'PLANNER_RESPONSE' || !Array.isArray(row.tool_calls)) continue;
    for (const rawCall of row.tool_calls) {
      const call = (rawCall ?? {}) as { name?: unknown; args?: unknown };
      const name = typeof call.name === 'string' ? call.name : '';
      const rawArgs = readAgyArgument(call.args);
      const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;

      let paths: string[] = [];
      const fileKeys = AGY_FILE_WRITE_TOOLS[name];
      if (fileKeys) {
        for (const key of fileKeys) {
          const val = readAgyArgument(args[key]);
          if (typeof val === 'string' && val.trim()) {
            const resolved = resolveToolPath(val, fallbackCwd);
            if (resolved) paths.push(resolved);
            break;
          }
        }
      } else if (name === 'run_command') {
        const rawCwd = readAgyArgument(args.Cwd ?? args.cwd);
        const cmdCwd = (typeof rawCwd === 'string' && resolveToolPath(rawCwd, fallbackCwd)) || fallbackCwd;
        const rawCmd = readAgyArgument(args.CommandLine ?? args.Command ?? args.command);
        const unwrapped = unwrapShellCommand(rawCmd);
        const cmdPaths = [
          ...cdTargetsInCommand(unwrapped, cmdCwd),
          ...absolutePathsInCommand(unwrapped),
        ];
        if (cmdPaths.length > 0) {
          paths = cmdPaths;
        } else if (cmdCwd) {
          paths = [cmdCwd];
        }
      }

      const absolute = [...new Set(paths.filter((p) => isAbsoluteHere(p)))];
      if (absolute.length > 0) calls.push(absolute);
    }
  }
  return calls;
}

const PATCH_FILE_LINE = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*(.+)$/gm;

function extractPatchPaths(patchText: string, cwd: string | null): string[] {
  const results: string[] = [];
  for (const match of patchText.matchAll(PATCH_FILE_LINE)) {
    const resolved = resolveToolPath(match[1], cwd);
    if (resolved) results.push(resolved);
  }
  return results;
}

/** Extracts recent write/command paths from a Codex rollout JSONL transcript. */
export function findRecentCodexToolPaths(content: string, fallbackCwd: string | null): string[][] {
  const calls: string[][] = [];
  let currentCwd = fallbackCwd;

  const pushPaths = (rawPaths: string[]) => {
    const absolute = [...new Set(rawPaths.filter((p) => isAbsoluteHere(p)))];
    if (absolute.length > 0) calls.push(absolute);
  };

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row: { type?: unknown; payload?: Record<string, unknown> };
    try {
      row = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const payload = row.payload;
    if (!payload || typeof payload !== 'object') continue;

    if (row.type === 'turn_context' || row.type === 'session_meta') {
      if (typeof payload.cwd === 'string' && payload.cwd) {
        currentCwd = payload.cwd;
      }
      continue;
    }

    if (row.type === 'event_msg') {
      const eventType = payload.type;
      if (eventType === 'item_completed') {
        const item = payload.item as Record<string, unknown> | undefined;
        if (!item || typeof item !== 'object') continue;
        if (item.type === 'CommandExecution') {
          const itemCwdRaw = typeof item.cwd === 'string' ? item.cwd : (typeof item.workdir === 'string' ? item.workdir : null);
          const cmdCwd = (itemCwdRaw && resolveToolPath(itemCwdRaw, currentCwd)) || currentCwd;
          const unwrapped = unwrapShellCommand(item.command);
          const cmdPaths = [
            ...cdTargetsInCommand(unwrapped, cmdCwd),
            ...absolutePathsInCommand(unwrapped),
          ];
          pushPaths(cmdPaths.length > 0 ? cmdPaths : (cmdCwd ? [cmdCwd] : []));
        } else if (item.type === 'FileChange') {
          const changes = item.changes;
          const paths: string[] = [];
          if (Array.isArray(changes)) {
            for (const change of changes) {
              const p = (change as Record<string, unknown> | null)?.path;
              if (typeof p === 'string') {
                const resolved = resolveToolPath(p, currentCwd);
                if (resolved) paths.push(resolved);
              }
            }
          } else if (changes && typeof changes === 'object') {
            for (const filePath of Object.keys(changes as Record<string, unknown>)) {
              const resolved = resolveToolPath(filePath, currentCwd);
              if (resolved) paths.push(resolved);
            }
          }
          pushPaths(paths);
        }
      } else if (eventType === 'patch_apply_end') {
        const changes = payload.changes;
        if (changes && typeof changes === 'object') {
          const paths: string[] = [];
          for (const filePath of Object.keys(changes as Record<string, unknown>)) {
            const resolved = resolveToolPath(filePath, currentCwd);
            if (resolved) paths.push(resolved);
          }
          pushPaths(paths);
        }
      }
      continue;
    }

    if (row.type === 'response_item' && payload.type === 'function_call') {
      const name = typeof payload.name === 'string' ? payload.name : '';
      let args: Record<string, unknown> = {};
      if (typeof payload.arguments === 'string') {
        try {
          const parsed = JSON.parse(payload.arguments);
          if (parsed && typeof parsed === 'object') args = parsed as Record<string, unknown>;
        } catch {
          if (name === 'apply_patch') {
            pushPaths(extractPatchPaths(payload.arguments, currentCwd));
            continue;
          }
        }
      } else if (payload.arguments && typeof payload.arguments === 'object') {
        args = payload.arguments as Record<string, unknown>;
      }

      if (name === 'exec_command' || name === 'shell_command' || name === 'shell') {
        const rawDir = typeof args.workdir === 'string' ? args.workdir : (typeof args.cwd === 'string' ? args.cwd : null);
        const cmdCwd = (rawDir && resolveToolPath(rawDir, currentCwd)) || currentCwd;
        const unwrapped = unwrapShellCommand(args.cmd ?? args.command);
        const cmdPaths = [
          ...cdTargetsInCommand(unwrapped, cmdCwd),
          ...absolutePathsInCommand(unwrapped),
        ];
        pushPaths(cmdPaths.length > 0 ? cmdPaths : (cmdCwd ? [cmdCwd] : []));
      } else if (name === 'apply_patch') {
        const patchText = typeof args.input === 'string' ? args.input : (typeof args.patch === 'string' ? args.patch : '');
        if (patchText) pushPaths(extractPatchPaths(patchText, currentCwd));
      }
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
    transcriptPath: string | null;
    explicitPath: string | null;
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

  function resolveTranscriptPath(session: SessionRow): string | null {
    if (session.provider === 'gemini') {
      return dependencies.resolveGeminiTranscriptPath
        ? dependencies.resolveGeminiTranscriptPath(session)
        : (session.jsonl_path?.endsWith('.jsonl') ? session.jsonl_path : null);
    }
    return session.jsonl_path?.endsWith('.jsonl') ? session.jsonl_path : null;
  }

  function extractProviderToolPaths(provider: string, content: string, fallbackCwd: string | null): string[][] {
    if (!content) return [];
    if (provider === 'claude') return findRecentToolPaths(content);
    if (provider === 'gemini') return findRecentGeminiToolPaths(content, fallbackCwd);
    if (provider === 'codex') return findRecentCodexToolPaths(content, fallbackCwd);
    return [];
  }

  /**
   * `previous` is the last answer for this session. When the newest calls no
   * longer say anything about the repository (a stretch of work in some other
   * folder, or tool results large enough to push the calls out of the tail),
   * that answer stands rather than flipping back to "original".
   */
  async function compute(
    session: SessionRow,
    transcriptPath: string | null,
    previous: SessionWorkspace | null,
    signature: string,
  ): Promise<SessionWorkspace> {
    const empty: SessionWorkspace = { cwd: null, branch: null, worktree: null };
    const projectPath = session.project_path;
    const explicitPath = session.prepared_worktree_path ?? null;

    // 0. An explicit worktree prepared mid-session by naru (`prepare_worktree`) takes precedence
    // immediately — even during Turn 1 before a transcript file exists on disk.
    if (explicitPath && (!projectPath || !samePath(explicitPath, projectPath))) {
      const explicitExists = dependencies.fileExists(explicitPath);
      if (explicitExists) {
        const entries = projectPath && dependencies.fileExists(projectPath)
          ? await listWorktrees(projectPath, signature)
          : [];
        const matched = entries.find((entry) => samePath(entry.path, explicitPath)) ?? null;
        const originalPath = entries[0]?.path ?? projectPath;
        const branch = matched?.branch ?? session.prepared_worktree_branch ?? null;
        return {
          cwd: projectPath,
          branch,
          worktree: {
            name: worktreeShortName(explicitPath, originalPath),
            path: explicitPath,
            exists: true,
            branch,
          },
        };
      }
      return {
        cwd: projectPath,
        branch: session.prepared_worktree_branch ?? null,
        worktree: {
          name: worktreeShortName(explicitPath, projectPath),
          path: explicitPath,
          exists: false,
          branch: session.prepared_worktree_branch ?? null,
        },
      };
    }

    const isClaude = session.provider === 'claude';
    const trackProvider = SUPPORTED_TRACKING_PROVIDERS.has(session.provider);
    const content = trackProvider && transcriptPath
      ? await dependencies.readTextFileTail(transcriptPath, WORKSPACE_TAIL_BYTES)
      : '';
    const location = isClaude
      ? findLatestTranscriptLocation(content)
      : (projectPath ? { cwd: projectPath, gitBranch: null } : null);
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

    // 2. The session works in another worktree command by command (Claude, Codex, Gemini).
    if (!projectPath || !dependencies.fileExists(projectPath)) return cwd ? { ...empty, cwd, branch } : empty;
    const entries = await listWorktrees(projectPath, signature);
    if (entries.length < 2) return { cwd, branch, worktree: null };
    const original = entries[0];
    const picked = trackProvider
      ? pickWorkingWorktree(extractProviderToolPaths(session.provider, content, cwd ?? projectPath), entries)
      : null;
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

  /** Answers from the cache while the transcript and explicit mapping are unchanged. */
  async function resolve(session: SessionRow): Promise<SessionWorkspace> {
    const empty: SessionWorkspace = { cwd: null, branch: null, worktree: null };
    const explicitPath = session.prepared_worktree_path ?? null;
    const transcriptPath = resolveTranscriptPath(session);
    const stat = transcriptPath ? dependencies.statFile(transcriptPath) : null;
    const readableTranscript = stat ? transcriptPath : null;

    if (!explicitPath && !readableTranscript) {
      return empty;
    }

    const signature = await worktreeSignature(session.project_path);
    const cacheKey = session.session_id || readableTranscript || explicitPath || '';
    const cached = results.get(cacheKey);
    const mtimeMs = stat?.mtimeMs ?? 0;
    const size = stat?.size ?? 0;
    if (
      cached
      && cached.transcriptPath === readableTranscript
      && cached.explicitPath === explicitPath
      && cached.mtimeMs === mtimeMs
      && cached.size === size
      && cached.projectPath === session.project_path
      && cached.signature === signature
      && dependencies.now() - cached.at < RESULT_TTL_MS
    ) {
      return cached.result;
    }
    const previous = cached?.projectPath === session.project_path ? cached.result : null;
    const result = await compute(session, readableTranscript, previous, signature);
    results.set(cacheKey, {
      at: dependencies.now(),
      transcriptPath: readableTranscript,
      explicitPath,
      mtimeMs,
      size,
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

    /** Clears one session's cached workspace immediately after `prepare_worktree` writes a mapping. */
    invalidateSession(sessionId: string): void {
      results.delete(sessionId);
    },

    /**
     * The worktree each session works in, for sidebar rows. Sessions working
     * in their project folder, or of unsupported providers, map to null. Never
     * throws: a row without a tag is better than a list that fails to load.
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
