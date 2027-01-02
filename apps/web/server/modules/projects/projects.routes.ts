import fs from 'node:fs/promises';
import path from 'node:path';

import express from 'express';

import { projectsDb, sessionsDb } from '@/modules/database/index.js';

import { createProject, updateProjectDisplayName } from '@/modules/projects/services/project-management.service.js';
import { discoverImportableHistory, importHistoryProjects } from '@/modules/projects/services/history-import.service.js';
import { createProjectCloneRouter } from '@/modules/projects/project-clone.routes.js';
import { createPendingCloneRequests } from '@/modules/projects/services/project-clone-request.service.js';
import { startCloneProject } from '@/modules/projects/services/project-clone.service.js';
import { AppError, asyncHandler, createApiSuccessResponse, validateWorkspacePath } from '@/shared/utils.js';
import { getArchivedProjectsWithSessions, getProjectSessionsPage, getProjectsWithSessions } from '@/modules/projects/services/projects-with-sessions-fetch.service.js';
import { deleteOrArchiveProject, restoreArchivedProject } from '@/modules/projects/services/project-delete.service.js';
import { applyLegacyStarredProjectIds, toggleProjectStar } from '@/modules/projects/services/project-star.service.js';

/**
 * How long a posted clone request waits for its progress stream to be opened.
 * The client opens the stream as soon as the POST resolves, so this only has
 * to outlast a slow round trip.
 */
const PENDING_CLONE_REQUEST_TTL_MS = 60_000;

const router = express.Router();

function readQueryStringValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0];
  }

  return '';
}

function readOptionalNumericQueryValue(value: unknown): number | null {
  const rawValue = readQueryStringValue(value).trim();
  if (!rawValue) {
    return null;
  }

  const parsedValue = Number.parseInt(rawValue, 10);
  return Number.isNaN(parsedValue) ? null : parsedValue;
}

function parseNonNegativeIntQuery(value: unknown, name: string, fallback: number): number {
  const rawValue = readQueryStringValue(value).trim();
  if (!rawValue) {
    return fallback;
  }

  const parsedValue = Number.parseInt(rawValue, 10);
  if (Number.isNaN(parsedValue) || parsedValue < 0) {
    throw new AppError(`${name} must be a non-negative integer`, {
      code: 'INVALID_QUERY_PARAMETER',
      statusCode: 400,
    });
  }

  return parsedValue;
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const skipSynchronization =
      readQueryStringValue(req.query.skipSynchronization).trim() === '1' ||
      readQueryStringValue(req.query.skipSync).trim() === '1';
    const waitForSynchronization = readQueryStringValue(req.query.sync).trim() === '1';
    const sessionsLimit = readOptionalNumericQueryValue(req.query.sessionsLimit) ?? undefined;
    const sessionsOffset = readOptionalNumericQueryValue(req.query.sessionsOffset) ?? undefined;
    const projects = await getProjectsWithSessions({
      skipSynchronization,
      waitForSynchronization,
      sessionsLimit,
      sessionsOffset,
    });
    res.json(projects);
  }),
);

router.get(
  '/archived',
  asyncHandler(async (req, res) => {
    const projects = await getArchivedProjectsWithSessions({
      waitForSynchronization: readQueryStringValue(req.query.sync).trim() === '1',
    });
    res.json(createApiSuccessResponse({ projects }));
  }),
);

router.get(
  '/:projectId/sessions',
  asyncHandler(async (req, res) => {
    const projectId = typeof req.params.projectId === 'string' ? req.params.projectId : '';
    const limit = parseNonNegativeIntQuery(req.query.limit, 'limit', 20);
    const offset = parseNonNegativeIntQuery(req.query.offset, 'offset', 0);
    const sessionsPage = await getProjectSessionsPage(projectId, { limit, offset });
    res.json(sessionsPage);
  }),
);

router.post(
  '/create-project',
  asyncHandler(async (req, res) => {
    const requestBody = req.body as Record<string, unknown>;
    const projectPath = typeof requestBody.path === 'string' ? requestBody.path : '';
    const customName = typeof requestBody.customName === 'string' ? requestBody.customName : null;

    if (requestBody.workspaceType !== undefined) {
      throw new AppError('workspaceType is no longer supported. Use the single create-project flow.', {
        code: 'LEGACY_WORKSPACE_TYPE_UNSUPPORTED',
        statusCode: 400,
      });
    }

    if (requestBody.githubUrl || requestBody.githubTokenId || requestBody.newGithubToken) {
      throw new AppError('Repository cloning is not supported on create-project', {
        code: 'CLONE_NOT_SUPPORTED_ON_CREATE_PROJECT',
        statusCode: 400,
        details: 'Use /api/projects/clone for cloning workflows',
      });
    }

    const projectCreationResult = await createProject({
      projectPath,
      customName,
    });

    // naru (M3): the Claude watcher only follows registered projects; add this one now.
    void import('@/modules/providers/index.js').then((providers) => {
      providers.watchRegisteredProject(projectCreationResult.project.path);
    }).catch(() => undefined);
    void import('@/modules/github/index.js').then((github) => {
      void github.githubReposService.rememberDefaultWorkspaceDir(path.dirname(projectCreationResult.project.path));
    }).catch(() => undefined);

    res.json({
      success: true,
      project: projectCreationResult.project,
      message:
        projectCreationResult.outcome === 'reactivated_archived'
          ? 'Archived project path reused successfully'
          : 'Project created successfully',
    });
  }),
);

/**
 * One-time (or idempotent) migration: apply legacy `localStorage` starred projectIds to the DB, then clear client storage.
 */
router.post(
  '/migrate-legacy-stars',
  asyncHandler(async (req, res) => {
    const projectIds = Array.isArray((req.body as { projectIds?: unknown })?.projectIds)
      ? ((req.body as { projectIds: unknown[] }).projectIds as unknown[]).map((x) => String(x))
      : [];
    const { updated } = applyLegacyStarredProjectIds(projectIds);
    res.json({ success: true, updated });
  }),
);

router.use(
  createProjectCloneRouter({
    startCloneProject,
    pendingCloneRequests: createPendingCloneRequests(PENDING_CLONE_REQUEST_TTL_MS),
  }),
);

// naru (M3): folders seen because a session ran there but not added by the user.
// Only folders that can actually be added: some sessions, and inside the
// allowed workspace root (the same check create-project runs).
const DISCOVERED_RECENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const DISCOVERED_RECOMMENDED_MIN_SESSIONS = 3;

async function inspectDiscoveredGit(dirPath: string): Promise<{ isGitRepo: boolean; isWorktree: boolean }> {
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
    // not a git repo
  }
  return { isGitRepo: false, isWorktree: false };
}

router.get('/discovered', asyncHandler(async (_req, res) => {
  const rows = projectsDb.getDiscoveredProjects();
  const now = Date.now();
  const cutoff = now - DISCOVERED_RECENT_WINDOW_MS;
  const candidates = rows.map((row) => {
    const sessions = sessionsDb.getSessionsByProjectPath(row.project_path);
    let lastActivityAt: string | null = null;
    for (const session of sessions) {
      const ts = session.updated_at || session.created_at || null;
      if (ts && (!lastActivityAt || ts > lastActivityAt)) {
        lastActivityAt = ts;
      }
    }
    return {
      projectId: row.project_id,
      path: row.project_path,
      displayName: row.custom_project_name || path.basename(row.project_path) || row.project_path,
      sessionCount: sessions.length,
      lastActivityAt,
    };
  }).filter((project) => project.sessionCount > 0);
  const checked = await Promise.all(candidates.map(async (project) => {
    if (!(await validateWorkspacePath(project.path)).valid) return null;
    const { isGitRepo, isWorktree } = await inspectDiscoveredGit(project.path);
    if (isWorktree) return null;
    const lastMs = project.lastActivityAt ? Date.parse(project.lastActivityAt) : NaN;
    const recommended = isGitRepo
      && project.sessionCount >= DISCOVERED_RECOMMENDED_MIN_SESSIONS
      && Number.isFinite(lastMs)
      && lastMs >= cutoff
      && lastMs <= now;
    return { ...project, isGitRepo, recommended };
  }));
  res.json({ projects: checked.filter(Boolean) });
}));

// naru (onboarding-history-import): read-only discovery of existing local AI CLI
// conversations grouped by real project folder and by provider (Claude · Codex · Gemini · Cursor · OpenCode).
router.get('/import-candidates', asyncHandler(async (req, res) => {
  const includeRegistered = readQueryStringValue(req.query.includeRegistered).trim() === '1';
  const result = await discoverImportableHistory({ includeRegistered });
  res.json(result);
}));

router.post('/import-history', asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as {
    providers?: unknown;
    projectPaths?: unknown;
    mode?: unknown;
  };
  const result = await importHistoryProjects({
    providers: body.providers,
    projectPaths: body.projectPaths,
    mode: body.mode === 'replace' ? 'replace' : 'merge',
  });
  res.json({ success: true, ...result });
}));

// naru (M3): sidebar section, order, icon and colour; (M4) whether Claude may auto-complete cards.
router.patch('/:projectId/display', (req, res) => {
  const projectId = typeof req.params.projectId === 'string' ? req.params.projectId : '';
  const body = (req.body ?? {}) as Record<string, unknown>;
  const text = (value: unknown, max: number) => (value === null ? null : typeof value === 'string' ? (value.trim().slice(0, max) || null) : undefined);
  const sortOrder = body.sortOrder === null ? null : typeof body.sortOrder === 'number' && Number.isFinite(body.sortOrder) ? Math.trunc(body.sortOrder) : undefined;
  const row = projectsDb.updateProjectDisplayById(projectId, {
    section: text(body.section, 60),
    sortOrder,
    icon: text(body.icon, 40),
    color: text(body.color, 20),
    autoCompleteCards: typeof body.autoCompleteCards === 'boolean' ? body.autoCompleteCards : undefined,
  });
  if (!row) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json({ success: true, project: { projectId: row.project_id, section: row.section ?? null, sortOrder: row.sort_order ?? null, icon: row.icon ?? null, color: row.color ?? null, autoCompleteCards: Number(row.autoCompleteCards ?? 0) === 1 } });
});

router.put('/:projectId/rename', (req, res) => {
  try {
    const projectId = typeof req.params.projectId === 'string' ? req.params.projectId : '';
    const { displayName } = req.body as { displayName?: unknown };
    updateProjectDisplayName(projectId, displayName);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to rename project' });
  }
});

router.post(
  '/:projectId/toggle-star',
  asyncHandler(async (req, res) => {
    const projectId = typeof req.params.projectId === 'string' ? req.params.projectId : '';
    const { isStarred } = toggleProjectStar(projectId);
    res.json({ success: true, isStarred });
  }),
);

router.post(
  '/:projectId/restore',
  asyncHandler(async (req, res) => {
    const projectId = typeof req.params.projectId === 'string' ? req.params.projectId : '';
    restoreArchivedProject(projectId);
    res.json(createApiSuccessResponse({ projectId, isArchived: false }));
  }),
);

/**
 * - `force` not set / false: archive project in DB only (`isArchived` = 1; hidden from active list).
 * - `force=true`: remove DB row, delete session rows for that path, remove all `*.jsonl` under the Claude project dir.
 */
router.delete(
  '/:projectId',
  asyncHandler(async (req, res) => {
    const projectId = typeof req.params.projectId === 'string' ? req.params.projectId : '';
    const force = req.query.force === 'true';
    await deleteOrArchiveProject(projectId, force);
    res.json({ success: true });
  }),
);

export default router;
