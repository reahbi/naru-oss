import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import { appConfigDb, getConnection, isTestProjectPath, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { ClaudeSessionSynchronizer } from '@/modules/providers/list/claude/claude-session-synchronizer.provider.js';
import { codexHome } from '@/modules/providers/list/codex/codex-home.js';
import { CodexSessionSynchronizer } from '@/modules/providers/list/codex/codex-session-synchronizer.provider.js';
import { CursorSessionSynchronizer } from '@/modules/providers/list/cursor/cursor-session-synchronizer.provider.js';
import { isSecretaryRoom } from '@/modules/secretary/index.js';
import { isThemeDraftPath } from '@/modules/theme/theme.packs.js';
import { broadcastProjectsRefresh } from '@/modules/websocket/index.js';
import type { LLMProvider } from '@/shared/types.js';
import { stripNaruContext } from '@/shared/naru-context.js';
import {
  AppError,
  extractFirstValidJsonlData,
  findFilesRecursivelyCreatedAfter,
  getOpenCodeDatabasePath,
  normalizeProjectPath,
  normalizeProviderTimestamp,
  normalizeSessionName,
  readFileTimestamps,
  resolveOpenCodeSessionTable,
  validateWorkspacePath,
} from '@/shared/utils.js';

export const IMPORTABLE_PROVIDERS: readonly LLMProvider[] = [
  'claude',
  'codex',
  'gemini',
  'cursor',
  'opencode',
];

const IMPORTABLE_PROVIDER_SET = new Set<string>(IMPORTABLE_PROVIDERS);

export const EXTERNAL_SYNC_PROVIDERS_KEY = 'external_sync_providers';

const RECENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const RECOMMENDED_MIN_SESSIONS = 2;

export type RawDiscoveredSession = {
  provider: LLMProvider;
  sessionId: string;
  projectPath: string;
  updatedAt: string | null;
  createdAt?: string | null;
  filePath?: string | null;
  sessionName?: string;
};

export type ImportCandidateProviderSummary = {
  provider: LLMProvider;
  sessionCount: number;
  projectCount: number;
};

export type ImportCandidateProject = {
  path: string;
  displayName: string;
  isGitRepo: boolean;
  isRegistered: boolean;
  isHomeDir: boolean;
  recommended: boolean;
  totalSessions: number;
  lastActivityAt: string | null;
  byProvider: Partial<Record<LLMProvider, number>>;
};

export type ImportableHistoryDiscovery = {
  providers: ImportCandidateProviderSummary[];
  projects: ImportCandidateProject[];
  selectedExternalSyncProviders: LLMProvider[] | null;
};

export type ImportHistoryResult = {
  importedProjects: Array<{
    projectId: string;
    path: string;
    displayName: string;
  }>;
  importedSessionsByProvider: Partial<Record<LLMProvider, number>>;
  selectedExternalSyncProviders: LLMProvider[] | null;
};

export type HistoryImportEnvironment = {
  homedir?: () => string;
  codexHome?: () => string;
  opencodeDbPath?: () => string;
  now?: () => number;
};

const comparablePath = (value: string): string => {
  const normalized = normalizeProjectPath(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
};

export function normalizeProviderList(input: unknown): LLMProvider[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const seen = new Set<LLMProvider>();
  for (const item of input) {
    if (typeof item === 'string' && IMPORTABLE_PROVIDER_SET.has(item)) {
      seen.add(item as LLMProvider);
    }
  }
  return IMPORTABLE_PROVIDERS.filter((provider) => seen.has(provider));
}

/**
 * Returns the providers whose external CLI conversations may be synced in the
 * background, or `null` when unrestricted (existing installs before selective
 * import). An empty array means the user explicitly opted out of external sync.
 */
export function readExternalSyncProviders(
  config: Pick<typeof appConfigDb, 'get'> = appConfigDb,
): LLMProvider[] | null {
  try {
    const raw = config.get(EXTERNAL_SYNC_PROVIDERS_KEY);
    if (raw === null || raw === undefined || !raw.trim()) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return null;
    }
    return normalizeProviderList(parsed);
  } catch {
    return null;
  }
}

export function writeExternalSyncProviders(
  providers: LLMProvider[],
  options: { mode?: 'replace' | 'merge' } = {},
  config: Pick<typeof appConfigDb, 'get' | 'set'> = appConfigDb,
): LLMProvider[] | null {
  const mode = options.mode ?? 'merge';
  const normalized = normalizeProviderList(providers);
  const current = readExternalSyncProviders(config);

  if (mode === 'merge') {
    // Do not narrow an already-unrestricted install when adding a folder later.
    if (current === null) {
      return null;
    }
    const merged = normalizeProviderList([...current, ...normalized]);
    config.set(EXTERNAL_SYNC_PROVIDERS_KEY, JSON.stringify(merged));
    return merged;
  }

  config.set(EXTERNAL_SYNC_PROVIDERS_KEY, JSON.stringify(normalized));
  return normalized;
}

function isClaudeSubagentPath(filePath: string): boolean {
  const parts = path.normalize(filePath).split(path.sep);
  return parts.includes('subagents') || parts.includes('tool-results');
}

function isCodexSubagentMeta(payload: Record<string, unknown>): boolean {
  if (payload.thread_source === 'subagent') {
    return true;
  }
  const source = payload.source;
  return typeof source === 'object' && source !== null && 'subagent' in source;
}

function parseAgyWorkspacePath(workspaceUrisJson: string): string {
  try {
    const uris = JSON.parse(workspaceUrisJson);
    if (!Array.isArray(uris)) {
      return '';
    }
    for (const entry of uris) {
      if (typeof entry !== 'string' || !entry.trim()) {
        continue;
      }
      if (entry.startsWith('file://')) {
        try {
          return fileURLToPath(entry);
        } catch {
          continue;
        }
      }
      return entry.trim();
    }
  } catch {
    // Ignore malformed JSON.
  }
  return '';
}

async function scanClaudeHistory(homeDir: string): Promise<RawDiscoveredSession[]> {
  const projectsDir = path.join(homeDir, '.claude', 'projects');
  const files = await findFilesRecursivelyCreatedAfter(projectsDir, '.jsonl', null);
  const out: RawDiscoveredSession[] = [];

  for (const filePath of files) {
    if (isClaudeSubagentPath(filePath)) {
      continue;
    }
    const parsed = await extractFirstValidJsonlData(filePath, (raw) => {
      const data = raw as Record<string, unknown>;
      const sessionId = typeof data.sessionId === 'string' ? data.sessionId : undefined;
      const cwd = typeof data.cwd === 'string' ? data.cwd : undefined;
      if (!sessionId || !cwd) {
        return null;
      }
      return { sessionId, cwd };
    });
    if (!parsed) {
      continue;
    }
    const timestamps = await readFileTimestamps(filePath);
    out.push({
      provider: 'claude',
      sessionId: parsed.sessionId,
      projectPath: parsed.cwd,
      filePath,
      createdAt: timestamps.createdAt ?? null,
      updatedAt: timestamps.updatedAt ?? null,
    });
  }

  return out;
}

async function scanCodexHistory(codexDir: string): Promise<RawDiscoveredSession[]> {
  const sessionsDir = path.join(codexDir, 'sessions');
  const files = await findFilesRecursivelyCreatedAfter(sessionsDir, '.jsonl', null);
  const out: RawDiscoveredSession[] = [];

  for (const filePath of files) {
    const parsed = await extractFirstValidJsonlData(filePath, (raw) => {
      const data = raw as Record<string, unknown>;
      const payload = data.payload as Record<string, unknown> | undefined;
      const sessionId = typeof payload?.id === 'string' ? payload.id : undefined;
      const cwd = typeof payload?.cwd === 'string' ? payload.cwd : undefined;
      if (!sessionId || !cwd) {
        return null;
      }
      return {
        sessionId,
        cwd,
        isSubagent: payload ? isCodexSubagentMeta(payload) : false,
      };
    });
    if (!parsed || parsed.isSubagent) {
      continue;
    }
    if (sessionsDb.isProviderSessionSuperseded(parsed.sessionId, 'codex')) {
      continue;
    }
    const timestamps = await readFileTimestamps(filePath);
    out.push({
      provider: 'codex',
      sessionId: parsed.sessionId,
      projectPath: parsed.cwd,
      filePath,
      createdAt: timestamps.createdAt ?? null,
      updatedAt: timestamps.updatedAt ?? null,
    });
  }

  return out;
}

type AgySummaryRow = {
  conversation_id: string;
  title: string;
  preview: string;
  step_count: number;
  last_modified_time: string;
  workspace_uris: string;
};

async function scanGeminiHistory(homeDir: string): Promise<RawDiscoveredSession[]> {
  const agyDir = path.join(homeDir, '.gemini', 'antigravity-cli');
  const dbPath = path.join(agyDir, 'conversation_summaries.db');
  if (!fsSync.existsSync(dbPath)) {
    return [];
  }

  let rows: AgySummaryRow[] = [];
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    rows = db.prepare(`
      SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris
      FROM conversation_summaries
      WHERE step_count > 0
        AND (parent_conversation_id = '' OR parent_conversation_id IS NULL)
        AND (killed = 0 OR killed IS NULL)
    `).all() as AgySummaryRow[];
  } catch {
    return [];
  } finally {
    db?.close();
  }

  const out: RawDiscoveredSession[] = [];
  for (const row of rows) {
    if (!row.conversation_id) {
      continue;
    }
    if (sessionsDb.isProviderSessionSuperseded(row.conversation_id, 'gemini')) {
      continue;
    }
    const projectPath = parseAgyWorkspacePath(row.workspace_uris);
    if (!projectPath || isSecretaryRoom(projectPath)) {
      continue;
    }
    const transcriptPath = path.join(
      agyDir,
      'brain',
      row.conversation_id,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    if (!fsSync.existsSync(transcriptPath)) {
      continue;
    }
    const timestamps = await readFileTimestamps(transcriptPath);
    const updatedAt = row.last_modified_time && Number.isFinite(Date.parse(row.last_modified_time))
      ? new Date(row.last_modified_time).toISOString()
      : (timestamps.updatedAt ?? null);
    const rawName = stripNaruContext(row.title || row.preview || '').trim();
    out.push({
      provider: 'gemini',
      sessionId: row.conversation_id,
      projectPath,
      filePath: transcriptPath,
      createdAt: timestamps.createdAt,
      updatedAt,
      sessionName: rawName ? normalizeSessionName(rawName, 'Untitled Gemini Session') : undefined,
    });
  }

  return out;
}

async function scanCursorHistory(homeDir: string): Promise<RawDiscoveredSession[]> {
  const projectsDir = path.join(homeDir, '.cursor', 'projects');
  const files = await findFilesRecursivelyCreatedAfter(projectsDir, '.jsonl', null);
  const out: RawDiscoveredSession[] = [];

  for (const filePath of files) {
    const parsed = await extractFirstValidJsonlData(filePath, (raw) => {
      const data = raw as Record<string, unknown>;
      const sessionId = typeof data.sessionId === 'string'
        ? data.sessionId
        : path.basename(filePath, '.jsonl');
      const cwd = typeof data.cwd === 'string'
        ? data.cwd
        : typeof data.workspacePath === 'string'
          ? data.workspacePath
          : undefined;
      if (!sessionId || !cwd) {
        return null;
      }
      return { sessionId, cwd };
    });
    if (!parsed) {
      continue;
    }
    const timestamps = await readFileTimestamps(filePath);
    out.push({
      provider: 'cursor',
      sessionId: parsed.sessionId,
      projectPath: parsed.cwd,
      filePath,
      createdAt: timestamps.createdAt ?? null,
      updatedAt: timestamps.updatedAt ?? null,
    });
  }

  return out;
}

type OpenCodeRow = {
  id: string;
  directory: string | null;
  title: string | null;
  time_created: number | null;
  time_updated: number | null;
  worktree: string | null;
};

async function scanOpenCodeHistory(dbPath: string): Promise<RawDiscoveredSession[]> {
  if (!fsSync.existsSync(dbPath)) {
    return [];
  }

  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const sessionTable = resolveOpenCodeSessionTable(db);
    const rows = db.prepare(`
      SELECT
        s.id AS id,
        s.directory AS directory,
        s.title AS title,
        s.time_created AS time_created,
        s.time_updated AS time_updated,
        p.worktree AS worktree
      FROM ${sessionTable} s
      LEFT JOIN project p ON p.id = s.project_id
      WHERE s.time_archived IS NULL
        AND s.parent_id IS NULL
    `).all() as OpenCodeRow[];

    const out: RawDiscoveredSession[] = [];
    for (const row of rows) {
      const projectPath = (row.directory || row.worktree || '').trim();
      if (!row.id || !projectPath) {
        continue;
      }
      const createdAt = normalizeProviderTimestamp(row.time_created) ?? new Date().toISOString();
      const updatedAt = normalizeProviderTimestamp(row.time_updated) ?? createdAt;
      out.push({
        provider: 'opencode',
        sessionId: row.id,
        projectPath,
        createdAt,
        updatedAt,
        sessionName: row.title ? normalizeSessionName(row.title, 'Untitled OpenCode Session') : undefined,
      });
    }
    return out;
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

async function inspectGitMarker(dirPath: string): Promise<{ isGitRepo: boolean; isWorktree: boolean }> {
  const dotGit = path.join(dirPath, '.git');
  try {
    const stat = await fs.lstat(dotGit);
    if (stat.isDirectory()) {
      return { isGitRepo: true, isWorktree: false };
    }
    if (stat.isFile()) {
      const content = await fs.readFile(dotGit, 'utf8').catch(() => '');
      const isWorktree = /gitdir:\s*.*[/\\]worktrees[/\\]/i.test(content);
      return { isGitRepo: true, isWorktree };
    }
  } catch {
    // Not a git repository.
  }
  return { isGitRepo: false, isWorktree: false };
}

async function scanSelectedProviders(
  providers: readonly LLMProvider[],
  env: HistoryImportEnvironment = {},
): Promise<RawDiscoveredSession[]> {
  const homeDir = (env.homedir ?? os.homedir)();
  const codexDir = (env.codexHome ?? codexHome)();
  const opencodeDbPath = (env.opencodeDbPath ?? getOpenCodeDatabasePath)();

  const tasks: Array<Promise<RawDiscoveredSession[]>> = [];
  for (const provider of providers) {
    if (provider === 'claude') tasks.push(scanClaudeHistory(homeDir));
    else if (provider === 'codex') tasks.push(scanCodexHistory(codexDir));
    else if (provider === 'gemini') tasks.push(scanGeminiHistory(homeDir));
    else if (provider === 'cursor') tasks.push(scanCursorHistory(homeDir));
    else if (provider === 'opencode') tasks.push(scanOpenCodeHistory(opencodeDbPath));
  }

  const settled = await Promise.allSettled(tasks);
  const all: RawDiscoveredSession[] = [];
  for (const result of settled) {
    if (result.status === 'fulfilled') {
      all.push(...result.value);
    }
  }
  return all;
}

/**
 * Pure read-only discovery of existing local AI CLI conversations grouped by
 * real, valid project folder and by provider. Does not mutate the database.
 */
export async function discoverImportableHistory(
  options: { includeRegistered?: boolean; env?: HistoryImportEnvironment } = {},
): Promise<ImportableHistoryDiscovery> {
  const includeRegistered = options.includeRegistered === true;
  const env = options.env ?? {};
  const homeDir = (env.homedir ?? os.homedir)();
  const homeKey = comparablePath(homeDir);
  const now = (env.now ?? Date.now)();
  const cutoff = now - RECENT_WINDOW_MS;

  const rawSessions = await scanSelectedProviders(IMPORTABLE_PROVIDERS, env);

  // Deduplicate sessions by provider + sessionId and group raw paths first.
  const groupedByRawKey = new Map<string, { rawPath: string; sessions: Map<string, RawDiscoveredSession> }>();
  for (const session of rawSessions) {
    const normalized = normalizeProjectPath(session.projectPath);
    if (!normalized) {
      continue;
    }
    const key = comparablePath(normalized);
    let bucket = groupedByRawKey.get(key);
    if (!bucket) {
      bucket = { rawPath: normalized, sessions: new Map() };
      groupedByRawKey.set(key, bucket);
    }
    bucket.sessions.set(`${session.provider}:${session.sessionId}`, session);
  }

  // Validate each candidate folder once and re-key by resolved canonical path.
  const registeredRows = projectsDb.getProjectPaths();
  const registeredPathSet = new Set(registeredRows.map((row) => comparablePath(row.project_path)));
  const customNameByPath = new Map(
    registeredRows.map((row) => [comparablePath(row.project_path), row.custom_project_name ?? null]),
  );

  type ValidFolderAccum = {
    path: string;
    isGitRepo: boolean;
    isRegistered: boolean;
    isHomeDir: boolean;
    sessions: Map<string, RawDiscoveredSession>;
  };

  const validByKey = new Map<string, ValidFolderAccum>();
  await Promise.all([...groupedByRawKey.values()].map(async (bucket) => {
    const validation = await validateWorkspacePath(bucket.rawPath);
    if (!validation.valid || !validation.resolvedPath) {
      return;
    }
    const resolvedPath = normalizeProjectPath(validation.resolvedPath);
    if (isThemeDraftPath(resolvedPath) || isSecretaryRoom(resolvedPath) || isTestProjectPath(resolvedPath)) {
      return;
    }
    try {
      const stat = await fs.stat(resolvedPath);
      if (!stat.isDirectory()) {
        return;
      }
    } catch {
      return;
    }

    const { isGitRepo, isWorktree } = await inspectGitMarker(resolvedPath);
    if (isWorktree) {
      return;
    }

    const resolvedKey = comparablePath(resolvedPath);
    const isRegistered = registeredPathSet.has(resolvedKey);
    if (!includeRegistered && isRegistered) {
      return;
    }

    let target = validByKey.get(resolvedKey);
    if (!target) {
      target = {
        path: resolvedPath,
        isGitRepo,
        isRegistered,
        isHomeDir: resolvedKey === homeKey,
        sessions: new Map(),
      };
      validByKey.set(resolvedKey, target);
    }
    for (const [sessionKey, session] of bucket.sessions) {
      target.sessions.set(sessionKey, session);
    }
  }));

  const providerTotals = new Map<LLMProvider, { sessions: number; projects: number }>();
  const projects: ImportCandidateProject[] = [];

  for (const accum of validByKey.values()) {
    const byProvider: Partial<Record<LLMProvider, number>> = {};
    let lastActivityAt: string | null = null;

    for (const session of accum.sessions.values()) {
      byProvider[session.provider] = (byProvider[session.provider] ?? 0) + 1;
      if (session.updatedAt && (!lastActivityAt || session.updatedAt > lastActivityAt)) {
        lastActivityAt = session.updatedAt;
      }
    }

    const totalSessions = accum.sessions.size;
    if (totalSessions === 0) {
      continue;
    }

    for (const [provider, count] of Object.entries(byProvider) as Array<[LLMProvider, number]>) {
      const prev = providerTotals.get(provider) ?? { sessions: 0, projects: 0 };
      prev.sessions += count;
      prev.projects += 1;
      providerTotals.set(provider, prev);
    }

    const lastMs = lastActivityAt ? Date.parse(lastActivityAt) : NaN;
    const recommended = accum.isGitRepo
      && !accum.isHomeDir
      && totalSessions >= RECOMMENDED_MIN_SESSIONS
      && Number.isFinite(lastMs)
      && lastMs >= cutoff
      && lastMs <= now;

    const customName = customNameByPath.get(comparablePath(accum.path));
    projects.push({
      path: accum.path,
      displayName: customName?.trim() || path.basename(accum.path) || accum.path,
      isGitRepo: accum.isGitRepo,
      isRegistered: accum.isRegistered,
      isHomeDir: accum.isHomeDir,
      recommended,
      totalSessions,
      lastActivityAt,
      byProvider,
    });
  }

  projects.sort((a, b) => {
    if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
    if (a.isHomeDir !== b.isHomeDir) return a.isHomeDir ? 1 : -1;
    const aMs = a.lastActivityAt ? Date.parse(a.lastActivityAt) : 0;
    const bMs = b.lastActivityAt ? Date.parse(b.lastActivityAt) : 0;
    if (aMs !== bMs) return bMs - aMs;
    return b.totalSessions - a.totalSessions;
  });

  const providers: ImportCandidateProviderSummary[] = IMPORTABLE_PROVIDERS
    .filter((provider) => (providerTotals.get(provider)?.sessions ?? 0) > 0)
    .map((provider) => ({
      provider,
      sessionCount: providerTotals.get(provider)?.sessions ?? 0,
      projectCount: providerTotals.get(provider)?.projects ?? 0,
    }));

  return {
    providers,
    projects,
    selectedExternalSyncProviders: readExternalSyncProviders(),
  };
}

/**
 * Registers the chosen project folders and imports existing conversations
 * strictly from the selected providers for those folders.
 */
export async function importHistoryProjects(
  input: {
    providers: unknown;
    projectPaths: unknown;
    mode?: 'replace' | 'merge';
    env?: HistoryImportEnvironment;
  },
): Promise<ImportHistoryResult> {
  const providers = normalizeProviderList(input.providers);
  const rawPaths = Array.isArray(input.projectPaths)
    ? input.projectPaths.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];

  const mode = input.mode === 'replace' ? 'replace' : 'merge';
  const env = input.env ?? {};

  const importedProjects: ImportHistoryResult['importedProjects'] = [];
  const newlyRegisteredPaths: string[] = [];
  const targetPathKeys = new Set<string>();
  const resolvedPathByKey = new Map<string, string>();

  for (const rawPath of rawPaths) {
    const validation = await validateWorkspacePath(rawPath);
    if (!validation.valid || !validation.resolvedPath) {
      throw new AppError('Invalid project path', {
        code: 'INVALID_PROJECT_PATH',
        statusCode: 400,
        details: validation.error ?? rawPath,
      });
    }
    const resolvedPath = normalizeProjectPath(validation.resolvedPath);
    try {
      const stat = await fs.stat(resolvedPath);
      if (!stat.isDirectory()) {
        continue;
      }
    } catch {
      continue;
    }

    const key = comparablePath(resolvedPath);
    if (targetPathKeys.has(key)) {
      continue;
    }
    targetPathKeys.add(key);
    resolvedPathByKey.set(key, resolvedPath);

    const existing = projectsDb.getProjectPath(resolvedPath);
    const alreadyActive = Boolean(existing && Number(existing.isRegistered) === 1 && Number(existing.isArchived) === 0);
    const registered = alreadyActive
      ? { project: existing }
      : projectsDb.registerProject(resolvedPath);

    if (registered.project) {
      if (!alreadyActive) {
        newlyRegisteredPaths.push(registered.project.project_path);
      }
      importedProjects.push({
        projectId: registered.project.project_id,
        path: registered.project.project_path,
        displayName: registered.project.custom_project_name || path.basename(registered.project.project_path) || registered.project.project_path,
      });
      void import('@/modules/providers/index.js')
        .then((mod) => mod.watchRegisteredProject(registered.project!.project_path))
        .catch(() => undefined);
    }
  }

  // Drop external-discovered rows (`session_id = provider_session_id`) that
  // startup synchronization may have pre-indexed for providers the user chose
  // NOT to import. App-created sessions (`session_id <> provider_session_id`)
  // are never touched.
  const excludedProviders = IMPORTABLE_PROVIDERS.filter((provider) => !providers.includes(provider));
  if (excludedProviders.length > 0) {
    const db = getConnection();
    const providerPlaceholders = excludedProviders.map(() => '?').join(', ');
    if (mode === 'replace') {
      db.prepare(`
        DELETE FROM sessions
        WHERE provider IN (${providerPlaceholders})
          AND session_id = provider_session_id
      `).run(...excludedProviders);
    } else if (newlyRegisteredPaths.length > 0) {
      const pathPlaceholders = newlyRegisteredPaths.map(() => '?').join(', ');
      db.prepare(`
        DELETE FROM sessions
        WHERE provider IN (${providerPlaceholders})
          AND project_path IN (${pathPlaceholders})
          AND session_id = provider_session_id
      `).run(...excludedProviders, ...newlyRegisteredPaths);
    }
  }

  const importedSessionsByProvider: Partial<Record<LLMProvider, number>> = {};

  if (providers.length > 0 && targetPathKeys.size > 0) {
    const rawSessions = await scanSelectedProviders(providers, env);
    const claudeSync = providers.includes('claude') ? new ClaudeSessionSynchronizer() : null;
    const codexSync = providers.includes('codex') ? new CodexSessionSynchronizer() : null;
    const cursorSync = providers.includes('cursor') ? new CursorSessionSynchronizer() : null;

    for (const session of rawSessions) {
      const validation = await validateWorkspacePath(session.projectPath);
      const resolvedSessionPath = validation.valid && validation.resolvedPath
        ? normalizeProjectPath(validation.resolvedPath)
        : normalizeProjectPath(session.projectPath);
      const key = comparablePath(resolvedSessionPath);
      if (!targetPathKeys.has(key)) {
        continue;
      }
      const canonicalProjectPath = resolvedPathByKey.get(key) ?? resolvedSessionPath;

      let importedId: string | null = null;
      if (session.provider === 'claude' && claudeSync && session.filePath) {
        importedId = await claudeSync.synchronizeFile(session.filePath);
      } else if (session.provider === 'codex' && codexSync && session.filePath) {
        importedId = await codexSync.synchronizeFile(session.filePath);
      } else if (session.provider === 'cursor' && cursorSync && session.filePath) {
        importedId = await cursorSync.synchronizeFile(session.filePath);
      } else if (session.provider === 'gemini') {
        importedId = sessionsDb.createSession(
          session.sessionId,
          'gemini',
          canonicalProjectPath,
          session.sessionName,
          session.createdAt ?? undefined,
          session.updatedAt ?? undefined,
          session.filePath ?? null,
          session.sessionName ? 'auto' : undefined,
        );
      } else if (session.provider === 'opencode') {
        importedId = sessionsDb.createSession(
          session.sessionId,
          'opencode',
          canonicalProjectPath,
          session.sessionName,
          session.createdAt ?? undefined,
          session.updatedAt ?? undefined,
          null,
        );
      }

      if (importedId) {
        importedSessionsByProvider[session.provider] = (importedSessionsByProvider[session.provider] ?? 0) + 1;
      }
    }
  }

  const selectedExternalSyncProviders = writeExternalSyncProviders(providers, { mode });
  broadcastProjectsRefresh('history-import');

  return {
    importedProjects,
    importedSessionsByProvider,
    selectedExternalSyncProviders,
  };
}
