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
 * naru: a project's archived sessions are counted on the project list, so its
 * row can offer a way to them in the Archive tab.
 */

async function withIsolatedDatabase(runTest: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'project-archive-'));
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

test('the project list counts each project\'s archived sessions apart from its active ones', async () => {
  await withIsolatedDatabase(async () => {
    const projectPath = path.join(tmpdir(), 'naru-archive-demo');
    const otherPath = path.join(tmpdir(), 'naru-archive-other');
    const { project } = projectsDb.registerProject(projectPath, 'demo');
    assert.ok(project);
    projectsDb.registerProject(otherPath, 'other');

    sessionsDb.createSession('active-1', 'claude', projectPath, 'Active', '2026-11-12T09:00:00.000Z', '2026-11-12T09:00:00.000Z');
    for (let index = 1; index <= 5; index += 1) {
      const at = `2026-10-0${index}T09:00:00.000Z`;
      sessionsDb.updateSessionIsArchived(sessionsDb.createSession(`old-${index}`, 'claude', projectPath, `Old ${index}`, at, at), true);
    }
    sessionsDb.updateSessionIsArchived(sessionsDb.createSession('other-old', 'claude', otherPath, 'Elsewhere', '2026-10-09T09:00:00.000Z', '2026-10-09T09:00:00.000Z'), true);

    const projects = await getProjectsWithSessions({ skipSynchronization: true });
    const demo = projects.find((candidate) => candidate.projectId === project.project_id);
    assert.ok(demo);
    assert.deepEqual(demo.sessions.map((session) => session.id), ['active-1']);
    assert.equal(demo.sessionMeta.total, 1);
    assert.equal(demo.sessionMeta.archivedTotal, 5);

    // The ordinary page is unchanged: active sessions only.
    const active = await getProjectSessionsPage(project.project_id, { limit: 20, offset: 0 });
    assert.deepEqual(active.sessions.map((session) => session.id), ['active-1']);
  });
});
