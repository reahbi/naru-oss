export { githubAuthService, githubReposService, githubRoutes, githubToolsInstaller } from './github.module.js';
export {
  createGithubAuthService,
  installHintForPlatform,
  noOpBrowserCommand,
  parseDeviceCodeOutput,
  type ExecResult,
  type RunCommandFn,
} from './github-auth.service.js';
export { buildGithubPushEnv, createGithubReposService, DEFAULT_WORKSPACE_CONFIG_KEY, normalizeGithubRepoSlug } from './github-repos.service.js';
export {
  candidateToolPaths,
  createGithubToolsInstaller,
  resolveToolExecutable,
  type GithubToolsInstaller,
  type InstallToolName,
  type ToolInstallStatus,
} from './github-tools-install.service.js';
export { createGithubRouter } from './github.routes.js';
export type * from './github.types.js';
