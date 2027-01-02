import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_INSTALL_PROJECT_NAME,
  EDITION_SEED_INSTALL_PROJECT,
  INSTALL_PROJECT_ID_KEY,
  INSTALL_PROJECT_SEEDED_KEY,
  ensureDefaultInstallProject,
  hasActiveSeededInstallProject,
  readSeededInstallProjectId,
  resolveNaruInstallRoot,
  resolveSeedInstallProjectEnabled,
} from '../services/default-install-project.service.js';
import type { ProjectRepositoryRow } from '@/shared/types.js';

function createMemoryDeps(options: {
  existingActive?: ProjectRepositoryRow[];
  existingArchived?: ProjectRepositoryRow[];
  validPath?: boolean;
  isDir?: boolean;
} = {}) {
  const configMap = new Map<string, string>();
  const rows = new Map<string, ProjectRepositoryRow>();
  for (const row of options.existingActive ?? []) rows.set(row.project_id, row);
  for (const row of options.existingArchived ?? []) rows.set(row.project_id, row);

  let nextId = 1;
  const registeredCalls: Array<{ projectPath: string; customName: string | null | undefined }> = [];

  const deps = {
    config: {
      get: (key: string) => configMap.get(key) ?? null,
      set: (key: string, value: string) => { configMap.set(key, value); },
    },
    projects: {
      getProjectPaths: () => [...rows.values()].filter((r) => Number(r.isRegistered) === 1 && Number(r.isArchived) === 0),
      getArchivedProjectPaths: () => [...rows.values()].filter((r) => Number(r.isArchived) === 1),
      getProjectById: (id: string) => rows.get(id) ?? null,
      registerProject: (projectPath: string, customProjectName?: string | null) => {
        registeredCalls.push({ projectPath, customName: customProjectName });
        const row: ProjectRepositoryRow = {
          project_id: `seeded-${nextId++}`,
          project_path: projectPath,
          custom_project_name: customProjectName ?? null,
          isStarred: 0,
          isArchived: 0,
          isRegistered: 1,
        };
        rows.set(row.project_id, row);
        return { outcome: 'created' as const, project: row };
      },
    },
    validatePath: async (candidatePath: string) => (
      options.validPath === false
        ? { valid: false, error: 'Cannot create workspace in system directory' }
        : { valid: true, resolvedPath: candidatePath }
    ),
    isDirectory: async () => options.isDir !== false,
  };

  return { deps, configMap, rows, registeredCalls };
}

test('resolveSeedInstallProjectEnabled honours edition default and env overrides', () => {
  assert.equal(resolveSeedInstallProjectEnabled({}), EDITION_SEED_INSTALL_PROJECT);
  assert.equal(resolveSeedInstallProjectEnabled({ NARU_SEED_INSTALL_PROJECT: '1' }), true);
  assert.equal(resolveSeedInstallProjectEnabled({ NARU_SEED_INSTALL_PROJECT: 'true' }), true);
  assert.equal(resolveSeedInstallProjectEnabled({ NARU_SEED_INSTALL_PROJECT: '0' }), false);
  assert.equal(resolveSeedInstallProjectEnabled({ NARU_SEED_INSTALL_PROJECT: 'false' }), false);
});

test('resolveNaruInstallRoot walks two levels up from apps/web', () => {
  const appRoot = path.resolve('/Users/alice/naru/apps/web');
  assert.equal(resolveNaruInstallRoot(appRoot), path.resolve('/Users/alice/naru'));
});

test('ensureDefaultInstallProject seeds the naru install root once on a fresh install', async () => {
  const { deps, configMap, rows, registeredCalls } = createMemoryDeps();
  const appRoot = path.resolve('/Users/alice/naru/apps/web');

  const first = await ensureDefaultInstallProject({ appRoot, enabled: true }, deps);
  assert.equal(first.outcome, 'seeded');
  if (first.outcome === 'seeded') {
    assert.equal(first.project.project_path, path.resolve('/Users/alice/naru'));
    assert.equal(first.project.custom_project_name, DEFAULT_INSTALL_PROJECT_NAME);
  }
  assert.equal(registeredCalls.length, 1);
  assert.equal(configMap.get(INSTALL_PROJECT_SEEDED_KEY), '1');
  assert.equal(readSeededInstallProjectId(deps.config), 'seeded-1');
  assert.equal(hasActiveSeededInstallProject({ config: deps.config, projects: deps.projects }), true);

  // Even if the user removes the seeded project later, a restart must never re-add it.
  rows.delete('seeded-1');
  assert.equal(hasActiveSeededInstallProject({ config: deps.config, projects: deps.projects }), false);
  const second = await ensureDefaultInstallProject({ appRoot, enabled: true }, deps);
  assert.equal(second.outcome, 'already_seeded');
  assert.equal(registeredCalls.length, 1);
});

test('ensureDefaultInstallProject does not inject a project when active or archived projects already exist', async () => {
  const existingRow: ProjectRepositoryRow = {
    project_id: 'existing-1',
    project_path: '/Users/alice/my-app',
    custom_project_name: 'my-app',
    isStarred: 0,
    isArchived: 0,
    isRegistered: 1,
  };
  const { deps, configMap, registeredCalls } = createMemoryDeps({ existingActive: [existingRow] });

  const result = await ensureDefaultInstallProject(
    { appRoot: '/Users/alice/naru/apps/web', enabled: true },
    deps,
  );
  assert.equal(result.outcome, 'existing_projects');
  assert.equal(registeredCalls.length, 0);
  assert.equal(configMap.get(INSTALL_PROJECT_SEEDED_KEY), '1');
  assert.equal(readSeededInstallProjectId(deps.config), null);
});

test('ensureDefaultInstallProject skips safely when disabled or install path is invalid', async () => {
  const disabledRun = createMemoryDeps();
  const disabledResult = await ensureDefaultInstallProject(
    { appRoot: '/Users/alice/naru/apps/web', enabled: false },
    disabledRun.deps,
  );
  assert.equal(disabledResult.outcome, 'disabled');
  assert.equal(disabledRun.registeredCalls.length, 0);

  const invalidRun = createMemoryDeps({ validPath: false });
  const invalidResult = await ensureDefaultInstallProject(
    { appRoot: '/tmp/naru/apps/web', enabled: true },
    invalidRun.deps,
  );
  assert.equal(invalidResult.outcome, 'invalid_path');
  assert.equal(invalidRun.registeredCalls.length, 0);
  assert.equal(invalidRun.configMap.get(INSTALL_PROJECT_SEEDED_KEY), undefined);
});

test('ensureDefaultInstallProject integrates with real SQLite database and marks project in list', async () => {
  const tempDbDir = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-default-project-test-'));
  const realAppRoot = path.resolve(import.meta.dirname, '../../../..');
  const expectedInstallRoot = path.resolve(realAppRoot, '..', '..');

  const previousDbPath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(tempDbDir, 'auth.db');
  try {
    const db = await import('@/modules/database/index.js');
    db.closeConnection();
    await db.initializeDatabase();

    const seeded = await ensureDefaultInstallProject({ appRoot: realAppRoot, enabled: true });
    assert.equal(seeded.outcome, 'seeded');
    if (seeded.outcome !== 'seeded') return;

    assert.equal(seeded.project.project_path, expectedInstallRoot);
    assert.equal(db.appConfigDb.get(INSTALL_PROJECT_SEEDED_KEY), '1');
    assert.equal(db.appConfigDb.get(INSTALL_PROJECT_ID_KEY), seeded.project.project_id);

    const { getProjectsWithSessions } = await import('../services/projects-with-sessions-fetch.service.js');
    const projects = await getProjectsWithSessions({ skipSynchronization: true });
    assert.equal(projects.length, 1);
    assert.equal(projects[0].displayName, 'naru');
    assert.equal(projects[0].fullPath, expectedInstallRoot);
    assert.equal(projects[0].isInstallProject, true);
    assert.equal(hasActiveSeededInstallProject(), true);

    db.closeConnection();
  } finally {
    if (previousDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDbPath;
    await fs.rm(tempDbDir, { recursive: true, force: true });
  }
});
