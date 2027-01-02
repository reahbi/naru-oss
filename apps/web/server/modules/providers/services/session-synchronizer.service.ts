import path from 'node:path';
import { access, readdir } from 'node:fs/promises';

import { scanStateDb, sessionsDb } from '@/modules/database/index.js';
import { readExternalSyncProviders } from '@/modules/projects/services/history-import.service.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';
import type { LLMProvider } from '@/shared/types.js';
import { findClaudeBackupCopy } from '@/shared/claude-transcript-backup.js';

type SessionSynchronizeResult = {
  processedByProvider: Record<LLMProvider, number>;
  /** Indexed sessions dropped because their transcript file no longer exists. */
  prunedOrphans: number;
  /** naru: rows whose transcript had only moved, repointed instead of dropped. */
  relocatedTranscripts: number;
  failures: string[];
};

const pathExists = async (target: string): Promise<boolean> => {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
};

/**
 * naru: where a transcript that is no longer at its indexed path went.
 *
 * Claude names the folder under `~/.claude/projects` after the session's
 * working directory, so a `cd` into a git worktree — or into any
 * subdirectory — mid-session makes the CLI move the transcript into a sibling
 * folder under the same provider root. The row still points at the old path,
 * and the file "disappearing" there says nothing about the conversation.
 *
 * Only sibling folders of the indexed path are searched, and only their top
 * level: provider roots store one folder per working directory, and the file
 * name is the provider's own session id, so a single hit is the same
 * conversation. Several hits (the same id written under two roots) are
 * ambiguous and the caller leaves the row alone instead of guessing.
 *
 * naru (startup-speed S1, 2026-12-02): each sibling folder is listed once per
 * prune pass and looked up by name, instead of one existence check per folder
 * per missing transcript. With 438 transcripts Claude had deleted after 30 days
 * (kept from the naru backup) and 84 folders that was ~37,000 checks — about
 * 2 s on every sidebar list, holding libuv's file threads the whole time.
 */
/** Per provider root: file name → the sibling folders holding a file of that name. */
type RootIndex = Map<string, string[]>;

/** Windows paths are case-insensitive: a name differing only in case is the same file there. */
const indexKey = (name: string) => (process.platform === 'win32' ? name.toLowerCase() : name);

const indexProviderRoot = async (providerRoot: string): Promise<RootIndex> => {
  const index: RootIndex = new Map();
  let folders: string[];
  try {
    const entries = await readdir(providerRoot, { withFileTypes: true });
    folders = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return index;
  }
  await Promise.all(folders.map(async (folder) => {
    let names: string[];
    try {
      names = await readdir(path.join(providerRoot, folder));
    } catch {
      return;
    }
    for (const name of names) {
      const key = indexKey(name);
      const holders = index.get(key);
      if (holders) holders.push(folder);
      else index.set(key, [folder]);
    }
  }));
  return index;
};

const findMovedTranscripts = async (
  jsonlPath: string,
  /** Folder index per provider root, shared across one prune pass. */
  knownRootIndexes: Map<string, Promise<RootIndex>>,
): Promise<string[]> => {
  const fileName = path.basename(jsonlPath);
  const providerRoot = path.dirname(path.dirname(jsonlPath));

  let index = knownRootIndexes.get(providerRoot);
  if (index === undefined) {
    index = indexProviderRoot(providerRoot);
    knownRootIndexes.set(providerRoot, index);
  }

  const folders = (await index).get(indexKey(fileName)) ?? [];
  // Sorted so the answer does not depend on which folder listing finished first.
  return [...folders].sort().map((folder) => path.join(providerRoot, folder, fileName));
};

/**
 * Removes indexed sessions whose transcript file has disappeared from disk.
 *
 * Nothing else deletes these rows: the synchronizers only ever upsert, and the
 * watcher reacts to `add`/`change` but not `unlink`. A transcript removed by
 * hand — or written by a test run that pointed at the real `~/.claude` — left a
 * permanent sidebar entry that opened an empty "Untitled" session.
 *
 * A row is only dropped when its *containing directory* still exists. That
 * keeps an unmounted or not-yet-created home from being read as "every
 * transcript was deleted" and wiping the whole index.
 *
 * naru: two more things have to be true before a row goes.
 *
 *  - The transcript really is gone, not just somewhere else. A session that
 *    `cd`s into a worktree has its transcript moved by the CLI
 *    (`findMovedTranscripts`); the row is repointed at the new path.
 *  - Nothing is running on it. Deleting the row under a live run took the
 *    conversation out of the sidebar while its turn kept going, and every
 *    message the user sent after that came back as `SESSION_NOT_FOUND`
 *    ("Session … was not found. Create it via POST /api/providers/sessions
 *    first.") because the gateway resolves the session from this table.
 *    Observed 2026-10-27 on a session that moved into
 *    `naru-android/.claude/worktrees/m9-polish` mid-turn.
 */
/**
 * The folder whose presence proves the provider's store is readable.
 *
 * naru (2026-11-22, specs/gemini-agy.md E-3): deleting a conversation in agy
 * removes its whole `brain/<id>` tree, so the transcript's own directory is
 * gone too and the guard below kept the row for ever. For those paths the guard
 * is agy's `brain` root instead, which only disappears if the whole store does.
 */
export const guardDirectoryFor = (jsonlPath: string): string => {
  const normalized = jsonlPath.replace(/\\/g, '/');
  const brainRoot = normalized.match(
    /^(.*\/\.gemini\/antigravity-cli\/brain)\/[^/]+\/\.system_generated\/logs\/transcript\.jsonl$/,
  );
  return brainRoot ? brainRoot[1] : path.dirname(jsonlPath);
};

const pruneOrphanedSessions = async (): Promise<{ pruned: number; relocated: number }> => {
  const knownDirectoryExists = new Map<string, boolean>();
  const knownRootIndexes = new Map<string, Promise<RootIndex>>();
  let pruned = 0;
  let relocated = 0;
  let kept = 0;

  for (const { session_id: sessionId, jsonl_path: jsonlPath } of sessionsDb.getSessionsWithTranscriptPath()) {
    if (await pathExists(jsonlPath)) {
      continue;
    }

    const directory = guardDirectoryFor(jsonlPath);
    let directoryExists = knownDirectoryExists.get(directory);
    if (directoryExists === undefined) {
      directoryExists = await pathExists(directory);
      knownDirectoryExists.set(directory, directoryExists);
    }

    if (!directoryExists) {
      continue;
    }

    const moved = await findMovedTranscripts(jsonlPath, knownRootIndexes);
    if (moved.length === 1) {
      sessionsDb.updateSessionTranscriptPath(sessionId, moved[0]);
      relocated += 1;
      console.log('[Sessions] transcript moved; session repointed', {
        sessionId,
        from: jsonlPath,
        to: moved[0],
      });
      continue;
    }

    if (moved.length > 1) {
      console.warn('[Sessions] transcript missing but several candidates match; session kept', {
        sessionId,
        jsonlPath,
        candidates: moved,
      });
      continue;
    }

    // naru (history-loading §9): Claude deleted the transcript after its
    // 30 days unused, but naru's backup still has it. The session stays — in
    // the archive, with its name — and history is read from the copy.
    if (await findClaudeBackupCopy(jsonlPath)) {
      kept += 1;
      continue;
    }

    // The run registry holds a session while its turn streams and while its
    // background agents work, which is exactly when losing the row hurts most.
    if (chatRunRegistry.getRun(sessionId)) {
      console.warn('[Sessions] transcript missing for a session with a run in progress; session kept', {
        sessionId,
        jsonlPath,
      });
      continue;
    }

    if (sessionsDb.deleteSessionById(sessionId)) {
      pruned += 1;
      console.log('[Sessions] pruned session whose transcript is gone', { sessionId, jsonlPath });
    }
  }

  if (kept > 0) {
    console.log('[Sessions] transcripts gone but kept from the naru backup', { sessions: kept });
  }
  return { pruned, relocated };
};

/**
 * The scan that every `synchronizeSessions()` caller shares while it runs.
 *
 * Opening the UI fires `/api/projects` and `/api/projects/archived` at once,
 * and each used to start its own full provider scan from the same
 * `last_scanned_at` cursor: identical work over identical transcripts,
 * contending for the same synchronous SQLite writes and doubling how long the
 * sidebar sits on its loading screen. Callers that arrive while a scan is
 * already running now await that scan instead of starting another.
 */
let inFlightSynchronization: Promise<SessionSynchronizeResult> | null = null;

/**
 * Runs all provider synchronizers and updates scan_state.last_scanned_at.
 */
async function runSessionSynchronization(): Promise<SessionSynchronizeResult> {
  const lastScanAt = scanStateDb.getLastScannedAt();
  const scanBoundary = new Date();
  const processedByProvider: Record<LLMProvider, number> = {
    claude: 0,
    codex: 0,
    cursor: 0,
    opencode: 0,
    gemini: 0,
  };
  const failures: string[] = [];

  const allowedExternalProviders = readExternalSyncProviders();
  const providersToSync = providerRegistry.listProviders().filter((provider) => (
    // Gemini's background synchronizer already updates only naru-owned rows,
    // never pulling in un-imported external agy conversations.
    provider.id === 'gemini'
    || allowedExternalProviders === null
    || allowedExternalProviders.includes(provider.id)
  ));

  const results = await Promise.allSettled(
    providersToSync.map(async (provider) => ({
      provider: provider.id,
      processed: await provider.sessionSynchronizer.synchronize(lastScanAt ?? undefined),
    }))
  );

  for (const result of results) {
    if (result.status === 'fulfilled') {
      processedByProvider[result.value.provider] = result.value.processed;
      continue;
    }

    const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
    failures.push(reason);
  }

  // Pruning is skipped after a partial sync: a provider that just failed may
  // not have re-indexed transcripts it would otherwise have re-created.
  const pruneResult = failures.length === 0
    ? await pruneOrphanedSessions()
    : { pruned: 0, relocated: 0 };

  if (failures.length === 0) {
    scanStateDb.updateLastScannedAt(scanBoundary);
  } else {
    console.warn(
      `[Sessions] Skipping scan_state cursor advance because ${failures.length} provider sync(s) failed.`,
    );
  }

  return {
    processedByProvider,
    prunedOrphans: pruneResult.pruned,
    relocatedTranscripts: pruneResult.relocated,
    failures,
  };
}

/**
 * Orchestrates provider-specific session indexers and indexed-session lifecycle operations.
 */
export const sessionSynchronizerService = {
  /**
   * Scans every provider for new or changed sessions, coalescing concurrent
   * callers onto a single scan.
   */
  async synchronizeSessions(): Promise<SessionSynchronizeResult> {
    if (inFlightSynchronization) {
      return inFlightSynchronization;
    }

    inFlightSynchronization = runSessionSynchronization().finally(() => {
      inFlightSynchronization = null;
    });

    return inFlightSynchronization;
  },

  /**
   * Indexes one provider artifact file without running a full provider rescan.
   */
  async synchronizeProviderFile(
    provider: LLMProvider,
    filePath: string
  ): Promise<{ provider: LLMProvider; indexed: boolean; sessionId: string | null }> {
    const resolvedProvider = providerRegistry.resolveProvider(provider);
    const sessionId = await resolvedProvider.sessionSynchronizer.synchronizeFile(filePath);
    return {
      provider,
      indexed: Boolean(sessionId),
      sessionId,
    };
  },
};
