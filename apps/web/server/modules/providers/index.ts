export { sessionSynchronizerService } from './services/session-synchronizer.service.js';
export { providerSkillsService } from './services/skills.service.js';
export { providerMcpService } from './services/mcp.service.js';
export { providerRuntimeService } from './services/provider-runtime.service.js';
// resolveNewChatProvider: used where naru opens a conversation by itself (secretary, mailbox rule, schedule, handoff).
export { isProviderReady, resolveNewChatProvider } from './services/new-chat-provider.service.js';

// providerModelsService: used by Commands to list models and resolve the active session model.
export { providerModelsService } from './services/provider-models.service.js';

// sessionsService: used by the websocket module's chat gateway to resolve an
// edited message's resume point, which only the providers module can read.
export { sessionsService } from './services/sessions.service.js';
export { sessionHandoffHook, sessionHandoffService } from './services/session-handoff.service.js';
export type { HandoffSessionInput, HandoffSessionResult, SessionHandoffInfo } from './services/session-handoff.service.js';

// sessionWorkspaceService: used by the project list and the session delta to say
// which git worktree each conversation works in (sidebar rows).
export { sessionWorkspaceService, type SessionWorkTreeSummary } from './services/session-workspace.service.js';

export { initializeSessionsWatcher } from './services/sessions-watcher.service.js';
export { closeSessionsWatcher } from './services/sessions-watcher.service.js';
// watchRegisteredProject: used by the projects routes after a project is registered (naru M3).
export { watchRegisteredProject, countClaudeWatchedPaths, encodeClaudeProjectFolder } from './services/sessions-watcher.service.js';
