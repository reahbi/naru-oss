import fs from 'node:fs/promises';

import spawn from 'cross-spawn';

import { appConfigDb, githubTokensDb, projectsDb, userDb } from '@/modules/database/index.js';
import { createProject } from '@/modules/projects/services/project-management.service.js';
import { WORKSPACES_ROOT, validateWorkspacePath } from '@/shared/utils.js';

import { createGithubAuthService, type ExecResult, type RunCommandFn } from './github-auth.service.js';
import { createGithubReposService } from './github-repos.service.js';
import { createGithubRouter } from './github.routes.js';
import { createGithubToolsInstaller, resolveToolExecutable } from './github-tools-install.service.js';

const runCommand: RunCommandFn = (command, args, options = {}) => new Promise<ExecResult>((resolve, reject) => {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  let settled = false;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
    reject(new Error(`${command} timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => { stdout += chunk; });
  child.stderr?.on('data', (chunk: string) => { stderr += chunk; });
  child.on('error', (error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(error);
  });
  child.on('close', (code) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve({ code: code ?? -1, stdout, stderr });
  });

  if (options.input !== undefined) {
    child.stdin?.end(options.input);
  } else {
    child.stdin?.end();
  }
});

const productionFs = {
  access: (targetPath: string) => fs.access(targetPath),
  stat: (targetPath: string) => fs.stat(targetPath),
  readdir: async (targetPath: string) => {
    const entries = await fs.readdir(targetPath, { withFileTypes: true });
    return entries.map((entry) => ({ name: entry.name, isDirectory: () => entry.isDirectory() }));
  },
  readTextFile: (targetPath: string) => fs.readFile(targetPath, 'utf8'),
  writeTextFile: (targetPath: string, content: string) => fs.writeFile(targetPath, content, 'utf8'),
  mkdir: async (targetPath: string) => { await fs.mkdir(targetPath, { recursive: true }); },
  rm: async (targetPath: string) => { await fs.rm(targetPath, { recursive: true, force: true }); },
  realpath: (targetPath: string) => fs.realpath(targetPath),
};

const resolveGitAwareCommand: RunCommandFn = async (command, args, options) => {
  if (command === 'git' || command === 'gh') {
    const resolved = await resolveToolExecutable(command, {
      runCommand,
      platform: process.platform,
      env: process.env,
    });
    return runCommand(resolved ?? command, args, options);
  }
  return runCommand(command, args, options);
};

// Mutual reference between auth (needs defaultWorkspaceDir) and repos (needs auth).
let reposServiceRef: ReturnType<typeof createGithubReposService> | null = null;

export const githubAuthService = createGithubAuthService({
  runCommand,
  spawnInteractive: (command, args, options) => spawn(command, args, {
    env: options?.env ?? process.env,
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  }),
  fetchImpl: (input, init) => fetch(input, init),
  platform: process.platform,
  oauthClientId: () => process.env.NARU_GITHUB_OAUTH_CLIENT_ID?.trim() || null,
  getActiveSavedToken: (userId) => githubTokensDb.getActiveGithubToken(userId),
  countSavedTokens: (userId) => githubTokensDb.getGithubTokens(userId).filter((row) => Number(row.is_active) !== 0).length,
  saveGithubToken: (userId, name, token, description) => {
    githubTokensDb.createGithubToken(userId, name, token, description);
  },
  deactivateSavedTokens: (userId) => {
    for (const row of githubTokensDb.getGithubTokens(userId)) {
      if (Number(row.is_active) !== 0) {
        githubTokensDb.updateGithubToken(userId, Number(row.id), false);
      }
    }
  },
  getDefaultWorkspaceDir: async () => (reposServiceRef ? reposServiceRef.getDefaultWorkspaceDir() : WORKSPACES_ROOT),
  applyGlobalGitIdentity: async (userId, name, email) => {
    userDb.updateGitConfig(userId, name, email);
    await resolveGitAwareCommand('git', ['config', '--global', 'user.name', name], { timeoutMs: 5_000 }).catch(() => undefined);
    await resolveGitAwareCommand('git', ['config', '--global', 'user.email', email], { timeoutMs: 5_000 }).catch(() => undefined);
  },
  now: () => Date.now(),
});

export const githubReposService = createGithubReposService({
  auth: githubAuthService,
  runCommand: resolveGitAwareCommand,
  fetchImpl: (input, init) => fetch(input, init),
  fs: productionFs,
  workspaceRoot: WORKSPACES_ROOT,
  validatePath: validateWorkspacePath,
  listRegisteredProjects: () => projectsDb
    .getProjectPaths()
    .map((row) => ({ projectId: row.project_id, path: row.project_path })),
  getProjectPathById: (projectId) => projectsDb.getProjectPathById(projectId),
  registerProject: async (projectPath, customName) => createProject({ projectPath, customName }) as Promise<{ project: Record<string, unknown> }>,
  watchProject: (projectPath) => {
    void import('@/modules/providers/index.js')
      .then((providers) => providers.watchRegisteredProject(projectPath))
      .catch(() => undefined);
  },
  getConfig: (key) => appConfigDb.get(key),
  setConfig: (key, value) => appConfigDb.set(key, value),
});

reposServiceRef = githubReposService;

export const githubToolsInstaller = createGithubToolsInstaller({
  runCommand,
  platform: process.platform,
  env: process.env,
  fileExists: async (targetPath: string) => {
    try {
      await fs.access(targetPath);
      return true;
    } catch {
      return false;
    }
  },
  onInstalled: () => githubAuthService.invalidateCache(),
  now: () => Date.now(),
});

export const githubRoutes = createGithubRouter({
  auth: githubAuthService,
  repos: githubReposService,
  installer: githubToolsInstaller,
});
