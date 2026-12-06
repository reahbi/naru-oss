import type { IncomingHttpHeaders } from 'node:http';

import { AppError } from '@/shared/utils.js';

import {
  LOCK_POLICY_CONFIG_KEY,
  NO_PASSWORD_HASH,
  SERVER_BOOT_ID,
  hasRealPasswordHash,
  isDirectLocalhostRequest,
  isLockMode,
  normalizeIdleMinutes,
  readLockPolicy,
  serializeLockPolicy,
} from './lock-policy.js';
import type { LockPolicy } from './lock-policy.js';

type AuthUser = {
  id: number | bigint;
  username: string;
};

type AuthLoginUser = AuthUser & { password_hash: string };

type AuthDependencies = {
  users: {
    hasUsers(): boolean;
    createUser(username: string, passwordHash: string): AuthUser;
    getUserByUsername(username: string): AuthLoginUser | undefined;
    getFirstUserWithPassword?: () => AuthLoginUser | undefined;
    updatePasswordHash?: (userId: number, passwordHash: string) => void;
    updateLastLogin(userId: number): void;
  };
  config?: {
    get(key: string): string | null;
    set(key: string, value: string): void;
  };
  transaction: {
    begin(): void;
    commit(): void;
    rollback(): void;
  };
  hashPassword(password: string): Promise<string>;
  comparePassword(password: string, passwordHash: string): Promise<boolean>;
  generateToken(user: AuthUser): string;
  bootId?: string;
  secretaryEnabled?: boolean;
};

function numericUserId(userId: number | bigint): number {
  return Number(userId);
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === 'SQLITE_CONSTRAINT_UNIQUE';
}

const MIN_LOCK_PASSWORD_LENGTH = 4;

/**
 * Creates the Auth application service around explicit persistence, crypto,
 * transaction, and token dependencies.
 */
export function createAuthService(dependencies: AuthDependencies) {
  const bootId = dependencies.bootId ?? SERVER_BOOT_ID;

  function currentPolicy(): LockPolicy {
    const firstUser = dependencies.users.getFirstUserWithPassword?.();
    const raw = dependencies.config?.get(LOCK_POLICY_CONFIG_KEY);
    return readLockPolicy(raw, firstUser?.password_hash);
  }

  function savePolicy(policy: LockPolicy): void {
    dependencies.config?.set(LOCK_POLICY_CONFIG_KEY, serializeLockPolicy(policy));
  }

  return {
    getStatus(headers?: IncomingHttpHeaders) {
      const policy = currentPolicy();
      const isDirectLocal = isDirectLocalhostRequest(headers);
      return {
        needsSetup: !dependencies.users.hasUsers(),
        isAuthenticated: false,
        lockMode: policy.mode,
        idleMinutes: policy.idleMinutes,
        allowTailscaleBypass: policy.allowTailscaleBypass,
        hasPassword: policy.hasPassword,
        bootId,
        canLocalAutoLogin: isDirectLocal && !policy.hasPassword && policy.mode === 'none',
        passwordOnly: true,
        secretaryEnabled: dependencies.secretaryEnabled ?? true,
      };
    },

    localAutoLogin(headers?: IncomingHttpHeaders) {
      if (!isDirectLocalhostRequest(headers)) {
        throw new AppError('Local automatic sign-in is only allowed directly from this computer.', {
          code: 'AUTH_LOCAL_ONLY',
          statusCode: 403,
        });
      }

      const policy = currentPolicy();
      if (policy.hasPassword || policy.mode !== 'none') {
        throw new AppError('Password lock is enabled on this computer.', {
          code: 'AUTH_LOCK_ENABLED',
          statusCode: 403,
        });
      }

      dependencies.transaction.begin();
      try {
        let user: AuthUser | undefined = dependencies.users.getFirstUserWithPassword?.();
        if (!user) {
          if (dependencies.users.hasUsers()) {
            throw new AppError('User already exists. This is a single-user system.', {
              code: 'AUTH_USER_ALREADY_CONFIGURED',
              statusCode: 403,
            });
          }
          user = dependencies.users.createUser('local', NO_PASSWORD_HASH);
          savePolicy({
            mode: 'none',
            idleMinutes: 30,
            allowTailscaleBypass: true,
            hasPassword: false,
          });
        }
        const token = dependencies.generateToken(user);
        dependencies.transaction.commit();
        dependencies.users.updateLastLogin(numericUserId(user.id));

        return {
          success: true,
          user: { id: user.id, username: user.username },
          token,
          bootId,
        };
      } catch (error) {
        dependencies.transaction.rollback();
        throw error;
      }
    },

    async register(usernameInput: unknown, passwordInput: unknown) {
      const username = typeof usernameInput === 'string' ? usernameInput : '';
      const password = typeof passwordInput === 'string' ? passwordInput : '';

      if (!username || !password) {
        throw new AppError('Username and password are required', {
          code: 'AUTH_CREDENTIALS_REQUIRED',
          statusCode: 400,
        });
      }
      if (username.length < 3 || password.length < 6) {
        throw new AppError(
          'Username must be at least 3 characters, password at least 6 characters',
          { code: 'AUTH_CREDENTIALS_TOO_SHORT', statusCode: 400 },
        );
      }

      dependencies.transaction.begin();
      try {
        if (dependencies.users.hasUsers()) {
          throw new AppError('User already exists. This is a single-user system.', {
            code: 'AUTH_USER_ALREADY_CONFIGURED',
            statusCode: 403,
          });
        }

        const passwordHash = await dependencies.hashPassword(password);
        const user = dependencies.users.createUser(username, passwordHash);
        savePolicy({
          mode: 'manual',
          idleMinutes: 30,
          allowTailscaleBypass: true,
          hasPassword: true,
        });
        const token = dependencies.generateToken(user);
        dependencies.transaction.commit();
        dependencies.users.updateLastLogin(numericUserId(user.id));

        return {
          success: true,
          user: { id: user.id, username: user.username },
          token,
          bootId,
        };
      } catch (error) {
        dependencies.transaction.rollback();
        if (isUniqueConstraintError(error)) {
          throw new AppError('Username already exists', {
            code: 'AUTH_USERNAME_CONFLICT',
            statusCode: 409,
          });
        }
        throw error;
      }
    },

    async login(usernameInput: unknown, passwordInput: unknown) {
      const username = typeof usernameInput === 'string' ? usernameInput : '';
      const password = typeof passwordInput === 'string' ? passwordInput : '';
      if (!username || !password) {
        throw new AppError('Username and password are required', {
          code: 'AUTH_CREDENTIALS_REQUIRED',
          statusCode: 400,
        });
      }

      const user = dependencies.users.getUserByUsername(username);
      const validPassword = user && hasRealPasswordHash(user.password_hash)
        ? await dependencies.comparePassword(password, user.password_hash)
        : false;
      if (!user || !validPassword) {
        throw new AppError('Invalid username or password', {
          code: 'AUTH_INVALID_CREDENTIALS',
          statusCode: 401,
        });
      }

      dependencies.users.updateLastLogin(numericUserId(user.id));
      return {
        success: true,
        user: { id: user.id, username: user.username },
        token: dependencies.generateToken(user),
        bootId,
      };
    },

    async unlock(passwordInput: unknown) {
      const password = typeof passwordInput === 'string' ? passwordInput : '';
      if (!password) {
        throw new AppError('Password is required', {
          code: 'AUTH_CREDENTIALS_REQUIRED',
          statusCode: 400,
        });
      }

      const user = dependencies.users.getFirstUserWithPassword?.();
      const validPassword = user && hasRealPasswordHash(user.password_hash)
        ? await dependencies.comparePassword(password, user.password_hash)
        : false;
      if (!user || !validPassword) {
        throw new AppError('Invalid password', {
          code: 'AUTH_INVALID_CREDENTIALS',
          statusCode: 401,
        });
      }

      dependencies.users.updateLastLogin(numericUserId(user.id));
      return {
        success: true,
        user: { id: user.id, username: user.username },
        token: dependencies.generateToken(user),
        bootId,
      };
    },

    getLockSettings() {
      return {
        ...currentPolicy(),
        bootId,
      };
    },

    async updateLockSettings(input: {
      mode?: unknown;
      idleMinutes?: unknown;
      allowTailscaleBypass?: unknown;
      currentPassword?: unknown;
      newPassword?: unknown;
    }) {
      const user = dependencies.users.getFirstUserWithPassword?.();
      if (!user || !dependencies.users.updatePasswordHash) {
        throw new AppError('Account is not initialized yet.', {
          code: 'AUTH_NOT_SET_UP',
          statusCode: 409,
        });
      }

      const existing = currentPolicy();
      const mode = input.mode === undefined ? existing.mode : input.mode;
      if (!isLockMode(mode)) {
        throw new AppError('Invalid lock mode', {
          code: 'AUTH_INVALID_LOCK_MODE',
          statusCode: 400,
        });
      }

      const idleMinutes = input.idleMinutes === undefined
        ? existing.idleMinutes
        : normalizeIdleMinutes(input.idleMinutes);
      const allowTailscaleBypass = typeof input.allowTailscaleBypass === 'boolean'
        ? input.allowTailscaleBypass
        : existing.allowTailscaleBypass;

      const currentPassword = typeof input.currentPassword === 'string' ? input.currentPassword : '';
      const newPassword = typeof input.newPassword === 'string' ? input.newPassword : '';

      const turningOff = existing.hasPassword && mode === 'none';
      const changingPassword = existing.hasPassword && newPassword.length > 0;
      const relaxingTailscale = existing.hasPassword && !existing.allowTailscaleBypass && allowTailscaleBypass;

      if (turningOff || changingPassword || relaxingTailscale) {
        if (!currentPassword) {
          throw new AppError('Current password is required', {
            code: 'AUTH_CURRENT_PASSWORD_REQUIRED',
            statusCode: 400,
          });
        }
        const ok = await dependencies.comparePassword(currentPassword, user.password_hash);
        if (!ok) {
          throw new AppError('Current password is incorrect', {
            code: 'AUTH_INVALID_CREDENTIALS',
            statusCode: 401,
          });
        }
      }

      if (mode !== 'none' && !existing.hasPassword && !newPassword) {
        throw new AppError('Please enter a password to turn on lock.', {
          code: 'AUTH_PASSWORD_REQUIRED',
          statusCode: 400,
        });
      }

      if (newPassword.length > 0 && newPassword.length < MIN_LOCK_PASSWORD_LENGTH) {
        throw new AppError(`Password must be at least ${MIN_LOCK_PASSWORD_LENGTH} characters.`, {
          code: 'AUTH_CREDENTIALS_TOO_SHORT',
          statusCode: 400,
        });
      }

      let nextHasPassword = existing.hasPassword;
      if (mode === 'none') {
        dependencies.users.updatePasswordHash(numericUserId(user.id), NO_PASSWORD_HASH);
        nextHasPassword = false;
      } else if (newPassword.length > 0) {
        const nextHash = await dependencies.hashPassword(newPassword);
        dependencies.users.updatePasswordHash(numericUserId(user.id), nextHash);
        nextHasPassword = true;
      }

      const nextPolicy: LockPolicy = {
        mode,
        idleMinutes,
        allowTailscaleBypass: mode === 'none' ? true : allowTailscaleBypass,
        hasPassword: nextHasPassword,
      };
      savePolicy(nextPolicy);

      return {
        success: true,
        ...nextPolicy,
        bootId,
      };
    },

    getCurrentUser(user: unknown) {
      return { user };
    },

    refreshSession(user: unknown) {
      if (
        typeof user !== 'object'
        || user === null
        || !('id' in user)
        || !('username' in user)
        || (typeof user.id !== 'number' && typeof user.id !== 'bigint')
        || typeof user.username !== 'string'
      ) {
        throw new AppError('Authenticated user is required', {
          code: 'AUTH_USER_REQUIRED',
          statusCode: 401,
        });
      }

      return { token: dependencies.generateToken(user as AuthUser) };
    },

    logout() {
      return { success: true, message: 'Logged out successfully' };
    },
  };
}
