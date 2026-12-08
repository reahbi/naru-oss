import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection } from '@/modules/database/connection.js';
import { initializeDatabase } from '@/modules/database/init-db.js';
import { projectsDb } from '@/modules/database/repositories/projects.db.js';
import { sessionsDb } from '@/modules/database/repositories/sessions.db.js';
import {
  getProjectSessionsPage,
  getProjectsWithSessions,
} from '@/modules/projects/services/projects-with-sessions-fetch.service.js';

/**
 * naru: each session on the project list says which model it last ran with,
 * so the phone can mark "Opus" or "Fable" on the row without opening it.
 */

async function withIsolatedDatabase(runTest: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'project-session-model-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('project list sessions carry the model they last ran with, and leave it out when none was recorded', async () => {
  await withIsolatedDatabase(async () => {
    const projectPath = path.join(tmpdir(), 'naru-model-demo');
    const { project } = projectsDb.registerProject(projectPath, 'demo');
    assert.ok(project);

    sessionsDb.createSession('with-model', 'claude', projectPath, 'Opus run', '2026-12-07T09:00:00.000Z', '2026-12-07T09:00:00.000Z');
    sessionsDb.setSessionModel('with-model', 'opus[1m]');
    sessionsDb.createSession('no-model', 'gemini', projectPath, 'Old run', '2026-12-06T09:00:00.000Z', '2026-12-06T09:00:00.000Z');

    const projects = await getProjectsWithSessions({ skipSynchronization: true });
    const demo = projects.find((candidate) => candidate.projectId === project.project_id);
    assert.ok(demo);
    const byId = new Map(demo.sessions.map((session) => [session.id, session]));
    assert.equal(byId.get('with-model')?.model, 'opus[1m]');
    assert.equal('model' in (byId.get('no-model') ?? {}), false);

    const page = await getProjectSessionsPage(project.project_id, { limit: 20, offset: 0 });
    assert.equal(page.sessions.find((session) => session.id === 'with-model')?.model, 'opus[1m]');
  });
});
