import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { GeminiSessionSynchronizer } from '@/modules/providers/list/gemini/gemini-session-synchronizer.provider.js';
import { collectAgyTurnImages } from '@/modules/providers/list/gemini/gemini-sessions.provider.js';
import { isAgyQuotaStop, nextQuotaResetMs } from '@/modules/providers/list/gemini/gemini-runtime.provider.js';
import { guardDirectoryFor } from '@/modules/providers/services/session-synchronizer.service.js';

const SUMMARY_TABLE = `CREATE TABLE conversation_summaries (
  conversation_id text PRIMARY KEY,
  title text NOT NULL DEFAULT "",
  preview text NOT NULL DEFAULT "",
  step_count integer NOT NULL DEFAULT 0,
  last_modified_time datetime NOT NULL,
  workspace_uris text NOT NULL,
  parent_conversation_id text NOT NULL DEFAULT "",
  killed numeric NOT NULL DEFAULT false
)`;

async function withAgyStore(
  rows: Array<{ id: string; preview: string; steps: number; killed?: 0 | 1; transcript?: boolean }>,
  workspace: string,
  run: (home: string) => Promise<void>,
): Promise<void> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-sync-home-'));
  const dataDir = path.join(home, '.gemini', 'antigravity-cli');
  await mkdir(dataDir, { recursive: true });

  const db = new Database(path.join(dataDir, 'conversation_summaries.db'));
  db.exec(SUMMARY_TABLE);
  const insert = db.prepare(
    `INSERT INTO conversation_summaries
       (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, parent_conversation_id, killed)
     VALUES (?, '', ?, ?, '2026-11-22 02:00:00+00:00', ?, '', ?)`,
  );
  for (const row of rows) {
    insert.run(row.id, row.preview, row.steps, JSON.stringify([`file://${workspace}`]), row.killed ?? 0);
    if (row.transcript !== false) {
      const logs = path.join(dataDir, 'brain', row.id, '.system_generated', 'logs');
      await mkdir(logs, { recursive: true });
      await writeFile(path.join(logs, 'transcript.jsonl'), '{"step_index":0,"type":"USER_INPUT"}\n', 'utf8');
    }
  }
  db.close();

  const previousDatabasePath = process.env.DATABASE_PATH;
  const dbDir = await mkdtemp(path.join(os.tmpdir(), 'agy-sync-db-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(dbDir, 'auth.db');
  await initializeDatabase();
  try {
    await run(home);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(home, { recursive: true, force: true });
    await rm(dbDir, { recursive: true, force: true });
  }
}

test('a conversation agy killed stays out of the session list, and a name agy wrote replaces the placeholder', async () => {
  const workspace = path.join(os.tmpdir(), 'agy-sync-workspace');
  await withAgyStore(
    [
      { id: 'conv-live', preview: '화면을 찍어 줘', steps: 4 },
      { id: 'conv-killed', preview: '멈춘 대화', steps: 6, killed: 1 },
      { id: 'conv-empty', preview: '', steps: 0 },
    ],
    workspace,
    async (home) => {
      // Each one was started in naru: an app row bound to agy's conversation id.
      for (const id of ['live', 'killed', 'empty']) {
        sessionsDb.createAppSession(`app-${id}`, 'gemini', workspace, 'Untitled Session');
        sessionsDb.assignProviderSessionId(`app-${id}`, `conv-${id}`);
      }
      const synchronizer = new GeminiSessionSynchronizer({ homedir: () => home });
      const processed = await synchronizer.synchronize();
      assert.equal(processed, 1);

      const live = sessionsDb.getSessionByProviderSessionId('conv-live');
      assert.ok(live, 'the live conversation is indexed');
      // specs/gemini-agy.md E-3: `auto` so a later pass can replace it once agy
      // writes a title; a rename by the user is `manual` and still wins.
      assert.equal(live?.name_source, 'auto');
      assert.equal(live?.custom_name, '화면을 찍어 줘');
      assert.equal(sessionsDb.getSessionById('app-killed')?.custom_name, 'Untitled Session');
      assert.equal(sessionsDb.getSessionById('app-empty')?.custom_name, 'Untitled Session');
    },
  );
});

// The user (2026-12-03): Claude ran `agy -p` once per language from a script and
// each run became its own chat in the sidebar. A Gemini conversation naru did
// not start (a script, a probe, a terminal) is not a chat to list.
test('an agy conversation started outside naru is not listed, and a run of one changes nothing', async () => {
  const workspace = path.join(os.tmpdir(), 'agy-sync-workspace');
  await withAgyStore(
    [
      { id: 'conv-script', preview: 'es 쇼츠 10편 제작', steps: 12 },
      { id: 'conv-naru', preview: '화면을 찍어 줘', steps: 4 },
    ],
    workspace,
    async (home) => {
      sessionsDb.createAppSession('app-naru', 'gemini', workspace, 'Untitled Session');
      sessionsDb.assignProviderSessionId('app-naru', 'conv-naru');
      const synchronizer = new GeminiSessionSynchronizer({ homedir: () => home });

      assert.equal(await synchronizer.synchronize(), 1);
      assert.equal(sessionsDb.getSessionByProviderSessionId('conv-script'), null);
      assert.equal(sessionsDb.getSessionByProviderSessionId('conv-naru')?.session_id, 'app-naru');

      const transcript = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'conv-script', '.system_generated', 'logs', 'transcript.jsonl');
      assert.equal(await synchronizer.synchronizeFile(transcript), null);
      assert.equal(sessionsDb.getSessionByProviderSessionId('conv-script'), null);
    },
  );
});

test('a deleted agy conversation can be pruned: the guard folder is the brain root', () => {
  // specs/gemini-agy.md E-3: deleting a conversation in agy removes its whole
  // `brain/<id>` tree, so the transcript's own folder is gone with it and the
  // generic "is the folder still there?" guard would keep the row for ever.
  assert.equal(
    guardDirectoryFor('/Users/me/.gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript.jsonl'),
    '/Users/me/.gemini/antigravity-cli/brain',
  );
  assert.equal(
    guardDirectoryFor('/Users/me/.claude/projects/-Users-me-app/abc.jsonl'),
    '/Users/me/.claude/projects/-Users-me-app',
  );
});

test('the pictures of one finished turn are collected from the transcript', async () => {
  // specs/gemini-agy.md D-1: the live stream has no picture, so the runtime asks
  // for them when the process exits — only for the steps of that turn.
  const root = await mkdtemp(path.join(os.tmpdir(), 'agy-turn-media-'));
  try {
    const logs = path.join(root, 'logs');
    const assetsDir = path.join(root, 'assets');
    await mkdir(logs, { recursive: true });
    const older = path.join(logs, 'step_1_media_0.png');
    const newer = path.join(logs, 'step_7_media_0.png');
    await writeFile(older, 'old', 'utf8');
    await writeFile(newer, 'new', 'utf8');
    const transcriptPath = path.join(logs, 'transcript.jsonl');
    await writeFile(
      transcriptPath,
      [
        JSON.stringify({ step_index: 1, type: 'GENERIC', source: 'MODEL', media: [{ mime_type: 'image/png', uri: `file://${older}` }] }),
        JSON.stringify({ step_index: 7, type: 'GENERIC', source: 'MODEL', media: [{ mime_type: 'image/png', uri: `file://${newer}` }] }),
      ].join('\n'),
      'utf8',
    );

    const images = await collectAgyTurnImages('conv-turn', 5, { assetsDir, transcriptPath, waitMs: 0 });
    assert.deepEqual(images.map((image) => image.name), ['step_7_media_0.png']);
    assert.equal(path.dirname(images[0]!.path), assetsDir);

    const none = await collectAgyTurnImages('conv-turn', 99, { assetsDir, transcriptPath, waitMs: 0 });
    assert.deepEqual(none, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a quota stop is told apart from an ordinary failure, and the resume waits for the window', () => {
  // specs/gemini-agy.md C-3: agy never says when the quota comes back, but the
  // `/usage` reading naru already keeps does — the earliest window that is
  // still in the future is when "이어서" goes out.
  assert.equal(isAgyQuotaStop('Error: RESOURCE_EXHAUSTED: weekly quota exhausted'), true);
  assert.equal(isAgyQuotaStop('usage limit reached'), true);
  assert.equal(isAgyQuotaStop('Antigravity CLI exited with code 1'), false);

  const soon = new Date(Date.now() + 30 * 60_000).toISOString();
  const later = new Date(Date.now() + 5 * 60 * 60_000).toISOString();
  const past = new Date(Date.now() - 60_000).toISOString();
  const resetsAt = nextQuotaResetMs({
    available: true,
    usage: {
      fiveHour: { usedPct: 100, resetsAt: later },
      weekly: { usedPct: 80, resetsAt: soon },
      models: [{ name: 'Argon', usedPct: 100, resetsAt: past }],
    },
  });
  assert.equal(resetsAt, Date.parse(soon));
  assert.equal(nextQuotaResetMs({ available: false, usage: null }), null);
  assert.equal(nextQuotaResetMs({ available: true, usage: { fiveHour: null, weekly: null, models: [] } }), null);
});
