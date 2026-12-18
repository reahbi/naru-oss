import os from 'node:os';
import path from 'node:path';
import { promises as fsPromises } from 'node:fs';

import chokidar, { type FSWatcher } from 'chokidar';

import { codexHome } from '@/modules/providers/list/codex/codex-home.js';
import { projectsDb, readProjectDiscovery } from '@/modules/database/index.js';
import { ingestTranscriptSafely } from '@/modules/flow/index.js';

import { ClaudeSessionSynchronizer } from '@/modules/providers/list/claude/claude-session-synchronizer.provider.js';
import { sessionSynchronizerService } from '@/modules/providers/services/session-synchronizer.service.js';
import { broadcastSessionUpsertedBatch } from '@/modules/websocket/index.js';
import type { LLMProvider } from '@/shared/types.js';

type WatcherEventType = 'add' | 'change';

const PROVIDER_WATCH_PATHS: Array<{ provider: LLMProvider; rootPath: string }> = [
  {
    provider: 'claude',
    rootPath: path.join(os.homedir(), '.claude', 'projects'),
  },
  {
    provider: 'cursor',
    rootPath: path.join(os.homedir(), '.cursor', 'projects'),
  },
  {
    provider: 'codex',
    rootPath: path.join(codexHome(), 'sessions'),
  },
  {
    provider: 'opencode',
    rootPath: path.join(os.homedir(), '.local', 'share', 'opencode'),
  },
  {
    provider: 'gemini',
    rootPath: path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
  },
];

/**
 * What the watcher never descends into or reports. These used to be glob
 * strings, which chokidar v4 no longer understands: it takes a path, a RegExp
 * or a function, so the globs matched nothing and every file under every
 * provider root was watched and, with polling, stat()ed every interval (#1156).
 */
const IGNORED_DIRECTORY_NAMES = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  // Claude writes a subagent's transcript and large tool outputs here. The
  // synchronizer skips them already (#880); ignoring them here keeps the
  // watcher from walking them at all.
  'subagents',
  'tool-results',
  // Gemini (agy) stores tens of thousands of per-step outputs, background task
  // logs and scratch files alongside `.system_generated/logs/transcript.jsonl`.
  // Only `transcript.jsonl` is indexed; skipping these keeps polling fast and
  // avoids walking ~20,000+ irrelevant files every interval.
  'steps',
  'tasks',
  'scratch',
]);
const IGNORED_FILE_NAMES = new Set(['.DS_Store']);
const IGNORED_FILE_SUFFIXES = ['.tmp', '.swp'];

/**
 * Builds chokidar's `ignored` matcher for one watch root.
 *
 * Only the part of the path below `rootPath` is checked, so a home directory
 * that happens to sit under `/build` or `/dist` cannot hide a whole provider.
 *
 * Exported for the providers module's tests, which run it against chokidar on
 * a real directory tree.
 */
/**
 * naru: chokidar v4 dropped native macOS `fsevents` and opens one `fs.watch`
 * handle per subdirectory/file when `usePolling` is false. On a Mac with
 * thousands of Gemini/Codex session folders that hits EMFILE (~27,000 handles)
 * and breaks subprocess spawning (`spawn EBADF`). Keep `usePolling: true` by
 * default everywhere unless `CHOKIDAR_USEPOLLING=false|0` explicitly opts in.
 */
export function shouldUsePollingForWatch(
  _rootPath: string,
  _platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const override = env.CHOKIDAR_USEPOLLING?.trim().toLowerCase();
  if (override === 'false' || override === '0') return false;
  return true;
}

export function createWatcherIgnoredMatcher(
  rootPath: string,
  /** naru (M3): when given, a top-level folder under the root is only watched if this allows it. */
  allowTopLevel?: (folderName: string) => boolean,
): (filePath: string) => boolean {
  return (filePath: string) => {
    const relativePath = path.relative(rootPath, filePath);
    // Outside the root is `..` as a whole component, or an absolute result
    // (another drive on Windows). A child called `..archive` is still inside.
    const isOutsideRoot = relativePath === '..'
      || relativePath.startsWith(`..${path.sep}`)
      || path.isAbsolute(relativePath);
    if (!relativePath || isOutsideRoot) {
      return false;
    }

    const segments = relativePath.split(path.sep);
    if (allowTopLevel && !allowTopLevel(segments[0])) {
      return true;
    }
    const baseName = segments[segments.length - 1];
    if (IGNORED_FILE_NAMES.has(baseName) || IGNORED_FILE_SUFFIXES.some((suffix) => baseName.endsWith(suffix))) {
      return true;
    }

    return segments.some((segment) => IGNORED_DIRECTORY_NAMES.has(segment));
  };
}

const PROJECTS_UPDATE_DEBOUNCE_MS = 500;
const PROJECTS_UPDATE_MAX_WAIT_MS = 2_000;

const watchers: FSWatcher[] = [];

/**
 * naru (M3, multi-machine §4): Claude keeps one folder per project under
 * ~/.claude/projects, named after the project path with every character
 * other than a letter or digit turned into '-'. Only folders of registered
 * projects are watched (unless projectDiscovery is 'all'); the startup and
 * list-time scans still index the rest so the wizard can offer them.
 */
export function encodeClaudeProjectFolder(projectPath: string): string {
  return projectPath.replace(/[^A-Za-z0-9]/g, '-');
}

/**
 * naru: whether a folder under ~/.claude/projects belongs to a registered
 * project.
 *
 * A session that works below its project root — `cd` into a subdirectory, or
 * into a git worktree under `.claude/worktrees/` — makes the CLI move its
 * transcript into a *different* folder, named after that deeper path. Because
 * the encoding turns every separator into '-', such a folder is always the
 * project's own folder plus a suffix, so the prefix test keeps the session
 * watched: without it the transcript went quiet mid-conversation and the
 * sidebar stopped hearing about the turn it was running.
 *
 * The encoding cannot tell `work/other` from `work-other`, so a sibling
 * project whose name begins with a registered one is watched too. Erring that
 * way costs a few watched files; erring the other way loses a conversation.
 */
export function createRegisteredClaudeFolderFilter(
  registeredFolders: Iterable<string>,
): (folderName: string) => boolean {
  const exact = new Set(registeredFolders);
  const prefixes = [...exact].map((folder) => `${folder}-`);
  return (folderName: string) => exact.has(folderName) || prefixes.some((prefix) => folderName.startsWith(prefix));
}

const REGISTERED_FOLDERS_TTL_MS = 10_000;
let registeredFoldersCache: { at: number; filter: ((folderName: string) => boolean) | null } = {
  at: 0,
  filter: null,
};

/** The filter for the registered projects, or `null` to watch everything. */
function registeredClaudeFolderFilter(): ((folderName: string) => boolean) | null {
  const now = Date.now();
  if (now - registeredFoldersCache.at < REGISTERED_FOLDERS_TTL_MS) {
    return registeredFoldersCache.filter;
  }
  let filter: ((folderName: string) => boolean) | null = null;
  try {
    if (readProjectDiscovery() === 'registered') {
      filter = createRegisteredClaudeFolderFilter(
        projectsDb.getProjectPaths().map((row) => encodeClaudeProjectFolder(row.project_path)),
      );
    }
  } catch {
    filter = null; // database not ready: watch everything rather than nothing
  }
  registeredFoldersCache = { at: now, filter };
  return filter;
}

let claudeWatcher: FSWatcher | null = null;
const CLAUDE_PROJECTS_ROOT = path.join(os.homedir(), '.claude', 'projects');

/** naru (M3): start watching a project's Claude folder right after it is registered. */
export function watchRegisteredProject(projectPath: string): void {
  registeredFoldersCache = { at: 0, filter: null };
  if (claudeWatcher) {
    claudeWatcher.add(path.join(CLAUDE_PROJECTS_ROOT, encodeClaudeProjectFolder(projectPath)));
  }
}

/** naru: how many paths the Claude watcher holds (for the M3 measurement). */
export function countClaudeWatchedPaths(): number {
  if (!claudeWatcher) return 0;
  return Object.values(claudeWatcher.getWatched()).reduce((total, entries) => total + entries.length, 0);
}

type PendingWatcherUpdate = {
  providers: Set<LLMProvider>;
  changeTypes: Set<WatcherEventType>;
  /**
   * Provider-native session ids reported by the synchronizers. They are
   * translated back to app-facing session rows at flush time, because the
   * transcript file names on disk only ever contain provider ids.
   */
  updatedSessionIds: Set<string>;
};

let pendingWatcherUpdate: PendingWatcherUpdate | null = null;
let pendingWatcherUpdateStartedAt: number | null = null;
let pendingWatcherFlushTimer: ReturnType<typeof setTimeout> | null = null;
let watcherRefreshInFlight = false;
let watcherRescheduleAfterRefresh = false;

/**
 * Filters watcher events to provider-specific session artifact file types.
 */
function isWatcherTargetFile(provider: LLMProvider, filePath: string): boolean {
  if (provider === 'opencode') {
    return path.basename(filePath) === 'opencode.db';
  }

  if (provider === 'gemini') {
    return path.basename(filePath) === 'transcript.jsonl';
  }

  return filePath.endsWith('.jsonl');
}

function clearPendingWatcherFlushTimer(): void {
  if (pendingWatcherFlushTimer) {
    clearTimeout(pendingWatcherFlushTimer);
    pendingWatcherFlushTimer = null;
  }
}

function schedulePendingWatcherFlush(): void {
  if (!pendingWatcherUpdate) {
    return;
  }

  const now = Date.now();
  if (pendingWatcherUpdateStartedAt === null) {
    pendingWatcherUpdateStartedAt = now;
  }

  const elapsed = now - pendingWatcherUpdateStartedAt;
  const remainingMaxWait = Math.max(0, PROJECTS_UPDATE_MAX_WAIT_MS - elapsed);
  const delay = Math.min(PROJECTS_UPDATE_DEBOUNCE_MS, remainingMaxWait);

  clearPendingWatcherFlushTimer();
  pendingWatcherFlushTimer = setTimeout(() => {
    void flushPendingWatcherUpdate();
  }, delay);
}

function queuePendingWatcherUpdate(
  eventType: WatcherEventType,
  provider: LLMProvider,
  updatedSessionId: string | null
): void {
  if (!pendingWatcherUpdate) {
    pendingWatcherUpdate = {
      providers: new Set<LLMProvider>(),
      changeTypes: new Set<WatcherEventType>(),
      updatedSessionIds: new Set<string>(),
    };
  }

  pendingWatcherUpdate.providers.add(provider);
  pendingWatcherUpdate.changeTypes.add(eventType);
  if (updatedSessionId) {
    pendingWatcherUpdate.updatedSessionIds.add(updatedSessionId);
  }

  schedulePendingWatcherFlush();
}

async function flushPendingWatcherUpdate(): Promise<void> {
  clearPendingWatcherFlushTimer();

  if (!pendingWatcherUpdate) {
    return;
  }

  if (watcherRefreshInFlight) {
    watcherRescheduleAfterRefresh = true;
    return;
  }

  const queuedUpdate = pendingWatcherUpdate;
  pendingWatcherUpdate = null;
  pendingWatcherUpdateStartedAt = null;
  watcherRefreshInFlight = true;

  try {
    // Per-session deltas instead of full project snapshots: an upsert of one
    // session can never clobber unrelated client state, so the frontend needs
    // no "suppress updates while a run is active" protection logic.
    await broadcastSessionUpsertedBatch(queuedUpdate.updatedSessionIds);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('Session watcher refresh failed while broadcasting session_upserted', { error: message });
  } finally {
    watcherRefreshInFlight = false;

    if (pendingWatcherUpdate || watcherRescheduleAfterRefresh) {
      watcherRescheduleAfterRefresh = false;
      schedulePendingWatcherFlush();
    }
  }
}

/**
 * Handles file watcher updates and triggers provider file-level synchronization.
 */
async function onUpdate(
  eventType: WatcherEventType,
  filePath: string,
  provider: LLMProvider
): Promise<void> {
  if (!isWatcherTargetFile(provider, filePath)) {
    return;
  }

  try {
    const result = await sessionSynchronizerService.synchronizeProviderFile(provider, filePath);
    if (!result.indexed) {
      return;
    }

    console.log(`Session synchronization triggered by ${eventType} event for provider "${provider}"`, {
      filePath,
      sessionId: result.sessionId,
    });
    // naru (M10, specs/flow.md §5.1): the turn reaches the work log before
    // session_upserted goes out, so a client reading the flow then sees it.
    // provider-parity step 2: Codex rollouts too.
    if ((provider === 'claude' || provider === 'gemini' || provider === 'codex') && result.sessionId) {
      await ingestTranscriptSafely(filePath, result.sessionId);
    }
    queuePendingWatcherUpdate(eventType, provider, result.sessionId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Session watcher sync failed for provider "${provider}"`, {
      eventType,
      filePath,
      error: message,
    });
  }
}

/**
 * Starts provider filesystem watchers and performs initial DB synchronization.
 */
export async function initializeSessionsWatcher(): Promise<void> {
  console.log('Setting up session watchers');

  const initialSync = await sessionSynchronizerService.synchronizeSessions();
  console.log('Initial session synchronization complete', {
    processedByProvider: initialSync.processedByProvider,
    prunedOrphans: initialSync.prunedOrphans,
    relocatedTranscripts: initialSync.relocatedTranscripts,
    failures: initialSync.failures,
  });

  // naru: names indexed before name sources existed are sorted out once, in
  // the background, so the sidebar never waits on it.
  void new ClaudeSessionSynchronizer().classifyUnsourcedNames()
    .then(async (changed) => {
      if (changed.length > 0) {
        console.log('[Sessions] replaced first-prompt session names with Claude titles', { changed: changed.length });
        await broadcastSessionUpsertedBatch(changed);
      }
    })
    .catch((error) => {
      console.warn('[Sessions] session name classification failed', error instanceof Error ? error.message : error);
    });

  for (const { provider, rootPath } of PROVIDER_WATCH_PATHS) {
    try {
      await fsPromises.mkdir(rootPath, { recursive: true });

      const allowTopLevel = provider === 'claude'
        ? (folderName: string) => {
          const allowed = registeredClaudeFolderFilter();
          return allowed === null || allowed(folderName);
        }
        : undefined;
      const usePolling = shouldUsePollingForWatch(rootPath);
      const watcher = chokidar.watch(rootPath, {
        ignored: createWatcherIgnoredMatcher(rootPath, allowTopLevel),
        persistent: true,
        ignoreInitial: true,
        followSymlinks: false,
        depth: 6,
        usePolling,
        ...(usePolling ? { interval: 6_000, binaryInterval: 6_000 } : {}),
      });

      watcher
        .on('add', (filePath: string) => {
          void onUpdate('add', filePath, provider);
        })
        .on('change', (filePath: string) => {
          void onUpdate('change', filePath, provider);
        })
        .on('error', (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`Session watcher error for provider "${provider}"`, { error: message });
        });

      watchers.push(watcher);
      if (provider === 'claude') {
        claudeWatcher = watcher;
        watcher.on('ready', () => {
          console.log('[naru] Claude session watcher ready', { watchedPaths: countClaudeWatchedPaths() });
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Failed to initialize session watcher for provider "${provider}"`, {
        rootPath,
        error: message,
      });
    }
  }
}

/**
 * Stops all active provider session watchers.
 */
export async function closeSessionsWatcher(): Promise<void> {
  clearPendingWatcherFlushTimer();

  await Promise.all(
    watchers.map(async (watcher) => {
      try {
        await watcher.close();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('Failed to close session watcher', { error: message });
      }
    })
  );
  watchers.length = 0;
  claudeWatcher = null;
  pendingWatcherUpdate = null;
  pendingWatcherUpdateStartedAt = null;
  watcherRefreshInFlight = false;
  watcherRescheduleAfterRefresh = false;
}
