import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import Database from 'better-sqlite3';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import {
  discoverImportableHistory,
  importHistoryProjects,
  readExternalSyncProviders,
  writeExternalSyncProviders,
} from '../services/history-import.service.js';

const WORKSPACE_TEST_ROOT = path.resolve(import.meta.dirname, '../../../../../artifacts');

async function setupMockStores() {
  await fs.mkdir(WORKSPACE_TEST_ROOT, { recursive: true });
  const sandbox = await fs.mkdtemp(path.join(WORKSPACE_TEST_ROOT, 'history-import-test-'));
  const realSandbox = await fs.realpath(sandbox);
  const fakeHome = path.join(realSandbox, 'home');
  const fakeCodex = path.join(fakeHome, '.codex');
  const dbDir = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-history-import-db-'));

  const projectA = path.join(realSandbox, 'project-alpha');
  const projectB = path.join(realSandbox, 'project-beta');
  const worktreeDir = path.join(realSandbox, 'project-alpha-wt');
  const scratchDir = path.join(realSandbox, 'naru-scratch');
  const deletedDir = path.join(realSandbox, 'deleted-project');

  await fs.mkdir(path.join(projectA, '.git'), { recursive: true });
  await fs.mkdir(projectB, { recursive: true });
  await fs.mkdir(worktreeDir, { recursive: true });
  await fs.writeFile(path.join(worktreeDir, '.git'), `gitdir: ${projectA}/.git/worktrees/wt1\n`);
  await fs.mkdir(scratchDir, { recursive: true });

  // Claude sessions: 2 in projectA, 1 subagent (ignored), 1 in deletedDir (ignored), 1 in worktreeDir (ignored)
  const claudeDir = path.join(fakeHome, '.claude', 'projects', 'alpha');
  await fs.mkdir(path.join(claudeDir, 'subagents'), { recursive: true });
  await fs.writeFile(
    path.join(claudeDir, 'claude-a1.jsonl'),
    `${JSON.stringify({ sessionId: 'claude-a1', cwd: projectA, type: 'user', message: { role: 'user', content: 'Inspect alpha' } })}\n`,
  );
  await fs.writeFile(
    path.join(claudeDir, 'claude-a2.jsonl'),
    `${JSON.stringify({ sessionId: 'claude-a2', cwd: projectA, type: 'user', message: { role: 'user', content: 'Fix bug in alpha' } })}\n`,
  );
  await fs.writeFile(
    path.join(claudeDir, 'subagents', 'agent-sub.jsonl'),
    `${JSON.stringify({ sessionId: 'claude-a1', cwd: projectA, type: 'user' })}\n`,
  );
  await fs.writeFile(
    path.join(claudeDir, 'claude-deleted.jsonl'),
    `${JSON.stringify({ sessionId: 'claude-del', cwd: deletedDir, type: 'user' })}\n`,
  );
  await fs.writeFile(
    path.join(claudeDir, 'claude-wt.jsonl'),
    `${JSON.stringify({ sessionId: 'claude-wt', cwd: worktreeDir, type: 'user' })}\n`,
  );
  await fs.writeFile(
    path.join(claudeDir, 'claude-scratch.jsonl'),
    `${JSON.stringify({ sessionId: 'claude-scratch', cwd: scratchDir, type: 'user' })}\n`,
  );

  // Codex sessions: 1 in projectA, 1 in projectB, 1 subagent (ignored)
  const codexSessions = path.join(fakeCodex, 'sessions', '2027', '01', '02');
  await fs.mkdir(codexSessions, { recursive: true });
  await fs.writeFile(
    path.join(codexSessions, 'rollout-a.jsonl'),
    `${JSON.stringify({ type: 'session_meta', payload: { id: 'codex-a1', cwd: projectA, source: 'cli' } })}\n`,
  );
  await fs.writeFile(
    path.join(codexSessions, 'rollout-b.jsonl'),
    `${JSON.stringify({ type: 'session_meta', payload: { id: 'codex-b1', cwd: projectB, source: 'cli' } })}\n`,
  );
  await fs.writeFile(
    path.join(codexSessions, 'rollout-sub.jsonl'),
    `${JSON.stringify({ type: 'session_meta', payload: { id: 'codex-sub', cwd: projectA, thread_source: 'subagent', source: { subagent: true } } })}\n`,
  );

  // Gemini (agy) sessions: 1 active in projectA, 1 killed (ignored)
  const agyDir = path.join(fakeHome, '.gemini', 'antigravity-cli');
  await fs.mkdir(path.join(agyDir, 'brain', 'gem-a1', '.system_generated', 'logs'), { recursive: true });
  await fs.writeFile(
    path.join(agyDir, 'brain', 'gem-a1', '.system_generated', 'logs', 'transcript.jsonl'),
    `${JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: 'Hello Gemini' })}\n`,
  );
  await fs.mkdir(path.join(agyDir, 'brain', 'gem-killed', '.system_generated', 'logs'), { recursive: true });
  await fs.writeFile(
    path.join(agyDir, 'brain', 'gem-killed', '.system_generated', 'logs', 'transcript.jsonl'),
    `${JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: 'Killed' })}\n`,
  );
  const agyDb = new Database(path.join(agyDir, 'conversation_summaries.db'));
  agyDb.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT,
      preview TEXT,
      step_count INTEGER,
      last_modified_time TEXT,
      workspace_uris TEXT,
      parent_conversation_id TEXT,
      killed INTEGER
    );
  `);
  const nowIso = new Date().toISOString();
  agyDb.prepare(`
    INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run('gem-a1', 'Gemini Alpha Chat', 'Hello Gemini', 3, nowIso, JSON.stringify([pathToFileURL(projectA).href]), '', 0);
  agyDb.prepare(`
    INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run('gem-killed', 'Killed Chat', 'Killed', 2, nowIso, JSON.stringify([pathToFileURL(projectA).href]), '', 1);
  agyDb.close();

  const previousDbPath = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dbDir, 'auth.db');
  await initializeDatabase();

  const env = {
    homedir: () => fakeHome,
    codexHome: () => fakeCodex,
    opencodeDbPath: () => path.join(fakeHome, 'missing-opencode.db'),
  };

  return {
    env,
    projectA,
    projectB,
    cleanup: async () => {
      closeConnection();
      if (previousDbPath === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = previousDbPath;
      await fs.rm(realSandbox, { recursive: true, force: true });
      await fs.rm(dbDir, { recursive: true, force: true });
    },
  };
}

test('discoverImportableHistory finds Claude, Codex, and Gemini sessions by folder and filters out noise', async () => {
  const ctx = await setupMockStores();
  try {
    const discovery = await discoverImportableHistory({ env: ctx.env });

    assert.deepEqual(
      discovery.providers,
      [
        { provider: 'claude', sessionCount: 2, projectCount: 1 },
        { provider: 'codex', sessionCount: 2, projectCount: 2 },
        { provider: 'gemini', sessionCount: 1, projectCount: 1 },
      ],
    );

    assert.equal(discovery.projects.length, 2);
    const alpha = discovery.projects.find((p) => p.path === ctx.projectA);
    const beta = discovery.projects.find((p) => p.path === ctx.projectB);
    assert.ok(alpha);
    assert.ok(beta);
    assert.equal(alpha.isGitRepo, true);
    assert.equal(alpha.recommended, true);
    assert.deepEqual(alpha.byProvider, { claude: 2, codex: 1, gemini: 1 });
    assert.equal(beta.isGitRepo, false);
    assert.deepEqual(beta.byProvider, { codex: 1 });
  } finally {
    await ctx.cleanup();
  }
});

test('importHistoryProjects registers only chosen folders and imports only chosen providers (including Gemini)', async () => {
  const ctx = await setupMockStores();
  try {
    // Simulate startup sync having pre-indexed an external Codex session before onboarding finished.
    sessionsDb.createSession('codex-a1', 'codex', ctx.projectA, 'Pre-indexed Codex');

    const result = await importHistoryProjects({
      providers: ['claude', 'gemini'],
      projectPaths: [ctx.projectA],
      mode: 'replace',
      env: ctx.env,
    });

    assert.equal(result.importedProjects.length, 1);
    assert.equal(result.importedProjects[0].path, ctx.projectA);
    assert.deepEqual(result.importedSessionsByProvider, { claude: 2, gemini: 1 });
    assert.deepEqual(result.selectedExternalSyncProviders, ['claude', 'gemini']);
    assert.deepEqual(readExternalSyncProviders(), ['claude', 'gemini']);

    const registered = projectsDb.getProjectPaths();
    assert.equal(registered.length, 1);
    assert.equal(registered[0].project_path, ctx.projectA);

    const alphaSessions = sessionsDb.getSessionsByProjectPath(ctx.projectA);
    assert.deepEqual(
      alphaSessions.map((row) => row.provider).sort(),
      ['claude', 'claude', 'gemini'],
    );
    const geminiRow = alphaSessions.find((row) => row.provider === 'gemini');
    assert.equal(geminiRow?.custom_name, 'Gemini Alpha Chat');

    // Subsequent discovery omits already-registered alpha and still offers beta.
    const remaining = await discoverImportableHistory({ env: ctx.env });
    assert.deepEqual(remaining.projects.map((p) => p.path), [ctx.projectB]);

    // Merge mode later adds codex without dropping claude/gemini.
    const merged = writeExternalSyncProviders(['codex'], { mode: 'merge' });
    assert.deepEqual(merged, ['claude', 'codex', 'gemini']);
  } finally {
    await ctx.cleanup();
  }
});
