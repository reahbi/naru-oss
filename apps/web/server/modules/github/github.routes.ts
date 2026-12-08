import express, { type Request } from 'express';

import { AppError, asyncHandler } from '@/shared/utils.js';

import type { GithubAuthService } from './github-auth.service.js';
import type { GithubReposService } from './github-repos.service.js';
import type { GithubToolsInstaller, InstallToolName } from './github-tools-install.service.js';

type AuthenticatedRequest = Request & { user?: { id?: number | string } };

function requireUserId(req: Request): number {
  const raw = (req as AuthenticatedRequest).user?.id;
  const numeric = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(numeric)) {
    throw new AppError('Authenticated user is required', {
      code: 'AUTHENTICATION_REQUIRED',
      statusCode: 401,
    });
  }
  return numeric;
}

function readQueryString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return '';
}

export function createGithubRouter(deps: {
  auth: GithubAuthService;
  repos: GithubReposService;
  installer?: GithubToolsInstaller;
}): express.Router {
  const router = express.Router();

  router.get('/status', asyncHandler(async (req, res) => {
    const userId = requireUserId(req);
    res.json(await deps.auth.getStatus(userId));
  }));

  router.post('/auth/device/start', asyncHandler(async (req, res) => {
    const userId = requireUserId(req);
    res.json(await deps.auth.startDeviceLogin(userId));
  }));

  router.get('/auth/device/status', asyncHandler(async (req, res) => {
    const userId = requireUserId(req);
    const loginId = readQueryString(req.query.loginId).trim();
    if (!loginId) {
      throw new AppError('loginId is required', { code: 'LOGIN_ID_REQUIRED', statusCode: 400 });
    }
    res.json(deps.auth.getDeviceLoginStatus(userId, loginId));
  }));

  router.post('/auth/device/cancel', asyncHandler(async (req, res) => {
    const userId = requireUserId(req);
    const loginId = typeof (req.body as { loginId?: unknown })?.loginId === 'string'
      ? (req.body as { loginId: string }).loginId.trim()
      : '';
    if (!loginId) {
      throw new AppError('loginId is required', { code: 'LOGIN_ID_REQUIRED', statusCode: 400 });
    }
    res.json(deps.auth.cancelDeviceLogin(userId, loginId));
  }));

  router.post('/auth/token', asyncHandler(async (req, res) => {
    const userId = requireUserId(req);
    const body = (req.body ?? {}) as { token?: unknown; name?: unknown };
    const token = typeof body.token === 'string' ? body.token : '';
    const name = typeof body.name === 'string' ? body.name : null;
    res.json(await deps.auth.connectWithToken(userId, token, name));
  }));

  router.post('/auth/logout', asyncHandler(async (req, res) => {
    const userId = requireUserId(req);
    res.json(await deps.auth.logout(userId));
  }));

  router.post('/install-tools', asyncHandler(async (req, res) => {
    requireUserId(req);
    if (!deps.installer) {
      throw new AppError('Tool installer is unavailable', { code: 'INSTALLER_UNAVAILABLE', statusCode: 501 });
    }
    const rawTools = (req.body as { tools?: unknown })?.tools;
    const tools: InstallToolName[] | undefined = Array.isArray(rawTools)
      ? rawTools.filter((item): item is InstallToolName => item === 'git' || item === 'gh')
      : undefined;
    res.json(await deps.installer.startInstall(tools));
  }));

  router.get('/install-tools/status', asyncHandler(async (req, res) => {
    requireUserId(req);
    if (!deps.installer) {
      throw new AppError('Tool installer is unavailable', { code: 'INSTALLER_UNAVAILABLE', statusCode: 501 });
    }
    const jobId = readQueryString(req.query.jobId).trim();
    if (!jobId) {
      throw new AppError('jobId is required', { code: 'JOB_ID_REQUIRED', statusCode: 400 });
    }
    res.json(deps.installer.getInstallStatus(jobId));
  }));

  router.get('/repos', asyncHandler(async (req, res) => {
    const userId = requireUserId(req);
    const query = readQueryString(req.query.q);
    const rawLimit = Number.parseInt(readQueryString(req.query.limit), 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 50;
    res.json(await deps.repos.listUserRepos(userId, { query, limit }));
  }));

  router.get('/local-repos', asyncHandler(async (_req, res) => {
    res.json(await deps.repos.scanLocalGitRepos());
  }));

  router.put('/default-workspace', asyncHandler(async (req, res) => {
    const dir = typeof (req.body as { path?: unknown })?.path === 'string'
      ? (req.body as { path: string }).path
      : '';
    res.json(await deps.repos.setDefaultWorkspaceDir(dir));
  }));

  router.post('/create-project', asyncHandler(async (req, res) => {
    const userId = requireUserId(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await deps.repos.createProjectWithGit(userId, {
      parentPath: typeof body.parentPath === 'string' ? body.parentPath : undefined,
      name: typeof body.name === 'string' ? body.name : '',
      gitInit: typeof body.gitInit === 'boolean' ? body.gitInit : undefined,
      createRemote: typeof body.createRemote === 'boolean' ? body.createRemote : undefined,
      visibility: body.visibility === 'public' ? 'public' : 'private',
      description: typeof body.description === 'string' ? body.description : undefined,
      initialCommit: typeof body.initialCommit === 'boolean' ? body.initialCommit : undefined,
    });
    res.json(result);
  }));

  router.post('/link-remote', asyncHandler(async (req, res) => {
    const userId = requireUserId(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await deps.repos.linkProjectRemote(userId, {
      projectId: typeof body.projectId === 'string' ? body.projectId : '',
      mode: body.mode === 'existing' ? 'existing' : body.mode === 'create' ? 'create' : ('' as 'create'),
      repoName: typeof body.repoName === 'string' ? body.repoName : undefined,
      visibility: body.visibility === 'public' ? 'public' : 'private',
      description: typeof body.description === 'string' ? body.description : undefined,
      remoteUrl: typeof body.remoteUrl === 'string' ? body.remoteUrl : undefined,
      push: typeof body.push === 'boolean' ? body.push : undefined,
      overwrite: typeof body.overwrite === 'boolean' ? body.overwrite : undefined,
    });
    res.json(result);
  }));

  return router;
}
