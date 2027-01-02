// naru (M17, docs/specs/side-view.md): the side view — a session's own browser tabs, live, beside its chat.

// The PreToolUse / PostToolUse hooks a Claude turn gets (claude-runtime.provider).
export { afterAsideCall, afterChromeCall, beforeAsideCall, beforeChromeCall, createSideViewHooks, createSideViewMessageTracker, onSideViewTurnEnd, setSideViewSender, stopSideView } from './side-view.service.js';
// /api/side-view (server entrypoint).
export { createSideViewRouter } from './side-view.routes.js';
export { startScreenHostWithNaru, stopScreenHostWithNaru } from './computer-screen.lifecycle.js';
export { computerScreenSetupState } from './computer-screen.setup.js';
