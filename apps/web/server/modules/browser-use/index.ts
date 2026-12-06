/**
 * Lazily starts the Browser Use MCP stdio entrypoint. Keeping this import lazy
 * ensures the entrypoint loads environment configuration before its runtime is
 * evaluated.
 */
export async function startBrowserUseMcp(): Promise<void> {
  await import('./browser-use-mcp.js');
}

// getBrowserUseRuntime: used by Browser Use services and environment-mode regression coverage.
export { getBrowserUseRuntime } from './browser-use-runtime.js';
// naru (M13): the browser tools on the naru SDK MCP server (claude-runtime.provider).
export { BROWSER_TOOL_INSTRUCTIONS, BROWSER_TOOL_INSTRUCTIONS_NO_ASIDE, BROWSER_TOOL_PREFIX, PANE_TOOL_INSTRUCTIONS, browserToolInstructions, createBrowserTools } from './browser-use.tools.js';
// naru (M13): naru Chrome for the live view (browser-live/chrome.adapter) and the login tool.
export { browserUseService, hasPaneLink } from './browser-use.service.js';
export type { ChromeTabInfo } from './browser-use.service.js';
// naru-kit §4.5: where the browser switch lives, for other modules' messages (browser-live).
export { BROWSER_SETTINGS_PLACE } from './naru-chrome.runtime.js';
