// worktreesRoutes: used by the server entrypoint to mount the complete Worktrees HTTP API at `/api/worktrees`.
export { worktreesRoutes } from './worktrees.module.js';
// naru (sec-repo): the voice secretary reads every repository's worktrees with the same list (dirty count ·
// ahead/behind) through its own read-only git runner (`--no-optional-locks`).
export { listWorktrees } from './services/worktree-list.service.js';
export { WORKTREE_START_CONFIG_KEY } from './services/worktree-start.service.js';
