import path from 'node:path';

import type { WorkspacePathValidationResult } from '@/shared/types.js';
import { AppError, normalizeProjectPath } from '@/shared/utils.js';

import type { FetchLike, GithubAuthService, RunCommandFn } from './github-auth.service.js';
import type {
  CreateProjectWithGitInput,
  CreateProjectWithGitResult,
  GithubRepoItem,
  GithubReposResponse,
  LinkProjectRemoteInput,
  LinkProjectRemoteResult,
  LocalGitRepoItem,
  LocalGitReposResponse,
} from './github.types.js';

export const DEFAULT_WORKSPACE_CONFIG_KEY = 'naru_default_workspace_dir';

const GITHUB_TOKEN_CREDENTIAL_SCOPE = 'credential.https://github.com.helper';
const COMMON_SCAN_SUBDIRS = ['Documents', 'Projects', 'Development', 'Dev', 'Code', 'workspace', 'repos'];
const SKIP_SCAN_NAMES = new Set([
  'node_modules',
  'Library',
  'Applications',
  'Movies',
  'Music',
  'Pictures',
  'Downloads',
  'AppData',
  'dist',
  'build',
  'vendor',
  'target',
  '__pycache__',
  'venv',
]);
const MAX_SCAN_DIRS = 250;
const MAX_SCAN_RESULTS = 60;

export type GithubReposFileSystem = {
  access(targetPath: string): Promise<void>;
  stat(targetPath: string): Promise<{ isDirectory(): boolean; isFile(): boolean }>;
  readdir(targetPath: string): Promise<Array<{ name: string; isDirectory(): boolean }>>;
  readTextFile(targetPath: string): Promise<string>;
  writeTextFile(targetPath: string, content: string): Promise<void>;
  mkdir(targetPath: string): Promise<void>;
  rm(targetPath: string): Promise<void>;
  realpath(targetPath: string): Promise<string>;
};

export type RegisteredProjectRef = {
  projectId: string;
  path: string;
};

export type GithubReposDependencies = {
  auth: GithubAuthService;
  runCommand: RunCommandFn;
  fetchImpl: FetchLike;
  fs: GithubReposFileSystem;
  workspaceRoot: string;
  validatePath: (requestedPath: string) => Promise<WorkspacePathValidationResult>;
  listRegisteredProjects: () => RegisteredProjectRef[];
  getProjectPathById: (projectId: string) => string | null;
  registerProject: (projectPath: string, customName: string | null) => Promise<{ project: Record<string, unknown> }>;
  watchProject: (projectPath: string) => void;
  getConfig: (key: string) => string | null;
  setConfig: (key: string, value: string) => void;
};

/** Normalizes GitHub HTTPS or SSH remote URLs to lowercase `owner/repo`. */
export function normalizeGithubRepoSlug(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim().replace(/\/+$/, '').replace(/\.git$/i, '');
  const httpsMatch = /^https?:\/\/(?:[^@]+@)?github\.com\/([^/\s]+\/[^/\s]+)$/i.exec(trimmed);
  if (httpsMatch) return httpsMatch[1].toLowerCase();
  const sshMatch = /^git@github\.com:([^/\s]+\/[^/\s]+)$/i.exec(trimmed);
  if (sshMatch) return sshMatch[1].toLowerCase();
  const sshProtoMatch = /^ssh:\/\/git@github\.com\/([^/\s]+\/[^/\s]+)$/i.exec(trimmed);
  if (sshProtoMatch) return sshProtoMatch[1].toLowerCase();
  return null;
}

export function buildGithubPushEnv(token: string | null): NodeJS.ProcessEnv {
  if (!token) {
    return { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  }
  return {
    ...process.env,
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: GITHUB_TOKEN_CREDENTIAL_SCOPE,
    GIT_CONFIG_VALUE_1: '!f() { echo username=x-access-token; echo "password=$CLOUDCLI_GITHUB_TOKEN"; }; f',
    CLOUDCLI_GITHUB_TOKEN: token,
    GIT_TERMINAL_PROMPT: '0',
  };
}

function githubApiHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'User-Agent': 'naru-app',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

function validateProjectFolderName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new AppError('Project name is required', { code: 'PROJECT_NAME_REQUIRED', statusCode: 400 });
  }
  if (trimmed === '.' || trimmed === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(trimmed)) {
    throw new AppError('Project name contains invalid characters', { code: 'INVALID_PROJECT_NAME', statusCode: 400 });
  }
  return trimmed;
}

function parseOriginUrlFromGitConfig(content: string): string | null {
  const lines = content.split(/\r?\n/);
  let inOrigin = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      inOrigin = /^\[remote\s+"origin"\]$/i.test(line);
      continue;
    }
    if (inOrigin) {
      const match = /^url\s*=\s*(.+)$/.exec(line);
      if (match) return match[1].trim();
    }
  }
  return null;
}

function parseBranchFromHead(content: string): string | null {
  const trimmed = content.trim();
  const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(trimmed);
  if (refMatch) return refMatch[1].trim();
  return trimmed ? trimmed.slice(0, 7) : null;
}

function carriesUrlCredentials(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.password) return true;
    return Boolean(parsed.username) && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
  } catch {
    return false;
  }
}

export function createGithubReposService(dependencies: GithubReposDependencies) {
  async function pathIsDirectory(targetPath: string): Promise<boolean> {
    try {
      const stats = await dependencies.fs.stat(targetPath);
      return stats.isDirectory();
    } catch {
      return false;
    }
  }

  async function pathExists(targetPath: string): Promise<boolean> {
    try {
      await dependencies.fs.access(targetPath);
      return true;
    } catch {
      return false;
    }
  }

  async function readGitDirMetadata(folderPath: string): Promise<{ isGit: boolean; remoteUrl: string | null; branch: string | null }> {
    const dotGitPath = path.join(folderPath, '.git');
    let gitDir = dotGitPath;
    try {
      const stats = await dependencies.fs.stat(dotGitPath);
      if (stats.isFile()) {
        const pointer = await dependencies.fs.readTextFile(dotGitPath);
        const match = /^gitdir:\s*(.+)$/im.exec(pointer);
        if (!match) return { isGit: false, remoteUrl: null, branch: null };
        gitDir = path.resolve(folderPath, match[1].trim());
      } else if (!stats.isDirectory()) {
        return { isGit: false, remoteUrl: null, branch: null };
      }
    } catch {
      return { isGit: false, remoteUrl: null, branch: null };
    }

    const [headText, configText] = await Promise.all([
      dependencies.fs.readTextFile(path.join(gitDir, 'HEAD')).catch(() => ''),
      dependencies.fs.readTextFile(path.join(gitDir, 'config')).catch(() => ''),
    ]);
    let remoteUrl = parseOriginUrlFromGitConfig(configText);
    if (!remoteUrl) {
      // Linked worktrees store shared remote config in commondir/config.
      const commonDirRaw = await dependencies.fs.readTextFile(path.join(gitDir, 'commondir')).catch(() => '');
      if (commonDirRaw.trim()) {
        const commonConfig = await dependencies.fs
          .readTextFile(path.join(path.resolve(gitDir, commonDirRaw.trim()), 'config'))
          .catch(() => '');
        remoteUrl = parseOriginUrlFromGitConfig(commonConfig);
      }
    }
    return {
      isGit: true,
      remoteUrl,
      branch: parseBranchFromHead(headText),
    };
  }

  async function getDefaultWorkspaceDir(): Promise<string> {
    const saved = dependencies.getConfig(DEFAULT_WORKSPACE_CONFIG_KEY);
    if (saved && (await pathIsDirectory(saved))) {
      return saved;
    }

    const registered = dependencies.listRegisteredProjects();
    if (registered.length > 0) {
      const counts = new Map<string, number>();
      for (const project of registered) {
        const parent = path.dirname(project.path);
        if (parent && parent !== project.path) {
          counts.set(parent, (counts.get(parent) ?? 0) + 1);
        }
      }
      const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      for (const [candidate] of ranked) {
        if (await pathIsDirectory(candidate)) {
          return candidate;
        }
      }
    }

    const docsDir = path.join(dependencies.workspaceRoot, 'Documents');
    if (await pathIsDirectory(docsDir)) {
      return docsDir;
    }
    return dependencies.workspaceRoot;
  }

  async function rememberDefaultWorkspaceDir(dirPath: string): Promise<string | null> {
    const trimmed = dirPath.trim();
    if (!trimmed) return null;
    const validation = await dependencies.validatePath(trimmed);
    if (!validation.valid || !validation.resolvedPath) return null;
    if (!(await pathIsDirectory(validation.resolvedPath))) return null;
    dependencies.setConfig(DEFAULT_WORKSPACE_CONFIG_KEY, validation.resolvedPath);
    return validation.resolvedPath;
  }

  async function setDefaultWorkspaceDir(dirPath: string): Promise<{ success: true; defaultWorkspaceDir: string }> {
    const validation = await dependencies.validatePath(dirPath.trim());
    if (!validation.valid || !validation.resolvedPath) {
      throw new AppError(validation.error || 'Invalid workspace directory', {
        code: 'INVALID_WORKSPACE_DIR',
        statusCode: 400,
      });
    }
    if (!(await pathIsDirectory(validation.resolvedPath))) {
      throw new AppError('Directory does not exist', {
        code: 'DIRECTORY_NOT_FOUND',
        statusCode: 404,
      });
    }
    dependencies.setConfig(DEFAULT_WORKSPACE_CONFIG_KEY, validation.resolvedPath);
    return { success: true, defaultWorkspaceDir: validation.resolvedPath };
  }

  async function scanLocalGitRepos(): Promise<LocalGitReposResponse> {
    const defaultWorkspaceDir = await getDefaultWorkspaceDir();
    const registered = dependencies.listRegisteredProjects();
    const registeredSet = new Set<string>();
    await Promise.all(
      registered.map(async (project) => {
        registeredSet.add(normalizeProjectPath(project.path));
        try {
          registeredSet.add(normalizeProjectPath(await dependencies.fs.realpath(project.path)));
        } catch {
          // ignore missing registered path
        }
      }),
    );

    const candidateRootsRaw = [
      defaultWorkspaceDir,
      ...COMMON_SCAN_SUBDIRS.map((name) => path.join(dependencies.workspaceRoot, name)),
    ];
    const roots: string[] = [];
    const seenRoots = new Set<string>();
    for (const candidate of candidateRootsRaw) {
      try {
        const real = await dependencies.fs.realpath(candidate);
        if (!seenRoots.has(real) && (await pathIsDirectory(real))) {
          seenRoots.add(real);
          roots.push(real);
        }
      } catch {
        // skip non-existent root
      }
    }

    const found: LocalGitRepoItem[] = [];
    const seenPaths = new Set<string>();
    let visited = 0;

    async function walk(dir: string, depth: number): Promise<void> {
      if (visited >= MAX_SCAN_DIRS || found.length >= MAX_SCAN_RESULTS) return;
      let entries: Array<{ name: string; isDirectory(): boolean }>;
      try {
        entries = await dependencies.fs.readdir(dir);
      } catch {
        return;
      }
      for (const entry of entries) {
        if (visited >= MAX_SCAN_DIRS || found.length >= MAX_SCAN_RESULTS) return;
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith('.') || SKIP_SCAN_NAMES.has(entry.name)) continue;

        visited += 1;
        const fullPath = path.join(dir, entry.name);
        const normalized = normalizeProjectPath(fullPath);
        if (seenPaths.has(normalized)) continue;
        seenPaths.add(normalized);

        const meta = await readGitDirMetadata(fullPath);
        if (meta.isGit) {
          if (!registeredSet.has(normalized)) {
            found.push({
              path: fullPath,
              name: entry.name,
              remoteUrl: meta.remoteUrl,
              remoteName: normalizeGithubRepoSlug(meta.remoteUrl),
              branch: meta.branch,
            });
          }
          // Do not descend into a Git repository's subfolders.
          continue;
        }
        if (depth < 2) {
          await walk(fullPath, depth + 1);
        }
      }
    }

    for (const root of roots) {
      await walk(root, 1);
    }

    return {
      defaultWorkspaceDir,
      repos: found.sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  async function listUserRepos(
    userId: number,
    options: { query?: string; limit?: number } = {},
  ): Promise<GithubReposResponse> {
    const defaultWorkspaceDir = await getDefaultWorkspaceDir();
    const { token, source } = await dependencies.auth.resolveAuth(userId);
    if (!token) {
      return {
        connected: false,
        authSource: 'none',
        defaultWorkspaceDir,
        repos: [],
      };
    }

    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const query = (options.query ?? '').trim().toLowerCase();

    const response = await dependencies.fetchImpl(
      'https://api.github.com/user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&direction=desc&per_page=100',
      { headers: githubApiHeaders(token) },
    );
    if (response.status === 401 || response.status === 403) {
      dependencies.auth.invalidateCache();
      throw new AppError('GitHub authentication expired or lacks repository access. Please reconnect GitHub.', {
        code: 'GITHUB_AUTH_EXPIRED',
        statusCode: 401,
      });
    }
    if (!response.ok) {
      throw new AppError(`Failed to load GitHub repositories (HTTP ${response.status})`, {
        code: 'GITHUB_REPOS_FETCH_FAILED',
        statusCode: 502,
      });
    }

    const rawRepos = (await response.json()) as Array<{
      full_name?: string;
      name?: string;
      owner?: { login?: string };
      private?: boolean;
      description?: string | null;
      clone_url?: string;
      html_url?: string;
      default_branch?: string;
      pushed_at?: string;
      updated_at?: string;
    }>;

    // Build local slug -> registered project / unregistered folder maps in parallel.
    const registeredProjects = dependencies.listRegisteredProjects();
    const registeredBySlug = new Map<string, { projectId: string; path: string }>();
    await Promise.all(
      registeredProjects.map(async (project) => {
        const meta = await readGitDirMetadata(project.path);
        const slug = normalizeGithubRepoSlug(meta.remoteUrl);
        if (slug && !registeredBySlug.has(slug)) {
          registeredBySlug.set(slug, { projectId: project.projectId, path: project.path });
        }
      }),
    );

    const localScan = await scanLocalGitRepos().catch(() => ({ defaultWorkspaceDir, repos: [] as LocalGitRepoItem[] }));
    const localFolderBySlug = new Map<string, string>();
    for (const localRepo of localScan.repos) {
      if (localRepo.remoteName && !localFolderBySlug.has(localRepo.remoteName)) {
        localFolderBySlug.set(localRepo.remoteName, localRepo.path);
      }
    }

    const mapped: GithubRepoItem[] = [];
    for (const row of rawRepos) {
      if (!row.full_name || !row.name || !row.clone_url) continue;
      if (query) {
        const hay = `${row.full_name} ${row.description ?? ''}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }
      const slug = row.full_name.toLowerCase();
      mapped.push({
        fullName: row.full_name,
        name: row.name,
        owner: row.owner?.login ?? row.full_name.split('/')[0] ?? '',
        private: Boolean(row.private),
        description: row.description ?? null,
        cloneUrl: row.clone_url,
        htmlUrl: row.html_url ?? `https://github.com/${row.full_name}`,
        defaultBranch: row.default_branch ?? 'main',
        updatedAt: row.pushed_at ?? row.updated_at ?? '',
        localProject: registeredBySlug.get(slug) ?? null,
        localFolder: localFolderBySlug.get(slug) ?? null,
      });
      if (mapped.length >= limit) break;
    }

    return {
      connected: true,
      authSource: source,
      defaultWorkspaceDir,
      repos: mapped,
    };
  }

  async function createGithubRemoteRepo(
    token: string,
    name: string,
    visibility: 'private' | 'public',
    description: string,
  ): Promise<{ cloneUrl: string; htmlUrl: string; fullName: string }> {
    const response = await dependencies.fetchImpl('https://api.github.com/user/repos', {
      method: 'POST',
      headers: githubApiHeaders(token),
      body: JSON.stringify({
        name,
        private: visibility !== 'public',
        description: description.trim() || undefined,
        auto_init: false,
      }),
    });

    if (response.ok) {
      const created = (await response.json()) as { clone_url?: string; html_url?: string; full_name?: string };
      if (!created.clone_url) {
        throw new AppError('GitHub created the repository without a clone URL', {
          code: 'GITHUB_CREATE_REPO_FAILED',
          statusCode: 502,
        });
      }
      return {
        cloneUrl: created.clone_url,
        htmlUrl: created.html_url ?? created.clone_url.replace(/\.git$/, ''),
        fullName: created.full_name ?? name,
      };
    }

    const errorPayload = (await response.json().catch(() => null)) as {
      message?: string;
      errors?: Array<{ message?: string }>;
    } | null;
    const detail = errorPayload?.errors?.[0]?.message || errorPayload?.message || `HTTP ${response.status}`;
    if (response.status === 422 && /already exists/i.test(detail)) {
      throw new AppError(`GitHub repository "${name}" already exists on your account`, {
        code: 'GITHUB_REPO_ALREADY_EXISTS',
        statusCode: 409,
      });
    }
    if (response.status === 401 || response.status === 403) {
      throw new AppError('GitHub token does not have permission to create repositories. Reconnect GitHub and try again.', {
        code: 'GITHUB_REPO_PERMISSION_DENIED',
        statusCode: response.status,
      });
    }
    throw new AppError(`Failed to create GitHub repository: ${detail}`, {
      code: 'GITHUB_CREATE_REPO_FAILED',
      statusCode: 502,
    });
  }

  async function ensureGitInitialized(projectPath: string): Promise<{ initialized: boolean; branch: string }> {
    const meta = await readGitDirMetadata(projectPath);
    if (meta.isGit) {
      return { initialized: false, branch: meta.branch || 'main' };
    }
    const initMain = await dependencies.runCommand('git', ['init', '-b', 'main'], { cwd: projectPath, timeoutMs: 10_000 });
    if (initMain.code !== 0) {
      const initFallback = await dependencies.runCommand('git', ['init'], { cwd: projectPath, timeoutMs: 10_000 });
      if (initFallback.code !== 0) {
        throw new AppError(initFallback.stderr.trim() || 'git init failed', {
          code: 'GIT_INIT_FAILED',
          statusCode: 500,
        });
      }
    }
    const updated = await readGitDirMetadata(projectPath);
    return { initialized: true, branch: updated.branch || 'main' };
  }

  async function ensureInitialCommit(
    projectPath: string,
    projectName: string,
    identity: { name: string; email: string },
    allowCreateReadme: boolean,
  ): Promise<boolean> {
    const headCheck = await dependencies.runCommand('git', ['rev-parse', '--verify', 'HEAD'], { cwd: projectPath, timeoutMs: 5_000 });
    if (headCheck.code === 0) return true;

    const entries = await dependencies.fs.readdir(projectPath).catch(() => []);
    const nonGitFiles = entries.filter((entry) => entry.name !== '.git');
    if (nonGitFiles.length === 0) {
      if (!allowCreateReadme) return false;
      await dependencies.fs.writeTextFile(path.join(projectPath, 'README.md'), `# ${projectName}\n`);
    }

    const addRes = await dependencies.runCommand('git', ['add', '.'], { cwd: projectPath, timeoutMs: 10_000 });
    if (addRes.code !== 0) return false;

    const commitRes = await dependencies.runCommand(
      'git',
      ['-c', `user.name=${identity.name}`, '-c', `user.email=${identity.email}`, 'commit', '-m', 'Initial commit'],
      { cwd: projectPath, timeoutMs: 10_000 },
    );
    return commitRes.code === 0;
  }

  async function resolveCommitIdentity(userId: number, token: string | null): Promise<{ name: string; email: string }> {
    const local = await dependencies.auth.readLocalGitIdentity();
    if (local.name && local.email) {
      return { name: local.name, email: local.email };
    }
    if (token) {
      const account = await dependencies.auth.fetchGithubAccount(token).catch(() => null);
      if (account) {
        return {
          name: local.name || account.name || account.login,
          email: local.email || account.email || `${account.login}@users.noreply.github.com`,
        };
      }
    }
    return { name: local.name || 'naru', email: local.email || 'naru@localhost' };
  }

  async function createProjectWithGit(
    userId: number,
    input: CreateProjectWithGitInput,
  ): Promise<CreateProjectWithGitResult> {
    const folderName = validateProjectFolderName(input.name ?? '');
    const createRemote = Boolean(input.createRemote);
    const gitInit = createRemote ? true : input.gitInit !== false;
    const visibility = input.visibility === 'public' ? 'public' : 'private';
    const description = typeof input.description === 'string' ? input.description : '';
    const initialCommit = input.initialCommit !== false;

    const parentInput = input.parentPath?.trim() || (await getDefaultWorkspaceDir());
    const parentValidation = await dependencies.validatePath(parentInput);
    if (!parentValidation.valid || !parentValidation.resolvedPath) {
      throw new AppError(parentValidation.error || 'Invalid parent workspace path', {
        code: 'INVALID_WORKSPACE_PATH',
        statusCode: 400,
      });
    }

    const parentDir = parentValidation.resolvedPath;
    const targetPath = path.join(parentDir, folderName);
    if (await pathExists(targetPath)) {
      throw new AppError(`Directory "${folderName}" already exists`, {
        code: 'PROJECT_DIR_ALREADY_EXISTS',
        statusCode: 409,
      });
    }

    let token: string | null = null;
    if (createRemote) {
      const resolved = await dependencies.auth.resolveAuth(userId);
      if (!resolved.token) {
        throw new AppError('Connect your GitHub account before creating a remote repository.', {
          code: 'GITHUB_NOT_CONNECTED',
          statusCode: 401,
        });
      }
      token = resolved.token;
    }

    // Create remote first so a duplicate repo name (409) never leaves an empty local folder behind.
    let remoteInfo: { cloneUrl: string; htmlUrl: string; fullName: string } | null = null;
    if (createRemote && token) {
      remoteInfo = await createGithubRemoteRepo(token, folderName, visibility, description);
    }

    const warnings: string[] = [];
    let initialized = false;
    let pushed = false;

    await dependencies.fs.mkdir(targetPath);
    try {
      let branch = 'main';
      if (gitInit) {
        const initResult = await ensureGitInitialized(targetPath);
        initialized = initResult.initialized;
        branch = initResult.branch;
      }

      if (remoteInfo) {
        const remoteAdd = await dependencies.runCommand(
          'git',
          ['remote', 'add', 'origin', remoteInfo.cloneUrl],
          { cwd: targetPath, timeoutMs: 8_000 },
        );
        if (remoteAdd.code !== 0) {
          warnings.push(`Could not add origin remote: ${remoteAdd.stderr.trim() || 'unknown error'}`);
        } else if (initialCommit) {
          const identity = await resolveCommitIdentity(userId, token);
          const committed = await ensureInitialCommit(targetPath, folderName, identity, true);
          if (committed) {
            const pushRes = await dependencies.runCommand(
              'git',
              ['push', '-u', 'origin', branch],
              { cwd: targetPath, env: buildGithubPushEnv(token), timeoutMs: 30_000 },
            );
            if (pushRes.code === 0) {
              pushed = true;
            } else {
              warnings.push(`Repository created, but initial push failed: ${pushRes.stderr.trim() || 'git push failed'}`);
            }
          }
        }
      } else if (gitInit && initialCommit) {
        const identity = await resolveCommitIdentity(userId, null);
        await ensureInitialCommit(targetPath, folderName, identity, true).catch(() => undefined);
      }

      const created = await dependencies.registerProject(targetPath, null);
      dependencies.watchProject(targetPath);
      await rememberDefaultWorkspaceDir(parentDir).catch(() => undefined);

      return {
        success: true,
        project: created.project,
        git: {
          initialized,
          remoteUrl: remoteInfo?.cloneUrl ?? null,
          htmlUrl: remoteInfo?.htmlUrl ?? null,
          pushed,
        },
        warnings,
      };
    } catch (error) {
      // Only clean up when project registration itself never happened and no remote was created.
      if (!remoteInfo) {
        await dependencies.fs.rm(targetPath).catch(() => undefined);
      }
      throw error;
    }
  }

  async function linkProjectRemote(
    userId: number,
    input: LinkProjectRemoteInput,
  ): Promise<LinkProjectRemoteResult> {
    const projectId = input.projectId?.trim();
    if (!projectId) {
      throw new AppError('projectId is required', { code: 'PROJECT_ID_REQUIRED', statusCode: 400 });
    }
    const projectPath = dependencies.getProjectPathById(projectId);
    if (!projectPath) {
      throw new AppError('Project not found', { code: 'PROJECT_NOT_FOUND', statusCode: 404 });
    }
    if (!(await pathIsDirectory(projectPath))) {
      throw new AppError('Project directory does not exist', { code: 'PROJECT_DIR_MISSING', statusCode: 404 });
    }

    const { initialized, branch } = await ensureGitInitialized(projectPath);

    const existingRemote = await dependencies.runCommand('git', ['remote', 'get-url', 'origin'], { cwd: projectPath, timeoutMs: 5_000 });
    const hasOrigin = existingRemote.code === 0 && existingRemote.stdout.trim().length > 0;
    if (hasOrigin && !input.overwrite) {
      throw new AppError(`Remote "origin" is already configured (${existingRemote.stdout.trim()})`, {
        code: 'REMOTE_ALREADY_EXISTS',
        statusCode: 409,
      });
    }

    let remoteUrl = '';
    let htmlUrl: string | null = null;
    let token: string | null = null;

    if (input.mode === 'create') {
      const resolved = await dependencies.auth.resolveAuth(userId);
      if (!resolved.token) {
        throw new AppError('Connect your GitHub account before creating a remote repository.', {
          code: 'GITHUB_NOT_CONNECTED',
          statusCode: 401,
        });
      }
      token = resolved.token;
      const repoName = validateProjectFolderName(input.repoName || path.basename(projectPath));
      const visibility = input.visibility === 'public' ? 'public' : 'private';
      const created = await createGithubRemoteRepo(token, repoName, visibility, input.description ?? '');
      remoteUrl = created.cloneUrl;
      htmlUrl = created.htmlUrl;
    } else if (input.mode === 'existing') {
      remoteUrl = (input.remoteUrl ?? '').trim();
      if (!remoteUrl || remoteUrl.startsWith('-')) {
        throw new AppError('A valid remote repository URL is required', { code: 'INVALID_REMOTE_URL', statusCode: 400 });
      }
      if (carriesUrlCredentials(remoteUrl)) {
        throw new AppError('Put the token in the token field, not in the URL', { code: 'REMOTE_URL_CARRIES_CREDENTIALS', statusCode: 400 });
      }
      const slug = normalizeGithubRepoSlug(remoteUrl);
      if (slug) {
        htmlUrl = `https://github.com/${slug}`;
        const resolved = await dependencies.auth.resolveAuth(userId);
        token = resolved.token;
      }
    } else {
      throw new AppError('mode must be "create" or "existing"', { code: 'INVALID_LINK_MODE', statusCode: 400 });
    }

    const remoteArgs = hasOrigin ? ['remote', 'set-url', 'origin', remoteUrl] : ['remote', 'add', 'origin', remoteUrl];
    const remoteRes = await dependencies.runCommand('git', remoteArgs, { cwd: projectPath, timeoutMs: 8_000 });
    if (remoteRes.code !== 0) {
      throw new AppError(remoteRes.stderr.trim() || 'Failed to configure origin remote', {
        code: 'GIT_REMOTE_FAILED',
        statusCode: 500,
      });
    }

    const warnings: string[] = [];
    let pushed = false;
    if (input.push !== false) {
      const identity = await resolveCommitIdentity(userId, token);
      const committed = await ensureInitialCommit(projectPath, path.basename(projectPath), identity, true);
      if (committed) {
        const pushRes = await dependencies.runCommand(
          'git',
          ['push', '-u', 'origin', branch],
          { cwd: projectPath, env: buildGithubPushEnv(token), timeoutMs: 30_000 },
        );
        if (pushRes.code === 0) {
          pushed = true;
        } else {
          warnings.push(`Remote linked, but push failed: ${pushRes.stderr.trim() || 'git push failed'}`);
        }
      }
    }

    return {
      success: true,
      initialized,
      remoteUrl,
      htmlUrl,
      pushed,
      warnings,
    };
  }

  return {
    getDefaultWorkspaceDir,
    rememberDefaultWorkspaceDir,
    setDefaultWorkspaceDir,
    listUserRepos,
    scanLocalGitRepos,
    createProjectWithGit,
    linkProjectRemote,
  };
}

export type GithubReposService = ReturnType<typeof createGithubReposService>;
