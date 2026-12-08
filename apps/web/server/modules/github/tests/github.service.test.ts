import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import spawn from 'cross-spawn';

import {
  createGithubAuthService,
  createGithubReposService,
  createGithubToolsInstaller,
  normalizeGithubRepoSlug,
  parseDeviceCodeOutput,
  type ExecResult,
  type RunCommandFn,
} from '@/modules/github/index.js';
import { AppError } from '@/shared/utils.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createMockInteractiveChild() {
  const emitter = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    stdin: PassThrough;
    killed: boolean;
    kill: () => boolean;
  };
  emitter.stdout = new PassThrough();
  emitter.stderr = new PassThrough();
  emitter.stdin = new PassThrough();
  emitter.killed = false;
  emitter.kill = () => {
    emitter.killed = true;
    emitter.emit('close', null);
    return true;
  };
  return emitter;
}

const realRunCommand: RunCommandFn = (command, args, options = {}) => new Promise<ExecResult>((resolve, reject) => {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (d) => { stdout += d.toString(); });
  child.stderr?.on('data', (d) => { stderr += d.toString(); });
  child.on('error', reject);
  child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  child.stdin?.end(options.input ?? '');
});

const realFs = {
  access: (p: string) => fs.access(p),
  stat: (p: string) => fs.stat(p),
  readdir: async (p: string) => (await fs.readdir(p, { withFileTypes: true })).map((e) => ({ name: e.name, isDirectory: () => e.isDirectory() })),
  readTextFile: (p: string) => fs.readFile(p, 'utf8'),
  writeTextFile: (p: string, c: string) => fs.writeFile(p, c, 'utf8'),
  mkdir: async (p: string) => { await fs.mkdir(p, { recursive: true }); },
  rm: async (p: string) => { await fs.rm(p, { recursive: true, force: true }); },
  realpath: (p: string) => fs.realpath(p),
};

test('parseDeviceCodeOutput extracts one-time code and device URL', () => {
  const parsed = parseDeviceCodeOutput(
    '! First copy your one-time code: AB12-CD34\nPress Enter to open https://github.com/login/device in your browser...',
  );
  assert.deepEqual(parsed, {
    userCode: 'AB12-CD34',
    verificationUri: 'https://github.com/login/device',
  });
  assert.equal(parseDeviceCodeOutput('waiting for login...'), null);
});

test('normalizeGithubRepoSlug normalizes HTTPS and SSH GitHub URLs', () => {
  assert.equal(normalizeGithubRepoSlug('https://github.com/Acme/Naru.git'), 'acme/naru');
  assert.equal(normalizeGithubRepoSlug('git@github.com:Acme/Naru.git'), 'acme/naru');
  assert.equal(normalizeGithubRepoSlug('ssh://git@github.com/Acme/Naru/'), 'acme/naru');
  assert.equal(normalizeGithubRepoSlug('https://gitlab.com/acme/naru.git'), null);
});

test('getStatus prefers gh auth over saved token and falls back when gh is logged out', async () => {
  let ghTokenValue = 'gho_from_cli';
  let savedToken: string | null = 'ghp_from_db';

  const auth = createGithubAuthService({
    runCommand: async (cmd, args) => {
      if (cmd === 'gh' && args[0] === '--version') return { code: 0, stdout: 'gh version 2.60', stderr: '' };
      if (cmd === 'git' && args[0] === '--version') return { code: 0, stdout: 'git version 2.45', stderr: '' };
      if (cmd === 'gh' && args[0] === 'auth' && args[1] === 'token') {
        return ghTokenValue ? { code: 0, stdout: `${ghTokenValue}\n`, stderr: '' } : { code: 1, stdout: '', stderr: 'not logged in' };
      }
      if (cmd === 'git' && args.includes('user.name')) return { code: 0, stdout: 'Acme\n', stderr: '' };
      if (cmd === 'git' && args.includes('user.email')) return { code: 0, stdout: 'acme@example.com\n', stderr: '' };
      return { code: 1, stdout: '', stderr: '' };
    },
    spawnInteractive: () => { throw new Error('unused'); },
    fetchImpl: async (url, init) => {
      const authHeader = (init?.headers as Record<string, string>)?.Authorization ?? '';
      if (url.endsWith('/user')) {
        if (authHeader.includes('gho_from_cli')) {
          return jsonResponse({ id: 7, login: 'cli-user', name: 'CLI User', email: null, avatar_url: 'https://img/1' });
        }
        return jsonResponse({ id: 9, login: 'token-user', name: 'Token User', email: 'tok@example.com', avatar_url: null });
      }
      return jsonResponse([], 404);
    },
    platform: 'darwin',
    oauthClientId: () => null,
    getActiveSavedToken: () => savedToken,
    countSavedTokens: () => (savedToken ? 1 : 0),
    saveGithubToken: () => undefined,
    deactivateSavedTokens: () => { savedToken = null; },
    getDefaultWorkspaceDir: async () => '/Users/me/Documents',
    applyGlobalGitIdentity: async () => undefined,
    now: () => 1000,
  });

  const s1 = await auth.getStatus(1);
  assert.equal(s1.connected, true);
  assert.equal(s1.authSource, 'gh');
  assert.equal(s1.account?.login, 'cli-user');
  assert.equal(s1.account?.email, '7+cli-user@users.noreply.github.com');

  ghTokenValue = '';
  const s2 = await auth.getStatus(1);
  assert.equal(s2.connected, true);
  assert.equal(s2.authSource, 'token');
  assert.equal(s2.account?.login, 'token-user');

  savedToken = null;
  const s3 = await auth.getStatus(1);
  assert.equal(s3.connected, false);
  assert.equal(s3.authSource, 'none');
});

test('startDeviceLogin uses gh auth login, sends newline, runs setup-git and auto-fills git identity', async () => {
  const child = createMockInteractiveChild();
  let setupGitCalled = false;
  let loggedIn = false;
  let appliedIdentity: { name: string; email: string } | null = null;
  let stdinReceived = '';
  child.stdin.on('data', (chunk) => { stdinReceived += chunk.toString(); });

  const auth = createGithubAuthService({
    runCommand: async (cmd, args) => {
      if (cmd === 'gh' && args[0] === '--version') return { code: 0, stdout: 'gh 2.60', stderr: '' };
      if (cmd === 'gh' && args[0] === 'auth' && args[1] === 'setup-git') {
        setupGitCalled = true;
        return { code: 0, stdout: '', stderr: '' };
      }
      if (cmd === 'gh' && args[0] === 'auth' && args[1] === 'token') {
        return loggedIn ? { code: 0, stdout: 'gho_fresh\n', stderr: '' } : { code: 1, stdout: '', stderr: '' };
      }
      return { code: 1, stdout: '', stderr: '' };
    },
    spawnInteractive: () => {
      setTimeout(() => {
        child.stderr.write('! First copy your one-time code: WXYZ-5678\nPress Enter to open https://github.com/login/device in your browser...\n');
      }, 10);
      return child as never;
    },
    fetchImpl: async (url) => {
      if (url.endsWith('/user')) {
        return jsonResponse({ id: 42, login: 'octo', name: 'Octo', email: 'octo@example.com', avatar_url: null });
      }
      return jsonResponse([], 404);
    },
    platform: 'darwin',
    oauthClientId: () => null,
    getActiveSavedToken: () => null,
    countSavedTokens: () => 0,
    saveGithubToken: () => undefined,
    deactivateSavedTokens: () => undefined,
    getDefaultWorkspaceDir: async () => '/tmp',
    applyGlobalGitIdentity: async (_u, name, email) => { appliedIdentity = { name, email }; },
    now: () => Date.now(),
  });

  const started = await auth.startDeviceLogin(1);
  assert.equal(started.supported, true);
  if (!started.supported) return;
  assert.equal(started.userCode, 'WXYZ-5678');
  assert.equal(started.verificationUri, 'https://github.com/login/device');
  assert.ok(stdinReceived.includes('\n'));

  assert.equal(auth.getDeviceLoginStatus(1, started.loginId).status, 'pending');

  loggedIn = true;
  child.emit('close', 0);
  await new Promise((resolve) => setTimeout(resolve, 30));

  const done = auth.getDeviceLoginStatus(1, started.loginId);
  assert.equal(done.status, 'completed');
  assert.equal(done.account?.login, 'octo');
  assert.equal(setupGitCalled, true);
  assert.deepEqual(appliedIdentity, { name: 'Octo', email: 'octo@example.com' });
});

test('startDeviceLogin returns gh_not_installed when gh and OAuth client id are absent', async () => {
  const auth = createGithubAuthService({
    runCommand: async () => ({ code: 1, stdout: '', stderr: 'not found' }),
    spawnInteractive: () => { throw new Error('unused'); },
    fetchImpl: async () => jsonResponse({}),
    platform: 'win32',
    oauthClientId: () => null,
    getActiveSavedToken: () => null,
    countSavedTokens: () => 0,
    saveGithubToken: () => undefined,
    deactivateSavedTokens: () => undefined,
    getDefaultWorkspaceDir: async () => 'C:\\Users\\me\\Documents',
    applyGlobalGitIdentity: async () => undefined,
    now: () => 1000,
  });

  const res = await auth.startDeviceLogin(1);
  assert.equal(res.supported, false);
  if (res.supported) return;
  assert.equal(res.reason, 'gh_not_installed');
  assert.match(res.installHint, /winget/);
});

test('scanLocalGitRepos, listUserRepos matching, createProjectWithGit and linkProjectRemote work end-to-end on real temp git dirs', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-github-test-'));
  try {
    const docsDir = path.join(root, 'Documents');
    const registeredRepoDir = path.join(docsDir, 'already-added');
    const unregisteredRepoDir = path.join(docsDir, 'local-unregistered');
    const plainProjectDir = path.join(docsDir, 'plain-folder');
    await fs.mkdir(registeredRepoDir, { recursive: true });
    await fs.mkdir(unregisteredRepoDir, { recursive: true });
    await fs.mkdir(plainProjectDir, { recursive: true });

    // Initialize two real git repos with remotes
    for (const [dir, slug] of [
      [registeredRepoDir, 'octo/already-added'],
      [unregisteredRepoDir, 'octo/local-unregistered'],
    ] as const) {
      await realRunCommand('git', ['init', '-b', 'main'], { cwd: dir });
      await realRunCommand('git', ['remote', 'add', 'origin', `https://github.com/${slug}.git`], { cwd: dir });
    }

    const config = new Map<string, string>();
    const registered: Array<{ projectId: string; path: string }> = [
      { projectId: 'proj-added', path: registeredRepoDir },
      { projectId: 'proj-plain', path: plainProjectDir },
    ];
    let createdRemoteRequests: Array<{ name: string; private: boolean }> = [];

    const mockAuth = createGithubAuthService({
      runCommand: async (cmd, args) => {
        if (cmd === 'gh' && args[0] === '--version') return { code: 0, stdout: 'gh 2.60', stderr: '' };
        if (cmd === 'gh' && args[0] === 'auth' && args[1] === 'token') return { code: 0, stdout: 'gho_valid\n', stderr: '' };
        return { code: 1, stdout: '', stderr: '' };
      },
      spawnInteractive: () => { throw new Error('unused'); },
      fetchImpl: async (url) => {
        if (url.endsWith('/user')) {
          return jsonResponse({ id: 1, login: 'octo', name: 'Octo', email: 'octo@example.com', avatar_url: null });
        }
        return jsonResponse([], 404);
      },
      platform: 'darwin',
      oauthClientId: () => null,
      getActiveSavedToken: () => null,
      countSavedTokens: () => 0,
      saveGithubToken: () => undefined,
      deactivateSavedTokens: () => undefined,
      getDefaultWorkspaceDir: async () => docsDir,
      applyGlobalGitIdentity: async () => undefined,
      now: () => Date.now(),
    });

    const reposService = createGithubReposService({
      auth: mockAuth,
      runCommand: async (cmd, args, options) => {
        // Intercept only `git push` so the test never hits real network.
        if (cmd === 'git' && args[0] === 'push') {
          return { code: 0, stdout: 'pushed', stderr: '' };
        }
        return realRunCommand(cmd, args, options);
      },
      fetchImpl: async (url, init) => {
        if (url.includes('/user/repos') && (!init?.method || init.method === 'GET')) {
          return jsonResponse([
            {
              full_name: 'octo/already-added',
              name: 'already-added',
              owner: { login: 'octo' },
              private: true,
              description: 'registered',
              clone_url: 'https://github.com/octo/already-added.git',
              html_url: 'https://github.com/octo/already-added',
              default_branch: 'main',
              pushed_at: '2026-12-07T00:00:00Z',
            },
            {
              full_name: 'octo/local-unregistered',
              name: 'local-unregistered',
              owner: { login: 'octo' },
              private: false,
              description: 'on disk',
              clone_url: 'https://github.com/octo/local-unregistered.git',
              html_url: 'https://github.com/octo/local-unregistered',
              default_branch: 'main',
              pushed_at: '2026-12-06T00:00:00Z',
            },
            {
              full_name: 'octo/cloud-only',
              name: 'cloud-only',
              owner: { login: 'octo' },
              private: true,
              description: 'not cloned yet',
              clone_url: 'https://github.com/octo/cloud-only.git',
              html_url: 'https://github.com/octo/cloud-only',
              default_branch: 'main',
              pushed_at: '2026-12-05T00:00:00Z',
            },
          ]);
        }
        if (url.endsWith('/user/repos') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { name: string; private: boolean };
          if (body.name === 'dup-repo') {
            return jsonResponse({ message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] }, 422);
          }
          createdRemoteRequests.push(body);
          return jsonResponse({
            full_name: `octo/${body.name}`,
            clone_url: `https://github.com/octo/${body.name}.git`,
            html_url: `https://github.com/octo/${body.name}`,
          }, 201);
        }
        return jsonResponse({}, 404);
      },
      fs: realFs,
      workspaceRoot: root,
      validatePath: async (p) => ({ valid: true, resolvedPath: path.resolve(p) }),
      listRegisteredProjects: () => registered,
      getProjectPathById: (id) => registered.find((p) => p.projectId === id)?.path ?? null,
      registerProject: async (projectPath) => {
        const entry = { projectId: `proj-${path.basename(projectPath)}`, path: projectPath };
        registered.push(entry);
        return { project: { projectId: entry.projectId, path: projectPath, displayName: path.basename(projectPath) } };
      },
      watchProject: () => undefined,
      getConfig: (key) => config.get(key) ?? null,
      setConfig: (key, value) => { config.set(key, value); },
    });

    // 1) Local scan finds only unregistered git repo (realpath-normalized on macOS /var -> /private/var)
    const localScan = await reposService.scanLocalGitRepos();
    assert.equal(localScan.repos.length, 1);
    assert.equal(localScan.repos[0].name, 'local-unregistered');
    assert.equal(localScan.repos[0].remoteName, 'octo/local-unregistered');
    assert.equal(localScan.repos[0].branch, 'main');

    // 2) listUserRepos matches registered, localFolder, and cloud-only
    const repoList = await reposService.listUserRepos(1);
    assert.equal(repoList.connected, true);
    assert.equal(repoList.repos.length, 3);
    assert.equal(repoList.repos[0].localProject?.projectId, 'proj-added');
    assert.ok(repoList.repos[1].localFolder?.endsWith('local-unregistered'));
    assert.equal(repoList.repos[2].localProject, null);
    assert.equal(repoList.repos[2].localFolder, null);

    // 3) Duplicate remote repo fails with 409 and leaves no local folder behind
    await assert.rejects(
      () => reposService.createProjectWithGit(1, {
        parentPath: docsDir,
        name: 'dup-repo',
        gitInit: true,
        createRemote: true,
        visibility: 'private',
      }),
      (err: unknown) => err instanceof AppError && err.statusCode === 409,
    );
    await assert.rejects(() => fs.access(path.join(docsDir, 'dup-repo')));

    // 4) createProjectWithGit creates folder, git repo, README initial commit, remote, push, and remembers workspace dir
    const created = await reposService.createProjectWithGit(1, {
      parentPath: docsDir,
      name: 'brand-new',
      gitInit: true,
      createRemote: true,
      visibility: 'private',
    });
    assert.equal(created.git.initialized, true);
    assert.equal(created.git.remoteUrl, 'https://github.com/octo/brand-new.git');
    assert.equal(created.git.pushed, true);
    assert.equal(createdRemoteRequests.length, 1);
    assert.equal(createdRemoteRequests[0].private, true);
    const originCheck = await realRunCommand('git', ['remote', 'get-url', 'origin'], { cwd: path.join(docsDir, 'brand-new') });
    assert.equal(originCheck.stdout.trim(), 'https://github.com/octo/brand-new.git');
    assert.equal(config.get('naru_default_workspace_dir'), path.resolve(docsDir));

    // 5) linkProjectRemote initializes a plain registered project and connects a new GitHub repo
    const linked = await reposService.linkProjectRemote(1, {
      projectId: 'proj-plain',
      mode: 'create',
      repoName: 'plain-remote',
      visibility: 'public',
      push: true,
    });
    assert.equal(linked.initialized, true);
    assert.equal(linked.remoteUrl, 'https://github.com/octo/plain-remote.git');
    assert.equal(linked.pushed, true);

    // Second link without overwrite rejects with 409
    await assert.rejects(
      () => reposService.linkProjectRemote(1, {
        projectId: 'proj-plain',
        mode: 'existing',
        remoteUrl: 'https://github.com/octo/other.git',
      }),
      (err: unknown) => err instanceof AppError && err.statusCode === 409,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('createGithubToolsInstaller installs missing git and gh in one shot via winget and updates status', async () => {
  let gitInstalled = false;
  let ghInstalled = false;
  let invalidated = false;
  const ranCommands: string[] = [];

  const installer = createGithubToolsInstaller({
    runCommand: async (cmd, args) => {
      ranCommands.push(`${cmd} ${args.join(' ')}`);
      if (cmd === 'winget' && args[0] === '--version') return { code: 0, stdout: 'v1.8', stderr: '' };
      if (cmd === 'winget' && args.includes('Git.Git')) {
        gitInstalled = true;
        return { code: 0, stdout: 'Successfully installed Git', stderr: '' };
      }
      if (cmd === 'winget' && args.includes('GitHub.cli')) {
        ghInstalled = true;
        return { code: 0, stdout: 'Successfully installed GitHub CLI', stderr: '' };
      }
      if ((cmd === 'git' || cmd.endsWith('git.exe')) && args[0] === '--version') {
        return gitInstalled ? { code: 0, stdout: 'git 2.46', stderr: '' } : { code: 1, stdout: '', stderr: '' };
      }
      if ((cmd === 'gh' || cmd.endsWith('gh.exe')) && args[0] === '--version') {
        return ghInstalled ? { code: 0, stdout: 'gh 2.60', stderr: '' } : { code: 1, stdout: '', stderr: '' };
      }
      return { code: 1, stdout: '', stderr: '' };
    },
    platform: 'win32',
    env: { ProgramFiles: 'C:\\Program Files' },
    fileExists: async () => false,
    onInstalled: () => { invalidated = true; },
    now: () => Date.now(),
  });

  const started = await installer.startInstall(['git', 'gh']);
  assert.equal(started.status, 'running');
  await new Promise((resolve) => setTimeout(resolve, 30));

  const done = installer.getInstallStatus(started.jobId);
  assert.equal(done.status, 'completed');
  assert.equal(done.gitInstalled, true);
  assert.equal(done.ghInstalled, true);
  assert.deepEqual(done.installedTools, ['git', 'gh']);
  assert.equal(invalidated, true);
  assert.ok(ranCommands.some((c) => c.includes('Git.Git')));
  assert.ok(ranCommands.some((c) => c.includes('GitHub.cli')));
});
