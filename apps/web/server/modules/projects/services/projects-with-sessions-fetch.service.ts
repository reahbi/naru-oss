import fs from 'node:fs/promises';
import path from 'node:path';

import { projectsDb, sessionsDb } from '@/modules/database/index.js';
import { readSeededInstallProjectId } from '@/modules/projects/services/default-install-project.service.js';
import { readSessionFlows, type SessionFlow } from '@/modules/flow/session-flow.js';
import {
  sessionSynchronizerService,
  sessionWorkspaceService,
  type SessionWorkTreeSummary,
} from '@/modules/providers/index.js';
import { WS_OPEN_STATE, broadcastProjectsRefresh, connectedClients } from '@/modules/websocket/index.js';
import type { RealtimeClientConnection } from '@/shared/types.js';
import { isThemeDraftPath } from '@/modules/theme/theme.packs.js';
import {
  AppError,
  NARU_WORKTREE_LABEL_KEY,
  hasGitMarker,
  normalizeProjectPath,
  readBranchConfigValue,
  readLinkedWorktree,
  worktreeLabelMarker,
  type LinkedWorktreeInfo,
} from '@/shared/utils.js';

type SessionSummary = {
  id: string;
  provider: string;
  summary: string;
  messageCount: number;
  lastActivity: string;
  /**
   * naru: the model the session last ran with (`sessions.model`, written on every send), so a list
   * row can say "Opus" or "Fable" without opening the session. `default` means the provider default
   * at the time; absent when nothing was recorded (old rows, sessions started outside naru).
   */
  model?: string;
  /** naru (M11, everyday-flow §5.2): status and the one line under the title. Absent from old servers. */
  flow?: SessionFlow;
  /** naru: the git worktree the conversation works in, when not its project folder. Absent from old servers. */
  workTree?: SessionWorkTreeSummary | null;
};

/** naru (M11 §5.2): adds the flow field to every session of these pages in one batch. */
function attachSessionFlows(pages: Array<{ sessions: SessionSummary[] }>): void {
  const flows = readSessionFlows(pages.flatMap((page) => page.sessions.map((session) => session.id)));
  if (flows.size === 0) return;
  for (const page of pages) {
    page.sessions = page.sessions.map((session) => {
      const flow = flows.get(session.id);
      return flow ? { ...session, flow } : session;
    });
  }
}

/**
 * naru: adds `workTree` to every session of these pages, so a conversation that
 * branched off into another worktree says so on its sidebar row. Answers are
 * cached per transcript, so a list reload only stats the files.
 */
async function attachSessionWorkTrees(pages: Array<{ sessions: SessionSummary[] }>): Promise<void> {
  const ids = pages.flatMap((page) => page.sessions.map((session) => session.id));
  if (ids.length === 0) return;
  const workTrees = await sessionWorkspaceService.getSessionWorkTrees(ids);
  for (const page of pages) {
    page.sessions = page.sessions.map((session) => {
      const workTree = workTrees.get(session.id);
      return workTree ? { ...session, workTree } : session;
    });
  }
}

type SessionRepositoryRow = {
  provider: string;
  session_id: string;
  custom_name?: string | null;
  model?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
};

export type ProjectListItem = {
  projectId: string;
  path: string;
  displayName: string;
  fullPath: string;
  isStarred: boolean;
  /** naru: when the star was set (ISO), so the sidebar keeps stars in the order they were set. */
  starredAt?: string | null;
  /** naru (M3): sidebar section, order, icon and colour (null when unset). */
  section?: string | null;
  sortOrder?: number | null;
  icon?: string | null;
  color?: string | null;
  /** naru (M4): Claude may close a card it finished with evidence. */
  autoCompleteCards?: boolean;
  /** naru: true for the auto-seeded naru install folder project on a fresh open-source install. */
  isInstallProject?: boolean;
  /** naru: the project folder is the root of a git checkout, so a worktree can be made from it. */
  isGitRoot?: boolean;
  /**
   * naru: set when this project is a linked git worktree of another listed
   * project — the sidebar then shows it inside that project instead of beside
   * it. Null for every other project.
   */
  worktreeOf?: { projectId: string; branch: string | null } | null;
  sessions: SessionSummary[];
  sessionMeta: {
    hasMore: boolean;
    total: number;
    /**
     * naru: how many of the project's sessions are in the archive, so the
     * project row can offer a way to them without loading them.
     */
    archivedTotal?: number;
  };
};

export type ArchivedProjectListItem = ProjectListItem & {
  isArchived: true;
};

type ProgressUpdate = {
  phase: 'loading' | 'complete';
  current: number;
  total: number;
  currentProject?: string;
};

type GetProjectsWithSessionsOptions = {
  /** No provider scan at all (naru-android asks with `skipSync=1`). */
  skipSynchronization?: boolean;
  /**
   * Wait for the provider scan before answering (`sync=1`): the CloudCLI
   * behaviour. Otherwise the list comes from the DB at once and the scan runs
   * behind it (startup-speed S2).
   */
  waitForSynchronization?: boolean;
  sessionsLimit?: number;
  sessionsOffset?: number;
};

type SessionPaginationOptions = {
  limit?: number;
  offset?: number;
};

type ProjectSessionsPageResult = {
  sessions: SessionSummary[];
  total: number;
  hasMore: boolean;
};

export type ProjectSessionsPageApiView = {
  projectId: string;
  sessions: SessionSummary[];
  sessionMeta: {
    hasMore: boolean;
    total: number;
  };
};

const DEFAULT_PROJECT_SESSIONS_PAGE_SIZE = 20;
const MAX_PROJECT_SESSIONS_PAGE_SIZE = 200;

/**
 * Generate better display name from path.
 */
export async function generateDisplayName(projectName: string, actualProjectDir: string | null = null): Promise<string> {
  // Use actual project directory if provided, otherwise decode from project name.
  const projectPath = actualProjectDir || projectName.replace(/-/g, '/');

  // Try to read package.json from the project path.
  try {
    const packageJsonPath = path.join(projectPath, 'package.json');
    const packageData = await fs.readFile(packageJsonPath, 'utf8');
    const packageJson = JSON.parse(packageData) as { name?: string };

    // Return the name from package.json if it exists.
    if (packageJson.name) {
      return packageJson.name;
    }
  } catch {
    // Fall back to path-based naming if package.json doesn't exist or can't be read.
  }

  // If it starts with /, it's an absolute path.
  if (projectPath.startsWith('/')) {
    const parts = projectPath.split('/').filter(Boolean);
    // Return only the last folder name.
    return parts[parts.length - 1] || projectPath;
  }

  return projectPath;
}

function normalizeSessionPagination(options: SessionPaginationOptions = {}): { limit: number; offset: number } {
  const rawLimit = Number.isFinite(options.limit) ? Math.floor(Number(options.limit)) : DEFAULT_PROJECT_SESSIONS_PAGE_SIZE;
  const rawOffset = Number.isFinite(options.offset) ? Math.floor(Number(options.offset)) : 0;

  return {
    limit: Math.min(Math.max(1, rawLimit), MAX_PROJECT_SESSIONS_PAGE_SIZE),
    offset: Math.max(0, rawOffset),
  };
}

function mapSessionRowToSummary(row: SessionRepositoryRow): SessionSummary {
  return {
    id: row.session_id,
    provider: row.provider,
    summary: row.custom_name || '',
    messageCount: 0,
    lastActivity: row.updated_at ?? row.created_at ?? new Date().toISOString(),
    ...(row.model?.trim() ? { model: row.model.trim() } : {}),
  };
}

function readProjectSessionsIncludingArchived(projectPath: string): ProjectSessionsPageResult {
  const rows = sessionsDb.getSessionsByProjectPathIncludingArchived(projectPath) as SessionRepositoryRow[];

  return {
    sessions: rows.map(mapSessionRowToSummary),
    total: rows.length,
    hasMore: false,
  };
}

/**
 * Reads one paginated project session slice from the DB and groups rows by provider.
 */
function readProjectSessionsPageByPath(
  projectPath: string,
  options: SessionPaginationOptions = {},
): ProjectSessionsPageResult {
  const pagination = normalizeSessionPagination(options);
  const rows = sessionsDb.getSessionsByProjectPathPage(
    projectPath,
    pagination.limit,
    pagination.offset,
  ) as SessionRepositoryRow[];
  const total = sessionsDb.countSessionsByProjectPath(projectPath);

  return {
    sessions: rows.map(mapSessionRowToSummary),
    total,
    hasMore: pagination.offset + rows.length < total,
  };
}

const comparablePath = (value: string) => {
  const normalized = normalizeProjectPath(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
};

const resolveRealPath = async (value: string): Promise<string> => {
  try {
    return await fs.realpath(value);
  } catch {
    return value;
  }
};

/** What `attachWorktreeLinks` needs from the database, injectable so its tests use real git but no database. */
type WorktreeLinkStore = {
  /** A project's conversations: when each began, its name, and whether it is a copy of another. */
  listSessions(projectPath: string): Array<{ created_at: string; custom_name: string | null; forked_from_session_id: string | null }>;
  renameProject(projectId: string, displayName: string): void;
};

const defaultWorktreeLinkStore: WorktreeLinkStore = {
  listSessions: (projectPath) => sessionsDb.getSessionsByProjectPathIncludingArchived(projectPath),
  renameProject: (projectId, displayName) => projectsDb.updateCustomProjectNameById(projectId, displayName),
};

const oneLine = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim().replace(/(…|\.\.\.)$/, '');

/**
 * naru: gives a worktree the title of the conversation it was made for.
 *
 * A worktree started from the new-chat switch is named after the opening words
 * of the request, because nothing better exists at that moment. Claude titles
 * the conversation by the end of its first turn, and that title is what the
 * person recognises it by everywhere else, so the worktree takes it — once,
 * and only while it still carries the name naru gave it (the mark beside its
 * branch still matches). A session name that is itself just the opening of
 * the request is not a title yet and is waited out.
 */
async function adoptConversationTitle(
  project: ProjectListItem,
  linked: LinkedWorktreeInfo,
  store: WorktreeLinkStore,
): Promise<void> {
  if (!linked.branch) return;
  const marker = await readBranchConfigValue(linked.mainRoot, linked.branch, NARU_WORKTREE_LABEL_KEY);
  if (!marker || marker !== worktreeLabelMarker(project.displayName)) return;

  const prefix = `${path.basename(linked.mainRoot)} · `;
  if (!project.displayName.startsWith(prefix)) return;
  const opening = oneLine(project.displayName.slice(prefix.length));

  const [first] = [...store.listSessions(project.fullPath)].sort((left, right) => left.created_at.localeCompare(right.created_at));
  // A worktree made for a copy is already named after the conversation it was copied from.
  if (!first || first.forked_from_session_id) return;
  const title = oneLine(first.custom_name);
  if (!title || title.startsWith('Untitled ') || opening.startsWith(title) || title.startsWith(opening)) return;

  const displayName = `${prefix}${title}`;
  store.renameProject(project.projectId, displayName);
  project.displayName = displayName;
}

/**
 * naru: marks which projects are git checkouts and which of them are linked
 * worktrees of another listed project.
 *
 * A worktree stays a project of its own — its conversations run in its folder
 * exactly as any project's do — and this link is all the sidebar needs to draw
 * it inside the repository it was made from. Nothing is spawned: the answer is
 * read from each folder's `.git` entry.
 */
export async function attachWorktreeLinks(
  projects: ProjectListItem[],
  store: WorktreeLinkStore = defaultWorktreeLinkStore,
): Promise<void> {
  const linkedWorktrees = await Promise.all(projects.map(async (project) => {
    project.isGitRoot = await hasGitMarker(project.fullPath);
    project.worktreeOf = null;
    return project.isGitRoot ? readLinkedWorktree(project.fullPath) : null;
  }));

  if (!linkedWorktrees.some(Boolean)) {
    return;
  }

  // Git writes the path a worktree was created from, which can be a symlink's
  // target (`/private/tmp` for `/tmp`) while the project was registered under
  // the other spelling, so both sides are compared by their real path.
  const projectByPath = new Map<string, ProjectListItem>();
  for (const project of projects) {
    projectByPath.set(comparablePath(project.fullPath), project);
    projectByPath.set(comparablePath(await resolveRealPath(project.fullPath)), project);
  }

  for (let index = 0; index < projects.length; index += 1) {
    const linked = linkedWorktrees[index];
    if (!linked) continue;
    const parent = projectByPath.get(comparablePath(linked.mainRoot))
      ?? projectByPath.get(comparablePath(await resolveRealPath(linked.mainRoot)));
    if (parent && parent.projectId !== projects[index].projectId) {
      projects[index].worktreeOf = { projectId: parent.projectId, branch: linked.branch };
      try {
        await adoptConversationTitle(projects[index], linked, store);
      } catch (error) {
        // A name is a nicety; the list must still load.
        console.warn('[Projects] could not name a worktree after its conversation:', error instanceof Error ? error.message : error);
      }
    }
  }
}

// Broadcast progress to all connected WebSocket clients.
// Uses the unified `kind` envelope like every other websocket frame.
function broadcastProgress(progress: ProgressUpdate) {
  const message = JSON.stringify({
    kind: 'loading_progress',
    ...progress,
  });

  connectedClients.forEach((client: RealtimeClientConnection) => {
    if (client.readyState === WS_OPEN_STATE) {
      client.send(message);
    }
  });
}

/**
 * naru (startup-speed S2, 2026-12-02): the sidebar list used to wait for a
 * full provider scan on every request — 1.4–5.3 s on the hub, and on each
 * other computer before the hub could merge. The list now answers from the DB
 * (0.02 s) and the scan runs behind it, at most once per this interval.
 *
 * The scan still matters: the file watcher only follows registered Claude
 * project folders, so a conversation started from a terminal or another tool
 * in a new folder reaches the index only through it, and deleted transcripts
 * are pruned only by it. When the scan finds, prunes or repoints anything it
 * sends `projects_refresh`, and open screens (the hub's too, which relays
 * every computer's socket) fetch the list again quietly.
 */
const BACKGROUND_SYNC_INTERVAL_MS = 30_000;
let lastBackgroundSyncStartedAt = 0;

/** @internal Tests reset the throttle between cases. */
export function resetBackgroundSyncThrottle(): void {
  lastBackgroundSyncStartedAt = 0;
}

function synchronizeInBackground(): void {
  const now = Date.now();
  if (now - lastBackgroundSyncStartedAt < BACKGROUND_SYNC_INTERVAL_MS) return;
  lastBackgroundSyncStartedAt = now;
  void sessionSynchronizerService.synchronizeSessions().then(
    (result) => {
      const found = Object.values(result.processedByProvider).some((count) => count > 0);
      if (found || result.prunedOrphans > 0 || result.relocatedTranscripts > 0) {
        broadcastProjectsRefresh('local-sync');
      }
    },
    (error: unknown) => {
      console.warn('[Sessions] background synchronization failed', error instanceof Error ? error.message : error);
    },
  );
}

async function synchronizeForList(options: Pick<GetProjectsWithSessionsOptions, 'skipSynchronization' | 'waitForSynchronization'>): Promise<void> {
  if (options.skipSynchronization) return;
  if (options.waitForSynchronization) {
    await sessionSynchronizerService.synchronizeSessions();
    return;
  }
  synchronizeInBackground();
}

/**
 * Reads all projects from DB and returns normalized session summaries.
 */
export async function getProjectsWithSessions(
  options: GetProjectsWithSessionsOptions = {}
): Promise<ProjectListItem[]> {
  await synchronizeForList(options);

  const projectRows = projectsDb.getProjectPaths() as Array<{
    project_id: string;
    project_path: string;
    custom_project_name?: string | null;
    isStarred?: number;
    starred_at?: string | null;
    section?: string | null;
    sort_order?: number | null;
    icon?: string | null;
    color?: string | null;
    autoCompleteCards?: number;
  }>;
  const totalProjects = projectRows.length;
  const seededInstallProjectId = readSeededInstallProjectId();
  const projects: ProjectListItem[] = [];
  let processedProjects = 0;

  for (const row of projectRows) {
    processedProjects += 1;
    // naru (theming §3.4): a theme board's own chat is reached from its board, not the sidebar.
    if (isThemeDraftPath(row.project_path)) continue;

    const projectId = row.project_id;
    const projectPath = row.project_path;

    broadcastProgress({
      phase: 'loading',
      current: processedProjects,
      total: totalProjects,
      currentProject: projectPath,
    });

    const displayName =
      row.custom_project_name && row.custom_project_name.trim().length > 0
        ? row.custom_project_name
        : await generateDisplayName(path.basename(projectPath) || projectPath, projectPath);

    const sessionsPage = readProjectSessionsPageByPath(projectPath, {
      limit: options.sessionsLimit,
      offset: options.sessionsOffset,
    });

    projects.push({
      projectId,
      path: projectPath,
      displayName,
      fullPath: projectPath,
      isStarred: Boolean(row.isStarred),
      starredAt: row.isStarred ? row.starred_at ?? null : null,
      section: row.section ?? null,
      sortOrder: row.sort_order ?? null,
      icon: row.icon ?? null,
      color: row.color ?? null,
      autoCompleteCards: Number(row.autoCompleteCards ?? 0) === 1,
      ...(seededInstallProjectId && projectId === seededInstallProjectId ? { isInstallProject: true } : {}),
      sessions: sessionsPage.sessions,
      sessionMeta: {
        hasMore: sessionsPage.hasMore,
        total: sessionsPage.total,
        archivedTotal: sessionsDb.countSessionsByProjectPath(projectPath, true),
      },
    });
  }

  attachSessionFlows(projects);
  await attachSessionWorkTrees(projects);
  await attachWorktreeLinks(projects);

  broadcastProgress({
    phase: 'complete',
    current: totalProjects,
    total: totalProjects,
  });

  return projects;
}

/**
 * Reads archived projects from DB and includes every session row for each
 * project path, because an archived workspace should surface all preserved
 * conversation history in the archive view regardless of each session's flag.
 */
export async function getArchivedProjectsWithSessions(
  options: Pick<GetProjectsWithSessionsOptions, 'skipSynchronization' | 'waitForSynchronization'> = {},
): Promise<ArchivedProjectListItem[]> {
  await synchronizeForList(options);

  const projectRows = projectsDb.getArchivedProjectPaths() as Array<{
    project_id: string;
    project_path: string;
    custom_project_name?: string | null;
    isStarred?: number;
  }>;

  const archivedProjects: ArchivedProjectListItem[] = [];

  for (const row of projectRows) {
    const displayName =
      row.custom_project_name && row.custom_project_name.trim().length > 0
        ? row.custom_project_name
        : await generateDisplayName(path.basename(row.project_path) || row.project_path, row.project_path);

    const sessionsPage = readProjectSessionsIncludingArchived(row.project_path);

    archivedProjects.push({
      projectId: row.project_id,
      path: row.project_path,
      displayName,
      fullPath: row.project_path,
      isStarred: Boolean(row.isStarred),
      isArchived: true,
      sessions: sessionsPage.sessions,
      sessionMeta: {
        hasMore: sessionsPage.hasMore,
        total: sessionsPage.total,
      },
    });
  }

  return archivedProjects;
}

/**
 * Loads one paginated session slice for a specific project id.
 */
export async function getProjectSessionsPage(
  projectId: string,
  options: SessionPaginationOptions = {},
): Promise<ProjectSessionsPageApiView> {
  const projectRow = projectsDb.getProjectById(projectId);
  if (!projectRow) {
    throw new AppError(`Project "${projectId}" was not found.`, {
      code: 'PROJECT_NOT_FOUND',
      statusCode: 404,
    });
  }

  const sessionsPage = readProjectSessionsPageByPath(projectRow.project_path, options);
  attachSessionFlows([sessionsPage]);
  await attachSessionWorkTrees([sessionsPage]);
  return {
    projectId: projectRow.project_id,
    sessions: sessionsPage.sessions,
    sessionMeta: {
      hasMore: sessionsPage.hasMore,
      total: sessionsPage.total,
    },
  };
}
