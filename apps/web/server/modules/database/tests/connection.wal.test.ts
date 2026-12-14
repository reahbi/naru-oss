import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import Database from 'better-sqlite3';

import { closeConnection, getConnection } from '@/modules/database/connection.js';

test('database connection enables WAL performance pragmas and stays compatible with online backup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-wal-test-'));
  const dbPath = path.join(dir, 'auth.db');
  const backupOpenPath = path.join(dir, 'backup-open.db');
  const backupClosedPath = path.join(dir, 'backup-closed.db');
  const prevPath = process.env.DATABASE_PATH;

  try {
    closeConnection();
    process.env.DATABASE_PATH = dbPath;

    const db = getConnection();
    assert.equal(String(db.pragma('journal_mode', { simple: true })).toLowerCase(), 'wal');
    assert.equal(Number(db.pragma('synchronous', { simple: true })), 1); // NORMAL
    assert.equal(Number(db.pragma('busy_timeout', { simple: true })), 5000);
    assert.equal(Number(db.pragma('temp_store', { simple: true })), 2); // MEMORY

    db.prepare('INSERT OR REPLACE INTO app_config (key, value) VALUES (?, ?)').run('wal_probe', 'before-backup');

    // Online readonly backup while the WAL connection is live (matches scripts/naru-backup.mjs).
    const roOpen = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      await roOpen.backup(backupOpenPath);
    } finally {
      roOpen.close();
    }

    const verifyOpen = new Database(backupOpenPath, { readonly: true });
    try {
      assert.equal(verifyOpen.pragma('integrity_check', { simple: true }), 'ok');
      const row = verifyOpen.prepare('SELECT value FROM app_config WHERE key = ?').get('wal_probe') as { value: string } | undefined;
      assert.equal(row?.value, 'before-backup');
    } finally {
      verifyOpen.close();
    }

    // Graceful close checkpoints WAL cleanly and remains readable by readonly backup.
    closeConnection();
    const roClosed = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      await roClosed.backup(backupClosedPath);
    } finally {
      roClosed.close();
    }
    const verifyClosed = new Database(backupClosedPath, { readonly: true });
    try {
      assert.equal(verifyClosed.pragma('integrity_check', { simple: true }), 'ok');
      const row = verifyClosed.prepare('SELECT value FROM app_config WHERE key = ?').get('wal_probe') as { value: string } | undefined;
      assert.equal(row?.value, 'before-backup');
    } finally {
      verifyClosed.close();
    }
  } finally {
    closeConnection();
    if (prevPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
