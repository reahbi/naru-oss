import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, userDb, userPreferencesDb } from '@/modules/database/index.js';
import { resolveOwnerLanguage, resolveUserLanguage } from '@/modules/user/user-language.js';

async function withDb(fn: (userId: number) => void | Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'user-lang-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    const user = userDb.createUser('lang-user', 'hash');
    await fn(Number(user.id));
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test('resolveUserLanguage follows explicit > saved preference > NARU_DEFAULT_LANGUAGE > en', async () => {
  await withDb((userId) => {
    assert.equal(resolveUserLanguage(userId, { env: {} }), 'en');
    assert.equal(resolveUserLanguage(userId, { env: { NARU_DEFAULT_LANGUAGE: 'ko' } }), 'ko');
    assert.equal(resolveUserLanguage(userId, { explicit: 'ko-KR', env: {} }), 'ko');

    userPreferencesDb.savePreferences(userId, { userLanguage: 'ko' });
    assert.equal(resolveUserLanguage(userId, { env: {} }), 'ko');
    assert.equal(resolveOwnerLanguage({ env: {} }), 'ko');
    assert.equal(resolveUserLanguage(userId, { explicit: 'en-US', env: {} }), 'en');

    userPreferencesDb.savePreferences(userId, { userLanguage: 'en' });
    assert.equal(resolveUserLanguage(userId, { env: { NARU_DEFAULT_LANGUAGE: 'ko' } }), 'en');
  });
});
