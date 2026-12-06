import assert from 'node:assert/strict';
import test from 'node:test';

import { AppError } from '@/shared/utils.js';

import { createAuthService } from '../auth.service.js';

type AuthDependencies = Parameters<typeof createAuthService>[0];

function createDependencies(overrides: Partial<AuthDependencies> = {}): AuthDependencies {
  return {
    users: {
      hasUsers: () => false,
      createUser: (username, passwordHash) => ({ id: 1, username, password_hash: passwordHash }),
      getUserByUsername: () => undefined,
      updateLastLogin: () => undefined,
    },
    transaction: {
      begin: () => undefined,
      commit: () => undefined,
      rollback: () => undefined,
    },
    hashPassword: async () => 'hashed-password',
    comparePassword: async () => false,
    generateToken: () => 'signed-token',
    ...overrides,
  };
}

test('register hashes credentials and commits through injected dependencies', async () => {
  const operations: string[] = [];
  const service = createAuthService(createDependencies({
    transaction: {
      begin: () => operations.push('begin'),
      commit: () => operations.push('commit'),
      rollback: () => operations.push('rollback'),
    },
    hashPassword: async (password) => {
      operations.push(`hash:${password}`);
      return 'hash';
    },
    users: {
      hasUsers: () => false,
      createUser: (username, passwordHash) => {
        operations.push(`create:${username}:${passwordHash}`);
        return { id: 1, username, password_hash: passwordHash };
      },
      getUserByUsername: () => undefined,
      updateLastLogin: (userId) => operations.push(`login:${userId}`),
    },
  }));

  const result = await service.register('alice', 'secret12');

  assert.equal(result.token, 'signed-token');
  assert.deepEqual(operations, ['begin', 'hash:secret12', 'create:alice:hash', 'commit', 'login:1']);
});

test('login rejects an invalid password without issuing a token', async () => {
  let tokenIssued = false;
  const service = createAuthService(createDependencies({
    users: {
      hasUsers: () => true,
      createUser: () => { throw new Error('unused'); },
      getUserByUsername: () => ({ id: 1, username: 'alice', password_hash: 'hash' }),
      updateLastLogin: () => undefined,
    },
    comparePassword: async () => false,
    generateToken: () => {
      tokenIssued = true;
      return 'token';
    },
  }));

  await assert.rejects(
    service.login('alice', 'wrong-password'),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_INVALID_CREDENTIALS',
  );
  assert.equal(tokenIssued, false);
});

test('refreshSession issues a replacement token for the authenticated user', () => {
  let tokenUser: { id: number | bigint; username: string } | undefined;
  const service = createAuthService(createDependencies({
    generateToken: (user) => {
      tokenUser = user;
      return 'replacement-token';
    },
  }));

  const result = service.refreshSession({ id: 7, username: 'alice' });

  assert.deepEqual(result, { token: 'replacement-token' });
  assert.deepEqual(tokenUser, { id: 7, username: 'alice' });
});

test('localAutoLogin creates a local passwordless user on direct localhost and blocks proxied requests', () => {
  let storedUser: { id: number; username: string; password_hash: string } | undefined;
  const cfg = new Map<string, string>();
  const service = createAuthService(createDependencies({
    users: {
      hasUsers: () => Boolean(storedUser),
      createUser: (username, passwordHash) => {
        storedUser = { id: 1, username, password_hash: passwordHash };
        return storedUser;
      },
      getUserByUsername: (username) => (storedUser?.username === username ? storedUser : undefined),
      getFirstUserWithPassword: () => storedUser,
      updatePasswordHash: (_id, hash) => { if (storedUser) storedUser.password_hash = hash; },
      updateLastLogin: () => undefined,
    },
    config: {
      get: (key) => cfg.get(key) ?? null,
      set: (key, value) => { cfg.set(key, value); },
    },
    bootId: 'boot-1',
  }));

  // Direct localhost reports canLocalAutoLogin=true
  const localStatus = service.getStatus({ host: 'localhost:3001' });
  assert.equal(localStatus.canLocalAutoLogin, true);
  assert.equal(localStatus.lockMode, 'none');

  // Proxied Tailscale request must never get local auto-login
  const remoteStatus = service.getStatus({ host: 'localhost:3001', 'x-forwarded-for': '100.64.0.1' });
  assert.equal(remoteStatus.canLocalAutoLogin, false);
  assert.throws(
    () => service.localAutoLogin({ host: 'localhost:3001', 'x-forwarded-for': '100.64.0.1' }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_LOCAL_ONLY',
  );

  // Direct localhost succeeds and creates the local user
  const session = service.localAutoLogin({ host: '127.0.0.1:3001' });
  assert.equal(session.token, 'signed-token');
  assert.equal(session.user.username, 'local');
  assert.equal(session.bootId, 'boot-1');
  assert.equal(storedUser?.username, 'local');
});

test('optional password lock turns on, blocks localAutoLogin, unlocks with password only, and turns off with current password', async () => {
  const storedUser = { id: 1, username: 'local', password_hash: '!naru-no-password!' };
  const cfg = new Map<string, string>();
  const service = createAuthService(createDependencies({
    users: {
      hasUsers: () => true,
      createUser: () => { throw new Error('unused'); },
      getUserByUsername: () => storedUser,
      getFirstUserWithPassword: () => storedUser,
      updatePasswordHash: (_id, hash) => { storedUser.password_hash = hash; },
      updateLastLogin: () => undefined,
    },
    config: {
      get: (key) => cfg.get(key) ?? null,
      set: (key, value) => { cfg.set(key, value); },
    },
    hashPassword: async (password) => `hash:${password}`,
    comparePassword: async (password, hash) => hash === `hash:${password}`,
    bootId: 'boot-2',
  }));

  // Enable on_open lock with password only
  const enabled = await service.updateLockSettings({
    mode: 'on_open',
    newPassword: 'secret',
    allowTailscaleBypass: false,
  });
  assert.equal(enabled.mode, 'on_open');
  assert.equal(enabled.hasPassword, true);
  assert.equal(enabled.allowTailscaleBypass, false);

  // Direct localhost auto-login is now refused
  assert.throws(
    () => service.localAutoLogin({ host: 'localhost:3001' }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_LOCK_ENABLED',
  );

  // Wrong password fails unlock; right password succeeds without username
  await assert.rejects(
    service.unlock('wrong'),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_INVALID_CREDENTIALS',
  );
  const unlocked = await service.unlock('secret');
  assert.equal(unlocked.token, 'signed-token');
  assert.equal(unlocked.bootId, 'boot-2');

  // Turning off lock requires the current password
  await assert.rejects(
    service.updateLockSettings({ mode: 'none', currentPassword: 'wrong' }),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_INVALID_CREDENTIALS',
  );
  const disabled = await service.updateLockSettings({ mode: 'none', currentPassword: 'secret' });
  assert.equal(disabled.mode, 'none');
  assert.equal(disabled.hasPassword, false);
  const status = service.getStatus({ host: 'localhost:3001' });
  assert.equal(status.canLocalAutoLogin, true);
  assert.equal(status.secretaryEnabled, true);

  const ossService = createAuthService({
    users: {
      hasUsers: () => false,
      createUser: () => ({ id: 1, username: 'local' }),
      getUserByUsername: () => undefined,
      updateLastLogin: () => {},
    },
    transaction: { begin: () => {}, commit: () => {}, rollback: () => {} },
    hashPassword: async () => 'h',
    comparePassword: async () => false,
    generateToken: () => 't',
    secretaryEnabled: false,
  });
  assert.equal(ossService.getStatus({ host: 'localhost:3001' }).secretaryEnabled, false);
});
