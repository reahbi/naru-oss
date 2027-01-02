import fs from 'node:fs/promises';
import path from 'node:path';

import { appConfigDb, projectsDb } from '@/modules/database/index.js';
import type {
  CreateProjectPathResult,
  ProjectRepositoryRow,
  WorkspacePathValidationResult,
} from '@/shared/types.js';
import { normalizeProjectPath, validateWorkspacePath } from '@/shared/utils.js';

/**
 * Edition default for seeding naru's own install folder as the initial project
 * on a brand-new installation.
 *
 * Kept `false` on `main` (the maintainer's private repository) and patched to
 * `true` by `scripts/oss-export.mjs` so open-source users land directly inside
 * the naru folder and can explore or edit code right away.
 */
export const EDITION_SEED_INSTALL_PROJECT = true;

export const INSTALL_PROJECT_SEEDED_KEY = 'naru_install_project_seeded';
export const INSTALL_PROJECT_ID_KEY = 'naru_install_project_id';
export const DEFAULT_INSTALL_PROJECT_NAME = 'naru';

export function resolveSeedInstallProjectEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.NARU_SEED_INSTALL_PROJECT?.trim().toLowerCase();
  if (raw === '1' || raw === 'true') {
    return true;
  }
  if (raw === '0' || raw === 'false') {
    return false;
  }
  return EDITION_SEED_INSTALL_PROJECT;
}

/**
 * Maps `apps/web` (`APP_ROOT`) to the naru installation root folder.
 * Works identically for source clones (`~/naru`) and release bundles
 * (`<root>/versions/<version>`).
 */
export function resolveNaruInstallRoot(appRoot: string): string {
  return path.resolve(appRoot, '..', '..');
}

type ConfigStore = {
  get(key: string): string | null;
  set(key: string, value: string): void;
};

type ProjectsStore = {
  getProjectPaths(): ProjectRepositoryRow[];
  getArchivedProjectPaths(): ProjectRepositoryRow[];
  getProjectById(projectId: string): ProjectRepositoryRow | null;
  registerProject(projectPath: string, customProjectName?: string | null): CreateProjectPathResult;
};

export type DefaultInstallProjectDependencies = {
  config: ConfigStore;
  projects: ProjectsStore;
  validatePath: (candidatePath: string) => Promise<WorkspacePathValidationResult>;
  isDirectory: (candidatePath: string) => Promise<boolean>;
};

const defaultDependencies: DefaultInstallProjectDependencies = {
  config: appConfigDb,
  projects: projectsDb,
  validatePath: validateWorkspacePath,
  isDirectory: async (candidatePath: string) => {
    try {
      return (await fs.stat(candidatePath)).isDirectory();
    } catch {
      return false;
    }
  },
};

export function readSeededInstallProjectId(config: Pick<ConfigStore, 'get'> = appConfigDb): string | null {
  try {
    const value = config.get(INSTALL_PROJECT_ID_KEY)?.trim();
    return value ? value : null;
  } catch {
    return null;
  }
}

export function hasActiveSeededInstallProject(
  deps: { config: Pick<ConfigStore, 'get'>; projects: Pick<ProjectsStore, 'getProjectById'> } = {
    config: appConfigDb,
    projects: projectsDb,
  },
): boolean {
  const projectId = readSeededInstallProjectId(deps.config);
  if (!projectId) {
    return false;
  }
  const row = deps.projects.getProjectById(projectId);
  return Boolean(row && Number(row.isRegistered) === 1 && Number(row.isArchived) === 0);
}

export type EnsureDefaultInstallProjectResult =
  | { outcome: 'disabled' }
  | { outcome: 'already_seeded' }
  | { outcome: 'existing_projects' }
  | { outcome: 'invalid_path'; reason: string }
  | { outcome: 'failed' }
  | { outcome: 'seeded'; project: ProjectRepositoryRow };

export async function ensureDefaultInstallProject(
  options: {
    appRoot: string;
    env?: NodeJS.ProcessEnv;
    enabled?: boolean;
  },
  dependencies: DefaultInstallProjectDependencies = defaultDependencies,
): Promise<EnsureDefaultInstallProjectResult> {
  const enabled = options.enabled ?? resolveSeedInstallProjectEnabled(options.env);
  if (!enabled) {
    return { outcome: 'disabled' };
  }

  if (dependencies.config.get(INSTALL_PROJECT_SEEDED_KEY) === '1') {
    return { outcome: 'already_seeded' };
  }

  // Never inject an unexpected project into an existing install that already
  // has active or archived projects.
  if (
    dependencies.projects.getProjectPaths().length > 0
    || dependencies.projects.getArchivedProjectPaths().length > 0
  ) {
    dependencies.config.set(INSTALL_PROJECT_SEEDED_KEY, '1');
    return { outcome: 'existing_projects' };
  }

  const candidateRoot = resolveNaruInstallRoot(options.appRoot);
  const validation = await dependencies.validatePath(candidateRoot);
  if (!validation.valid || !validation.resolvedPath) {
    return {
      outcome: 'invalid_path',
      reason: validation.error ?? 'Install root is not a valid workspace path',
    };
  }

  const resolvedPath = normalizeProjectPath(validation.resolvedPath);
  if (!(await dependencies.isDirectory(resolvedPath))) {
    return {
      outcome: 'invalid_path',
      reason: `Install root does not exist: ${resolvedPath}`,
    };
  }

  const persisted = dependencies.projects.registerProject(resolvedPath, DEFAULT_INSTALL_PROJECT_NAME);
  if (!persisted.project) {
    return { outcome: 'failed' };
  }

  dependencies.config.set(INSTALL_PROJECT_SEEDED_KEY, '1');
  dependencies.config.set(INSTALL_PROJECT_ID_KEY, persisted.project.project_id);
  return {
    outcome: 'seeded',
    project: persisted.project,
  };
}
