import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';

import { AppError } from '@/shared/utils.js';

import { resolveToolExecutable, type InstallToolName } from './github-tools-install.service.js';
import type {
  DeviceLoginStartResult,
  DeviceLoginState,
  DeviceLoginStatusResult,
  GitIdentity,
  GithubAccount,
  GithubAuthSource,
  GithubStatus,
} from './github.types.js';

const DEVICE_CODE_PATTERN = /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/;
const DEVICE_URL_PATTERN = /(https:\/\/github\.com\/login\/device[^\s]*)/i;
const DEFAULT_DEVICE_URI = 'https://github.com/login/device';
const ACCOUNT_CACHE_TTL_MS = 60_000;
const DEVICE_CODE_WAIT_TIMEOUT_MS = 15_000;
const DEFAULT_DEVICE_EXPIRES_IN_SECONDS = 900;
const SESSION_RETENTION_MS = 20 * 60_000;

export type ExecResult = {
  code: number;
  stdout: string;
  stderr: string;
};

export type RunCommandFn = (
  command: string,
  args: string[],
  options?: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    input?: string;
    timeoutMs?: number;
  },
) => Promise<ExecResult>;

export type SpawnInteractiveFn = (
  command: string,
  args: string[],
  options?: {
    env?: NodeJS.ProcessEnv;
  },
) => Pick<ChildProcess, 'stdout' | 'stderr' | 'stdin' | 'on' | 'kill'>;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type GithubAuthDependencies = {
  runCommand: RunCommandFn;
  spawnInteractive: SpawnInteractiveFn;
  fetchImpl: FetchLike;
  platform: NodeJS.Platform;
  oauthClientId: () => string | null;
  getActiveSavedToken: (userId: number) => string | null;
  countSavedTokens: (userId: number) => number;
  saveGithubToken: (userId: number, name: string, token: string, description: string | null) => void;
  deactivateSavedTokens: (userId: number) => void;
  getDefaultWorkspaceDir: () => Promise<string>;
  applyGlobalGitIdentity: (userId: number, name: string, email: string) => Promise<void>;
  now: () => number;
};

type DeviceSession = {
  loginId: string;
  userId: number;
  method: 'gh' | 'oauth_device';
  userCode: string;
  verificationUri: string;
  status: DeviceLoginState;
  account: GithubAccount | null;
  error: string | null;
  expiresAt: number;
  cancel: () => void;
};

export function installHintForPlatform(platform: NodeJS.Platform): string {
  if (platform === 'darwin') return 'brew install gh';
  if (platform === 'win32') return 'winget install --id GitHub.cli';
  return 'sudo apt install gh';
}

export function noOpBrowserCommand(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'cmd /c rem' : 'true';
}

export function parseDeviceCodeOutput(text: string): { userCode: string; verificationUri: string } | null {
  const codeMatch = DEVICE_CODE_PATTERN.exec(text);
  if (!codeMatch) return null;
  const urlMatch = DEVICE_URL_PATTERN.exec(text);
  return {
    userCode: codeMatch[1],
    verificationUri: urlMatch ? urlMatch[1].replace(/[.,;)]+$/, '') : DEFAULT_DEVICE_URI,
  };
}

function githubApiHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'User-Agent': 'naru-app',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

function buildFallbackEmail(login: string, id?: number): string {
  return id ? `${id}+${login}@users.noreply.github.com` : `${login}@users.noreply.github.com`;
}

export function createGithubAuthService(dependencies: GithubAuthDependencies) {
  const sessions = new Map<string, DeviceSession>();
  let accountCache: { key: string; account: GithubAccount; fetchedAt: number } | null = null;

  function invalidateCache(): void {
    accountCache = null;
  }

  function pruneExpiredSessions(): void {
    const current = dependencies.now();
    for (const [id, session] of sessions.entries()) {
      if (session.status === 'pending' && current > session.expiresAt) {
        session.status = 'expired';
        session.error = 'Login code expired. Please try again.';
        session.cancel();
      }
      if (current > session.expiresAt + SESSION_RETENTION_MS) {
        sessions.delete(id);
      }
    }
  }

  async function resolveBinary(tool: InstallToolName): Promise<string | null> {
    return resolveToolExecutable(tool, {
      runCommand: dependencies.runCommand,
      platform: dependencies.platform,
    });
  }

  async function isCommandInstalled(command: InstallToolName): Promise<boolean> {
    return Boolean(await resolveBinary(command));
  }

  async function readGhToken(): Promise<string | null> {
    try {
      const ghBin = (await resolveBinary('gh')) ?? 'gh';
      const result = await dependencies.runCommand(ghBin, ['auth', 'token', '--hostname', 'github.com'], { timeoutMs: 5_000 });
      if (result.code === 0 && result.stdout.trim()) {
        return result.stdout.trim();
      }
    } catch {
      // gh missing or not logged in
    }
    return null;
  }

  async function readLocalGitIdentity(): Promise<GitIdentity> {
    const gitBin = (await resolveBinary('git')) ?? 'git';
    const readOne = async (key: string): Promise<string | null> => {
      try {
        const result = await dependencies.runCommand(gitBin, ['config', '--global', '--get', key], { timeoutMs: 3_000 });
        return result.code === 0 && result.stdout.trim() ? result.stdout.trim() : null;
      } catch {
        return null;
      }
    };
    const [name, email] = await Promise.all([readOne('user.name'), readOne('user.email')]);
    return { name, email };
  }

  async function fetchGithubAccount(token: string, useCache = true): Promise<GithubAccount | null> {
    const cacheKey = token.slice(0, 12) + ':' + token.length;
    if (useCache && accountCache && accountCache.key === cacheKey && dependencies.now() - accountCache.fetchedAt < ACCOUNT_CACHE_TTL_MS) {
      return accountCache.account;
    }

    const response = await dependencies.fetchImpl('https://api.github.com/user', {
      headers: githubApiHeaders(token),
    });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as {
      id?: number;
      login?: string;
      name?: string | null;
      email?: string | null;
      avatar_url?: string | null;
    };
    if (!payload.login) return null;

    let email = payload.email?.trim() || null;
    if (!email) {
      try {
        const emailsRes = await dependencies.fetchImpl('https://api.github.com/user/emails', {
          headers: githubApiHeaders(token),
        });
        if (emailsRes.ok) {
          const emails = (await emailsRes.json()) as Array<{ email?: string; primary?: boolean; verified?: boolean }>;
          const primary = emails.find((item) => item.primary && item.verified)
            ?? emails.find((item) => item.verified)
            ?? emails[0];
          if (primary?.email) email = primary.email;
        }
      } catch {
        // Optional scope — fall back to GitHub noreply address.
      }
    }

    const account: GithubAccount = {
      login: payload.login,
      name: payload.name?.trim() || null,
      email: email || buildFallbackEmail(payload.login, payload.id),
      avatarUrl: payload.avatar_url || null,
    };
    accountCache = { key: cacheKey, account, fetchedAt: dependencies.now() };
    return account;
  }

  async function resolveAuth(userId: number): Promise<{ token: string | null; source: GithubAuthSource }> {
    const ghToken = await readGhToken();
    if (ghToken) {
      return { token: ghToken, source: 'gh' };
    }
    const saved = dependencies.getActiveSavedToken(userId);
    if (saved) {
      return { token: saved, source: 'token' };
    }
    return { token: null, source: 'none' };
  }

  async function syncGitIdentityIfMissing(userId: number, account: GithubAccount | null): Promise<void> {
    if (!account) return;
    const current = await readLocalGitIdentity();
    if (current.name && current.email) return;
    const nextName = current.name || account.name || account.login;
    const nextEmail = current.email || account.email || buildFallbackEmail(account.login);
    try {
      await dependencies.applyGlobalGitIdentity(userId, nextName, nextEmail);
    } catch {
      // Best-effort auto-fill: never fail login if git is not installed yet.
    }
  }

  async function getStatus(userId: number): Promise<GithubStatus> {
    const [ghInstalled, gitInstalled, gitIdentity, defaultWorkspaceDir] = await Promise.all([
      isCommandInstalled('gh'),
      isCommandInstalled('git'),
      readLocalGitIdentity(),
      dependencies.getDefaultWorkspaceDir(),
    ]);

    const savedTokenCount = dependencies.countSavedTokens(userId);
    const { token, source } = await resolveAuth(userId);
    let account: GithubAccount | null = null;
    if (token) {
      try {
        account = await fetchGithubAccount(token);
      } catch {
        account = null;
      }
    }

    return {
      ghInstalled,
      gitInstalled,
      connected: Boolean(token && account),
      authSource: token && account ? source : 'none',
      account,
      gitIdentity,
      defaultWorkspaceDir,
      savedTokenCount,
      installHint: installHintForPlatform(dependencies.platform),
    };
  }

  async function startGhDeviceLogin(userId: number, ghBin: string): Promise<DeviceLoginStartResult> {
    const loginId = randomUUID();
    const browserCmd = noOpBrowserCommand(dependencies.platform);
    const child = dependencies.spawnInteractive(
      ghBin,
      ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'],
      {
        env: {
          ...process.env,
          GH_BROWSER: browserCmd,
          BROWSER: browserCmd,
          GH_NO_UPDATE_NOTIFIER: '1',
          NO_COLOR: '1',
          CLICOLOR: '0',
        },
      },
    );

    let buffer = '';
    let sentEnter = false;
    let settledCode = false;

    const session: DeviceSession = {
      loginId,
      userId,
      method: 'gh',
      userCode: '',
      verificationUri: DEFAULT_DEVICE_URI,
      status: 'pending',
      account: null,
      error: null,
      expiresAt: dependencies.now() + DEFAULT_DEVICE_EXPIRES_IN_SECONDS * 1000,
      cancel: () => {
        try {
          child.kill();
        } catch {
          // ignore
        }
      },
    };
    sessions.set(loginId, session);

    return new Promise<DeviceLoginStartResult>((resolve, reject) => {
      const codeTimer = setTimeout(() => {
        if (settledCode) return;
        settledCode = true;
        session.status = 'failed';
        session.error = 'Timed out waiting for GitHub login code.';
        session.cancel();
        reject(new AppError('Timed out waiting for GitHub login code', {
          code: 'GITHUB_DEVICE_TIMEOUT',
          statusCode: 504,
        }));
      }, DEVICE_CODE_WAIT_TIMEOUT_MS);

      const inspectOutput = (chunk: Buffer | string) => {
        buffer += chunk.toString();
        const parsed = parseDeviceCodeOutput(buffer);
        if (parsed && !settledCode) {
          settledCode = true;
          clearTimeout(codeTimer);
          session.userCode = parsed.userCode;
          session.verificationUri = parsed.verificationUri;
          if (!sentEnter) {
            sentEnter = true;
            try {
              child.stdin?.write('\n');
            } catch {
              // ignore
            }
          }
          resolve({
            supported: true,
            loginId,
            method: 'gh',
            userCode: parsed.userCode,
            verificationUri: parsed.verificationUri,
            expiresIn: DEFAULT_DEVICE_EXPIRES_IN_SECONDS,
          });
        } else if (!sentEnter && /press enter/i.test(buffer)) {
          sentEnter = true;
          try {
            child.stdin?.write('\n');
          } catch {
            // ignore
          }
        }
      };

      child.stdout?.on('data', inspectOutput);
      child.stderr?.on('data', inspectOutput);

      child.on('error', (error) => {
        if (!settledCode) {
          settledCode = true;
          clearTimeout(codeTimer);
          sessions.delete(loginId);
          reject(new AppError(`Failed to launch GitHub CLI: ${error.message}`, {
            code: 'GITHUB_CLI_LAUNCH_FAILED',
            statusCode: 500,
          }));
          return;
        }
        if (session.status === 'pending') {
          session.status = 'failed';
          session.error = error.message;
        }
      });

      child.on('close', (code) => {
        if (!settledCode) {
          settledCode = true;
          clearTimeout(codeTimer);
          sessions.delete(loginId);
          const clean = buffer.trim().slice(-240) || 'GitHub login exited before issuing a code.';
          reject(new AppError(clean, {
            code: 'GITHUB_DEVICE_START_FAILED',
            statusCode: 502,
          }));
          return;
        }

        if (session.status !== 'pending') return;

        if (code === 0) {
          void (async () => {
            try {
              await dependencies.runCommand(ghBin, ['auth', 'setup-git', '--hostname', 'github.com'], { timeoutMs: 8_000 }).catch(() => undefined);
              invalidateCache();
              const ghToken = await readGhToken();
              const account = ghToken ? await fetchGithubAccount(ghToken, false).catch(() => null) : null;
              await syncGitIdentityIfMissing(userId, account);
              session.account = account;
              session.status = 'completed';
            } catch (error) {
              session.status = 'completed';
              session.error = error instanceof Error ? error.message : null;
            }
          })();
        } else {
          session.status = 'failed';
          session.error = buffer.trim().slice(-240) || 'GitHub login was not completed.';
        }
      });
    });
  }

  async function startOAuthDeviceLogin(userId: number, clientId: string): Promise<DeviceLoginStartResult> {
    const response = await dependencies.fetchImpl('https://github.com/login/device/code', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId,
        scope: 'repo read:org read:user user:email',
      }),
    });
    if (!response.ok) {
      throw new AppError(`GitHub device login failed (HTTP ${response.status})`, {
        code: 'GITHUB_DEVICE_START_FAILED',
        statusCode: 502,
      });
    }
    const payload = (await response.json()) as {
      device_code?: string;
      user_code?: string;
      verification_uri?: string;
      expires_in?: number;
      interval?: number;
      error_description?: string;
    };
    if (!payload.device_code || !payload.user_code) {
      throw new AppError(payload.error_description || 'GitHub did not return a device code', {
        code: 'GITHUB_DEVICE_START_FAILED',
        statusCode: 502,
      });
    }

    const loginId = randomUUID();
    const expiresIn = payload.expires_in ?? DEFAULT_DEVICE_EXPIRES_IN_SECONDS;
    let pollIntervalMs = Math.max(5, payload.interval ?? 5) * 1000;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const session: DeviceSession = {
      loginId,
      userId,
      method: 'oauth_device',
      userCode: payload.user_code,
      verificationUri: payload.verification_uri || DEFAULT_DEVICE_URI,
      status: 'pending',
      account: null,
      error: null,
      expiresAt: dependencies.now() + expiresIn * 1000,
      cancel: () => {
        cancelled = true;
        if (timer) clearTimeout(timer);
      },
    };
    sessions.set(loginId, session);

    const pollOnce = async () => {
      if (cancelled || session.status !== 'pending') return;
      if (dependencies.now() > session.expiresAt) {
        session.status = 'expired';
        session.error = 'Login code expired. Please try again.';
        return;
      }
      try {
        const tokenRes = await dependencies.fetchImpl('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            client_id: clientId,
            device_code: payload.device_code,
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          }),
        });
        const tokenData = (await tokenRes.json()) as {
          access_token?: string;
          error?: string;
          error_description?: string;
        };
        if (tokenData.access_token) {
          invalidateCache();
          const account = await fetchGithubAccount(tokenData.access_token, false).catch(() => null);
          dependencies.saveGithubToken(
            userId,
            account ? `GitHub (@${account.login})` : 'GitHub',
            tokenData.access_token,
            'Connected via naru device login',
          );
          await syncGitIdentityIfMissing(userId, account);
          session.account = account;
          session.status = 'completed';
          return;
        }
        if (tokenData.error === 'slow_down') {
          pollIntervalMs += 5000;
        } else if (tokenData.error === 'expired_token') {
          session.status = 'expired';
          session.error = 'Login code expired. Please try again.';
          return;
        } else if (tokenData.error === 'access_denied') {
          session.status = 'cancelled';
          session.error = 'Login was cancelled in GitHub.';
          return;
        } else if (tokenData.error && tokenData.error !== 'authorization_pending') {
          session.status = 'failed';
          session.error = tokenData.error_description || tokenData.error;
          return;
        }
      } catch (error) {
        session.status = 'failed';
        session.error = error instanceof Error ? error.message : 'Network error during GitHub login';
        return;
      }
      if (!cancelled && session.status === 'pending') {
        timer = setTimeout(() => void pollOnce(), pollIntervalMs);
      }
    };

    timer = setTimeout(() => void pollOnce(), pollIntervalMs);

    return {
      supported: true,
      loginId,
      method: 'oauth_device',
      userCode: session.userCode,
      verificationUri: session.verificationUri,
      expiresIn,
    };
  }

  async function startDeviceLogin(userId: number): Promise<DeviceLoginStartResult> {
    pruneExpiredSessions();
    const ghBin = await resolveBinary('gh');
    if (ghBin) {
      return startGhDeviceLogin(userId, ghBin);
    }
    const clientId = dependencies.oauthClientId();
    if (clientId) {
      return startOAuthDeviceLogin(userId, clientId);
    }
    return {
      supported: false,
      reason: 'gh_not_installed',
      installHint: installHintForPlatform(dependencies.platform),
    };
  }

  function getDeviceLoginStatus(userId: number, loginId: string): DeviceLoginStatusResult {
    pruneExpiredSessions();
    const session = sessions.get(loginId);
    if (!session || session.userId !== userId) {
      throw new AppError('GitHub login session not found or expired', {
        code: 'GITHUB_LOGIN_NOT_FOUND',
        statusCode: 404,
      });
    }
    return {
      status: session.status,
      userCode: session.userCode,
      verificationUri: session.verificationUri,
      account: session.account,
      error: session.error,
    };
  }

  function cancelDeviceLogin(userId: number, loginId: string): { success: true } {
    const session = sessions.get(loginId);
    if (session && session.userId === userId) {
      if (session.status === 'pending') {
        session.status = 'cancelled';
      }
      session.cancel();
    }
    return { success: true };
  }

  async function connectWithToken(
    userId: number,
    rawToken: string,
    tokenName?: string | null,
  ): Promise<{ success: true; authSource: GithubAuthSource; account: GithubAccount }> {
    const token = rawToken.trim();
    if (!token) {
      throw new AppError('GitHub token is required', {
        code: 'GITHUB_TOKEN_REQUIRED',
        statusCode: 400,
      });
    }
    const account = await fetchGithubAccount(token, false);
    if (!account) {
      throw new AppError('Invalid GitHub token or insufficient permissions', {
        code: 'INVALID_GITHUB_TOKEN',
        statusCode: 401,
      });
    }

    let authSource: GithubAuthSource = 'token';
    const ghBin = await resolveBinary('gh');
    if (ghBin) {
      try {
        const loginRes = await dependencies.runCommand(
          ghBin,
          ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--with-token'],
          { input: `${token}\n`, timeoutMs: 10_000 },
        );
        if (loginRes.code === 0) {
          await dependencies.runCommand(ghBin, ['auth', 'setup-git', '--hostname', 'github.com'], { timeoutMs: 8_000 }).catch(() => undefined);
          authSource = 'gh';
        }
      } catch {
        // Fall back to storing the token in naru DB.
      }
    }

    if (authSource === 'token') {
      const label = tokenName?.trim() || `GitHub (@${account.login})`;
      dependencies.saveGithubToken(userId, label, token, 'Connected via naru');
    }

    invalidateCache();
    await syncGitIdentityIfMissing(userId, account);
    return { success: true, authSource, account };
  }

  async function logout(userId: number): Promise<{ success: true }> {
    const { source } = await resolveAuth(userId);
    if (source === 'gh') {
      try {
        await dependencies.runCommand('gh', ['auth', 'logout', '--hostname', 'github.com'], { input: 'Y\n', timeoutMs: 8_000 });
      } catch {
        // ignore if already logged out
      }
    }
    dependencies.deactivateSavedTokens(userId);
    invalidateCache();
    return { success: true };
  }

  return {
    getStatus,
    startDeviceLogin,
    getDeviceLoginStatus,
    cancelDeviceLogin,
    connectWithToken,
    logout,
    resolveAuth,
    fetchGithubAccount,
    readLocalGitIdentity,
    invalidateCache,
  };
}

export type GithubAuthService = ReturnType<typeof createGithubAuthService>;
