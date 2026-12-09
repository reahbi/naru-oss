import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection } from '@/modules/database/connection.js';
import { initializeDatabase } from '@/modules/database/init-db.js';
import { appConfigDb } from '@/modules/database/repositories/app-config.js';
import { projectsDb } from '@/modules/database/repositories/projects.db.js';
import { sessionsDb } from '@/modules/database/repositories/sessions.db.js';

/** naru (M3, multi-machine §4): only projects the user added show up. */
async function withDb(run: (dir: string) => void | Promise<void>) {
  const previous = process.env.DATABASE_PATH;
  const dir = await mkdtemp(path.join(tmpdir(), 'naru-projects-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    await run(dir);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test('a folder known only from its sessions stays out of the list and recents', async () => {
  await withDb((dir) => {
    const stray = path.join(dir, 'terminal-run');
    sessionsDb.createSession('stray-1', 'claude', stray, 'from a terminal', new Date().toISOString(), new Date().toISOString());
    assert.equal(projectsDb.getProjectPaths().length, 0, 'not in the sidebar');
    assert.equal(sessionsDb.getRecentSessionsPage(10, 0).total, 0, 'not in recent conversations');
    assert.deepEqual(projectsDb.getDiscoveredProjects().map((row) => row.project_path), [stray], 'offered in the wizard instead');

    appConfigDb.set('projectDiscovery', 'all');
    assert.equal(projectsDb.getProjectPaths().length, 1, 'stock behaviour on request');
  });
});

test('a folder that already has sessions can be added without a conflict', async () => {
  await withDb((dir) => {
    const repo = path.join(dir, 'repo');
    sessionsDb.createSession('s-1', 'claude', repo, 'earlier', new Date().toISOString(), new Date().toISOString());
    const first = projectsDb.registerProject(repo, 'My Repo');
    assert.equal(first.outcome, 'created');
    assert.equal(Number(first.project?.isRegistered), 1);
    assert.equal(first.project?.custom_project_name, 'My Repo');
    assert.equal(projectsDb.getProjectPaths().length, 1);
    assert.equal(sessionsDb.getRecentSessionsPage(10, 0).total, 1, 'its sessions now show');
    assert.equal(projectsDb.registerProject(repo).outcome, 'active_conflict', 'adding it twice is the only conflict');
  });
});

test('an archived project is not brought back by indexing its sessions', async () => {
  await withDb((dir) => {
    const repo = path.join(dir, 'old');
    const { project } = projectsDb.registerProject(repo);
    projectsDb.updateProjectIsArchivedById(project!.project_id, true);
    sessionsDb.createSession('s-2', 'claude', repo, 'later', new Date().toISOString(), new Date().toISOString());
    assert.equal(Number(projectsDb.getProjectPath(repo)?.isArchived), 1, 'stays archived (stock upsert un-archived it)');
    assert.equal(projectsDb.registerProject(repo).outcome, 'reactivated_archived', 'adding it again restores it');
  });
});

test('section, order, icon and colour are stored per project', async () => {
  await withDb((dir) => {
    const { project } = projectsDb.registerProject(path.join(dir, 'p'));
    const updated = projectsDb.updateProjectDisplayById(project!.project_id, { section: 'Work', sortOrder: 2, icon: 'rocket', color: '#ff0000' });
    assert.deepEqual([updated?.section, updated?.sort_order, updated?.icon, updated?.color], ['Work', 2, 'rocket', '#ff0000']);
    const cleared = projectsDb.updateProjectDisplayById(project!.project_id, { section: null });
    assert.deepEqual([cleared?.section, cleared?.sort_order], [null, 2], 'null clears, undefined keeps');
    assert.equal(projectsDb.updateProjectDisplayById('missing', { icon: 'x' }), null);
  });
});
