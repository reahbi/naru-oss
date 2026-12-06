import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection } from '@/modules/database/connection.js';
import { initializeDatabase } from '@/modules/database/init-db.js';
import { projectsDb } from '@/modules/database/repositories/projects.db.js';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'projects-db-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();

  try {
    await runTest();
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

test('projectsDb.createProjectPath returns created for fresh paths', async () => {
  await withIsolatedDatabase(() => {
    const created = projectsDb.createProjectPath('/workspace/new-project');

    assert.equal(created.outcome, 'created');
    assert.ok(created.project);
    assert.equal(created.project?.project_path, path.normalize('/workspace/new-project'));
    assert.equal(created.project?.isArchived, 0);
  });
});

test('projectsDb.createProjectPath returns reactivated_archived for archived duplicates', async () => {
  await withIsolatedDatabase(() => {
    const initial = projectsDb.createProjectPath('/workspace/archived-project', 'Archived Project');
    assert.equal(initial.outcome, 'created');
    assert.ok(initial.project);

    projectsDb.updateProjectIsArchived('/workspace/archived-project', true);

    const reused = projectsDb.createProjectPath('/workspace/archived-project', 'Renamed Project');
    assert.equal(reused.outcome, 'reactivated_archived');
    assert.ok(reused.project);
    assert.equal(reused.project?.project_id, initial.project?.project_id);
    assert.equal(reused.project?.isArchived, 0);
  });
});

test('projectsDb.createProjectPath returns active_conflict for active duplicates', async () => {
  await withIsolatedDatabase(() => {
    const initial = projectsDb.createProjectPath('/workspace/active-project');
    assert.equal(initial.outcome, 'created');
    assert.ok(initial.project);

    const conflict = projectsDb.createProjectPath('/workspace/active-project');
    assert.equal(conflict.outcome, 'active_conflict');
    assert.ok(conflict.project);
    assert.equal(conflict.project?.project_id, initial.project?.project_id);
    assert.equal(conflict.project?.isArchived, 0);
  });
});

test('naru: registering a project turns autoCompleteCards on, the display patch turns it off, and other fields stay', async () => {
  await withIsolatedDatabase(() => {
    // Registering is what makes work cards possible for a project, so it is
    // also where auto-complete starts on: a card Claude closes with evidence
    // otherwise waits in To review for a tap that never comes.
    const created = projectsDb.createProjectPath('/workspace/auto-complete');
    const projectId = created.project!.project_id;
    projectsDb.updateProjectDisplayById(projectId, { section: 'Work' });
    assert.equal(Number(projectsDb.getProjectById(projectId)?.autoCompleteCards ?? 0), 1);

    const off = projectsDb.updateProjectDisplayById(projectId, { autoCompleteCards: false });
    assert.equal(off?.autoCompleteCards, 0);
    assert.equal(off?.section, 'Work');

    const untouched = projectsDb.updateProjectDisplayById(projectId, { icon: 'rocket' });
    assert.equal(untouched?.autoCompleteCards, 0, 'a display change without the flag keeps it');

    assert.equal(projectsDb.updateProjectDisplayById(projectId, { autoCompleteCards: true })?.autoCompleteCards, 1);
  });
});

test('naru: a star keeps the time it was first set, and taking it off clears the time', async () => {
  await withIsolatedDatabase(async () => {
    const created = projectsDb.createProjectPath('/workspace/starred-order');
    const projectId = created.project?.project_id as string;
    assert.equal(projectsDb.getProjectById(projectId)?.starred_at ?? null, null);

    projectsDb.updateProjectIsStarredById(projectId, true);
    const first = projectsDb.getProjectById(projectId)?.starred_at;
    assert.ok(first, 'starring records when');
    assert.equal(projectsDb.getProjectById(projectId)?.isStarred, 1);

    // Setting the star again (the legacy migration does this) keeps the first time.
    await new Promise((resolve) => setTimeout(resolve, 5));
    projectsDb.updateProjectIsStarredById(projectId, true);
    assert.equal(projectsDb.getProjectById(projectId)?.starred_at, first);

    projectsDb.updateProjectIsStarredById(projectId, false);
    assert.equal(projectsDb.getProjectById(projectId)?.starred_at ?? null, null);
    assert.equal(projectsDb.getProjectById(projectId)?.isStarred, 0);

    // By path as well.
    projectsDb.updateProjectIsStarred('/workspace/starred-order', true);
    const again = projectsDb.getProjectById(projectId)?.starred_at;
    assert.ok(again && again > (first as string), 'starring after an unstar records the new time');
  });
});
