export {
  generateDisplayName,
  getProjectsWithSessions,
} from './services/projects-with-sessions-fetch.service.js';
export { updateProjectDisplayName } from './services/project-management.service.js';
// createProject: used by the worktrees module to register a worktree directory as a switchable project.
export { createProject } from './services/project-management.service.js';
// deleteOrArchiveProject: used by Projects routes and Worktrees cleanup to hide or permanently remove a project.
export { deleteOrArchiveProject, deleteSessionJsonlFilesForProjectPath } from './services/project-delete.service.js';
// restoreArchivedProject: used by the worktrees module to re-activate an archived project when its worktree is reopened.
export { restoreArchivedProject } from './services/project-delete.service.js';
export {
  DEFAULT_INSTALL_PROJECT_NAME,
  EDITION_SEED_INSTALL_PROJECT,
  INSTALL_PROJECT_ID_KEY,
  INSTALL_PROJECT_SEEDED_KEY,
  ensureDefaultInstallProject,
  hasActiveSeededInstallProject,
  readSeededInstallProjectId,
  resolveNaruInstallRoot,
  resolveSeedInstallProjectEnabled,
} from './services/default-install-project.service.js';
export {
  EXTERNAL_SYNC_PROVIDERS_KEY,
  IMPORTABLE_PROVIDERS,
  discoverImportableHistory,
  importHistoryProjects,
  readExternalSyncProviders,
  writeExternalSyncProviders,
} from './services/history-import.service.js';
