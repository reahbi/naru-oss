import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import { OpenCodeProviderAuth } from '@/modules/providers/list/opencode/opencode-auth.provider.js';

// naru: OpenCode 2.x stores `opencode auth login` results in opencode.db, not auth.json.
test('OpenCode 2.x logins in the credential table count as signed in', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'opencode-auth-'));
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    const dataDir = path.join(home, '.local', 'share', 'opencode');
    await mkdir(dataDir, { recursive: true });
    const db = new Database(path.join(dataDir, 'opencode.db'));
    db.exec('CREATE TABLE credential (id TEXT, integration_id TEXT, label TEXT, value TEXT, active INTEGER, time_updated INTEGER)');
    const auth = new OpenCodeProviderAuth();
    const before = await auth.getStatus();
    assert.equal(before.authenticated, false, 'an empty credential table is not a login');

    db.prepare('INSERT INTO credential VALUES (?, ?, ?, ?, ?, ?)').run('cred_1', 'opencode', 'Default', '{"secret":"x"}', 1, 1);
    db.close();
    const after = await auth.getStatus();
    assert.equal(after.authenticated, true);
    assert.equal(after.email, 'opencode credentials');
    assert.equal(after.method, 'credentials_store');
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(home, { recursive: true, force: true });
  }
});
