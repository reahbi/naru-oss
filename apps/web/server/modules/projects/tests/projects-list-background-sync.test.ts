import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import type { RealtimeClientConnection } from '@/shared/types.js';

/**
 * naru (startup-speed S2): the sidebar list answers from the DB and the
 * provider scan runs behind it; a scan that finds anything tells open screens
 * to fetch the list again.
 */

// Providers resolve `os.homedir()` on import, so HOME points at an empty fixture first.
const fixtureHome = await mkdtemp(path.join(os.tmpdir(), 'projects-bg-sync-home-'));
const previousHome = process.env.HOME;
const previousUserProfile = process.env.USERPROFILE;
process.env.HOME = fixtureHome;
process.env.USERPROFILE = fixtureHome;

const { sessionSynchronizerService } = await import('@/modules/providers/index.js');
const { connectedClients, WS_OPEN_STATE } = await import('@/modules/websocket/index.js');
const {
  getArchivedProjectsWithSessions,
  getProjectsWithSessions,
  resetBackgroundSyncThrottle,
} = await import('@/modules/projects/services/projects-with-sessions-fetch.service.js');

process.on('exit', () => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  if (previousUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = previousUserProfile;
});

async function withIsolatedDatabase(runTest: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'projects-bg-sync-db-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  resetBackgroundSyncThrottle();
  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

/** Replaces the provider scan with one that waits for `release(found)`. */
function stubProvider() {
  const original = sessionSynchronizerService.synchronizeSessions;
  let calls = 0;
  let release: (found: number) => void = () => {};
  let started: () => void = () => {};
  let scanStarted = new Promise<void>((resolve) => { started = resolve; });
  sessionSynchronizerService.synchronizeSessions = async () => {
    calls += 1;
    started();
    const found = await new Promise<number>((resolve) => { release = resolve; });
    return {
      processedByProvider: { claude: found, codex: 0, cursor: 0, opencode: 0, gemini: 0 },
      prunedOrphans: 0,
      relocatedTranscripts: 0,
      failures: [],
    };
  };
  return {
    get calls() { return calls; },
    get scanStarted() { return scanStarted; },
    release: (found: number) => {
      scanStarted = new Promise<void>((resolve) => { started = resolve; });
      release(found);
    },
    restore: () => { sessionSynchronizerService.synchronizeSessions = original; },
  };
}

/** Collects what the server broadcasts to open screens. */
function listenToBroadcasts() {
  const frames: Array<Record<string, unknown>> = [];
  const client = {
    readyState: WS_OPEN_STATE,
    send: (raw: string) => {
      const frame = JSON.parse(raw);
      // The list's own loading_progress frames are not what these tests watch.
      if (frame.kind === 'projects_refresh') frames.push(frame);
    },
  } as unknown as RealtimeClientConnection;
  connectedClients.add(client);
  return { frames, stop: () => connectedClients.delete(client) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('the project list answers while the provider scan is still running', async () => {
  await withIsolatedDatabase(async () => {
    const provider = stubProvider();
    const screen = listenToBroadcasts();
    try {
      // The scan never finishes during this call; the list must not wait for it.
      const list = await getProjectsWithSessions();
      assert.ok(Array.isArray(list));
      await provider.scanStarted;
      assert.equal(provider.calls, 1, 'the list still starts a scan');

      provider.release(2);
      await settle();
      assert.deepEqual(screen.frames.map((frame) => frame.kind), ['projects_refresh'], 'a scan that found sessions asks screens to refresh');
    } finally {
      screen.stop();
      provider.restore();
    }
  });
});

test('a scan that finds nothing sends no refresh, and lists within 30 s start no new scan', async () => {
  await withIsolatedDatabase(async () => {
    const provider = stubProvider();
    const screen = listenToBroadcasts();
    try {
      await getProjectsWithSessions();
      await provider.scanStarted;
      provider.release(0);
      await settle();

      await getProjectsWithSessions();
      await getArchivedProjectsWithSessions();
      await settle();

      assert.equal(provider.calls, 1, 'the refresh that follows a scan cannot start another one');
      assert.deepEqual(screen.frames, []);
    } finally {
      screen.stop();
      provider.restore();
    }
  });
});

test('skipSync never scans and sync=1 waits for the scan as before', async () => {
  await withIsolatedDatabase(async () => {
    const provider = stubProvider();
    try {
      await getProjectsWithSessions({ skipSynchronization: true });
      await settle();
      assert.equal(provider.calls, 0, 'naru-android asks with skipSync=1');

      let answered = false;
      const waiting = getProjectsWithSessions({ waitForSynchronization: true }).then(() => { answered = true; });
      await provider.scanStarted;
      await settle();
      assert.equal(answered, false, 'sync=1 waits for the scan');
      provider.release(0);
      await waiting;
      assert.equal(answered, true);
    } finally {
      provider.restore();
    }
  });
});
