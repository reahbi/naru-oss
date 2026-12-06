import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';

// Each provider synchronizer resolves `os.homedir()` when the registry module is
// first imported, so HOME has to point at an empty fixture home *before* that
// import runs. Otherwise the sync pass walks the developer's real ~/.claude.
const fixtureHome = await mkdtemp(path.join(os.tmpdir(), 'session-prune-home-'));
const previousHome = process.env.HOME;
const previousUserProfile = process.env.USERPROFILE;
process.env.HOME = fixtureHome;
process.env.USERPROFILE = fixtureHome;

const { sessionSynchronizerService } = await import(
  '@/modules/providers/services/session-synchronizer.service.js'
);

process.on('exit', () => {
  if (previousHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = previousHome;
  }
  if (previousUserProfile === undefined) {
    delete process.env.USERPROFILE;
  } else {
    process.env.USERPROFILE = previousUserProfile;
  }
});

async function withIsolatedDatabase(runTest: (workspace: string) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'session-prune-db-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  try {
    await runTest(tempDirectory);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

const PROJECT_PATH = '/tmp/session-prune-project';

test('synchronizeSessions drops indexed sessions whose transcript file was deleted', async () => {
  await withIsolatedDatabase(async (workspace) => {
    const transcriptDirectory = path.join(workspace, 'transcripts');
    await mkdir(transcriptDirectory, { recursive: true });

    const livePath = path.join(transcriptDirectory, 'live.jsonl');
    await writeFile(livePath, '{}\n');
    const deletedPath = path.join(transcriptDirectory, 'deleted.jsonl');

    sessionsDb.createSession('live-session', 'claude', PROJECT_PATH, 'Live', undefined, undefined, livePath);
    sessionsDb.createSession('orphan-session', 'claude', PROJECT_PATH, 'Untitled Claude Session', undefined, undefined, deletedPath);

    const result = await sessionSynchronizerService.synchronizeSessions();

    assert.deepEqual(result.failures, []);
    assert.equal(result.prunedOrphans, 1);
    assert.equal(sessionsDb.getSessionById('orphan-session'), null);
    assert.ok(sessionsDb.getSessionById('live-session'), 'a session whose transcript still exists must survive');
  });
});

test('synchronizeSessions keeps sessions whose whole transcript directory is missing', async () => {
  await withIsolatedDatabase(async (workspace) => {
    // Stands in for an unmounted or not-yet-created home: every transcript
    // "looks" deleted, so pruning here would wipe the entire index.
    const unmountedPath = path.join(workspace, 'not-mounted', 'session.jsonl');

    sessionsDb.createSession('unmounted-session', 'claude', PROJECT_PATH, 'Unmounted', undefined, undefined, unmountedPath);

    const result = await sessionSynchronizerService.synchronizeSessions();

    assert.equal(result.prunedOrphans, 0);
    assert.ok(sessionsDb.getSessionById('unmounted-session'));
  });
});

test('synchronizeSessions keeps sessions that have no transcript path yet', async () => {
  await withIsolatedDatabase(async () => {
    // App-created rows (jsonl_path NULL until the first provider write) and
    // OpenCode rows (one shared sqlite file, so jsonl_path stays NULL).
    sessionsDb.createAppSession('pending-app-session', 'claude', PROJECT_PATH, 'Pending');
    sessionsDb.createSession('opencode-session', 'opencode', PROJECT_PATH, 'OpenCode', undefined, undefined, null);

    const result = await sessionSynchronizerService.synchronizeSessions();

    assert.equal(result.prunedOrphans, 0);
    assert.ok(sessionsDb.getSessionById('pending-app-session'));
    assert.ok(sessionsDb.getSessionById('opencode-session'));
  });
});

// naru: Claude names the folder under ~/.claude/projects after the session's
// working directory, so a `cd` into a worktree moves the transcript into a
// sibling folder. Pruning read that as "deleted" and dropped the row of a
// conversation that was still running: it left the sidebar and every later
// message came back as SESSION_NOT_FOUND (2026-10-27).
test('synchronizeSessions follows a transcript that moved to a sibling folder', async () => {
  await withIsolatedDatabase(async (workspace) => {
    const projectsRoot = path.join(workspace, 'projects');
    const oldFolder = path.join(projectsRoot, '-tmp-project');
    const newFolder = path.join(projectsRoot, '-tmp-project--claude-worktrees-polish');
    await mkdir(oldFolder, { recursive: true });
    await mkdir(newFolder, { recursive: true });

    const oldPath = path.join(oldFolder, 'moved.jsonl');
    const newPath = path.join(newFolder, 'moved.jsonl');
    await writeFile(newPath, '{}\n');

    sessionsDb.createSession('moved-session', 'claude', PROJECT_PATH, 'Moved', undefined, undefined, oldPath);

    const result = await sessionSynchronizerService.synchronizeSessions();

    assert.equal(result.prunedOrphans, 0);
    assert.equal(result.relocatedTranscripts, 1);
    const session = sessionsDb.getSessionById('moved-session');
    assert.ok(session, 'the session survives its transcript moving');
    assert.equal(session?.jsonl_path, newPath);
    assert.equal(session?.project_path, PROJECT_PATH, 'it stays under the project the user registered');
  });
});

test('naru startup-speed S1: one prune pass sorts out many missing transcripts under the same root', async () => {
  await withIsolatedDatabase(async (workspace) => {
    const projectsRoot = path.join(workspace, 'projects');
    const home = path.join(projectsRoot, '-tmp-home');
    const elsewhere = path.join(projectsRoot, '-tmp-home--claude-worktrees-x');
    const other = path.join(projectsRoot, '-tmp-other');
    for (const folder of [home, elsewhere, other]) await mkdir(folder, { recursive: true });
    // moved-a went to one sibling, twin is in two siblings, gone is nowhere.
    await writeFile(path.join(elsewhere, 'moved-a.jsonl'), '{}\n');
    await writeFile(path.join(elsewhere, 'twin.jsonl'), '{}\n');
    await writeFile(path.join(other, 'twin.jsonl'), '{}\n');

    sessionsDb.createSession('s-moved', 'claude', PROJECT_PATH, 'Moved', undefined, undefined, path.join(home, 'moved-a.jsonl'));
    sessionsDb.createSession('s-twin', 'claude', PROJECT_PATH, 'Twin', undefined, undefined, path.join(home, 'twin.jsonl'));
    sessionsDb.createSession('s-gone', 'claude', PROJECT_PATH, 'Gone', undefined, undefined, path.join(home, 'gone.jsonl'));

    const result = await sessionSynchronizerService.synchronizeSessions();

    assert.equal(result.relocatedTranscripts, 1);
    assert.equal(result.prunedOrphans, 1);
    assert.equal(sessionsDb.getSessionById('s-moved')?.jsonl_path, path.join(elsewhere, 'moved-a.jsonl'));
    assert.equal(sessionsDb.getSessionById('s-twin')?.jsonl_path, path.join(home, 'twin.jsonl'), 'ambiguous stays put');
    assert.ok(!sessionsDb.getSessionById('s-gone'), 'a transcript found nowhere is pruned');
  });
});

test('synchronizeSessions keeps a session whose transcript name matches in two folders', async () => {
  await withIsolatedDatabase(async (workspace) => {
    const projectsRoot = path.join(workspace, 'projects');
    const indexedFolder = path.join(projectsRoot, '-tmp-a');
    await mkdir(indexedFolder, { recursive: true });
    for (const folder of ['-tmp-b', '-tmp-c']) {
      await mkdir(path.join(projectsRoot, folder), { recursive: true });
      await writeFile(path.join(projectsRoot, folder, 'ambiguous.jsonl'), '{}\n');
    }

    const indexedPath = path.join(indexedFolder, 'ambiguous.jsonl');
    sessionsDb.createSession('ambiguous-session', 'claude', PROJECT_PATH, 'Ambiguous', undefined, undefined, indexedPath);

    const result = await sessionSynchronizerService.synchronizeSessions();

    assert.equal(result.prunedOrphans, 0);
    assert.equal(result.relocatedTranscripts, 0);
    assert.ok(sessionsDb.getSessionById('ambiguous-session'), 'an ambiguous match is never guessed at');
  });
});

test('synchronizeSessions never prunes a session with a run in progress', async () => {
  await withIsolatedDatabase(async (workspace) => {
    const transcriptDirectory = path.join(workspace, 'transcripts');
    await mkdir(transcriptDirectory, { recursive: true });
    const deletedPath = path.join(transcriptDirectory, 'running.jsonl');

    sessionsDb.createSession('running-session', 'claude', PROJECT_PATH, 'Running', undefined, undefined, deletedPath);
    const run = chatRunRegistry.startRun({
      appSessionId: 'running-session',
      provider: 'claude',
      providerSessionId: 'running-session',
      connection: null,
      userId: 1,
    });
    assert.ok(run);

    try {
      const result = await sessionSynchronizerService.synchronizeSessions();

      assert.equal(result.prunedOrphans, 0);
      assert.ok(sessionsDb.getSessionById('running-session'), 'the row a running turn is resolved through must stay');
    } finally {
      chatRunRegistry.clearAll();
    }
  });
});

test('naru history-loading: a session whose transcript Claude deleted stays while the naru backup has it', async () => {
  await withIsolatedDatabase(async (workspace) => {
    const previousBackupDir = process.env.NARU_BACKUP_DIR;
    process.env.NARU_BACKUP_DIR = path.join(workspace, 'backups');
    try {
      // The original lives under the fixture home's ~/.claude/projects; only
      // the backup mirror still has the file.
      const projectDirectory = path.join(fixtureHome, '.claude', 'projects', '-tmp-kept');
      await mkdir(projectDirectory, { recursive: true });
      const originalPath = path.join(projectDirectory, 'kept.jsonl');
      const backupCopy = path.join(workspace, 'backups', 'claude-projects', '-tmp-kept', 'kept.jsonl');
      await mkdir(path.dirname(backupCopy), { recursive: true });
      await writeFile(backupCopy, '{}\n');
      const goneEverywhere = path.join(projectDirectory, 'gone.jsonl');

      sessionsDb.createSession('kept-session', 'claude', PROJECT_PATH, 'Archived but backed up', undefined, undefined, originalPath);
      sessionsDb.createSession('gone-session', 'claude', PROJECT_PATH, 'No copy anywhere', undefined, undefined, goneEverywhere);

      const result = await sessionSynchronizerService.synchronizeSessions();

      assert.deepEqual(result.failures, []);
      assert.ok(sessionsDb.getSessionById('kept-session'), 'kept: history is read from the backup copy');
      assert.equal(sessionsDb.getSessionById('gone-session'), null, 'a transcript with no copy is still pruned');
    } finally {
      if (previousBackupDir === undefined) delete process.env.NARU_BACKUP_DIR; else process.env.NARU_BACKUP_DIR = previousBackupDir;
    }
  });
});
