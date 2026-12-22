// naru (M13, docs/specs/browser-login.md): browser login handoffs and the live tab view.

// The `/browser-live` socket (websocket-server) and its shutdown (server entrypoint).
export { closeBrowserLive, handleBrowserLiveConnection, isHeldInSession, refreshSideTabs, resolveLiveTab, sharedAsideAdapter } from './browser-live.websocket.js';
export type { BrowserLiveDependencies } from './browser-live.websocket.js';
// /api/browser-login (server entrypoint).
export { createBrowserLoginRouter } from './browser-login.routes.js';
// The expiry sweep and the queued-turn kick (server entrypoint).
export { setHandoffQueueKick, startHandoffExpiry, stopHandoffExpiry } from './browser-login.service.js';
// The `request_browser_login` SDK tool (claude-runtime.provider).
export {
  BROWSER_LOGIN_INSTRUCTIONS,
  BROWSER_LOGIN_INSTRUCTIONS_CLAUDE,
  BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE,
  BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE_CLAUDE,
  BROWSER_LOGIN_PLUGIN_DIR,
  BROWSER_LOGIN_SKILL_FILE,
  BROWSER_LOGIN_TOOL,
  browserLoginInstructions,
  createRequestBrowserLoginTool,
} from './request-browser-login.tool.js';
// naru-kit §4.4: whether this computer has the Aside CLI (Aside first, or naru's browser).
export { isAsideAvailable } from './aside-cli.js';
