import { sideViewDb, type SessionTabOwner } from '@/modules/database/index.js';
import { isHeldInSession, refreshSideTabs, sharedAsideAdapter } from '@/modules/browser-live/index.js';
import { BROWSER_TOOL_PREFIX, browserUseService, hasPaneLink } from '@/modules/browser-use/index.js';
import { paneLinkFor } from './side-view.pane-link.js';

import { classifyToolCall, SideViewTracker, type AsideCall } from './side-view.tracker.js';

/**
 * naru (M17, docs/specs/side-view.md): the side view's server half — the tab tracker
 * wired to Aside, the database and the screens, the SDK hooks a Claude turn gets, and
 * the per-session view state.
 *
 * Screens hear `{kind:'side_view', sessionId, reason, turnStart, focus, agent}` on the
 * chat socket (the hub forwards other computers' frames unchanged). It carries tab ids
 * only; a screen reads titles from its own live connection.
 */

const ASIDE = 'aside';
const CHROME = 'chrome';
const iso = () => new Date().toISOString();

const AUTO_CLOSE_GRACE_MS = 4_000;
const AUTO_CLOSE_TURN_END_GRACE_MS = 1_500;
const AUTO_CLOSE_POLL_MS = 2_000;
const AUTO_CLOSE_POLL_MAX_MS = 5 * 60_000;

export type AutoCloseDeps = {
  getView(sessionId: string): { open: number; width: number | null; tab: string | null; follow: number } | null;
  saveView(sessionId: string, view: { open: boolean; width: number | null; tab: string | null; follow: boolean }, at: string): void;
  listTabs(sessionId: string): Array<{ browser: string; closed_at: string | null }>;
  isHeld(sessionId: string): boolean;
  hasActiveWork(sessionId: string): boolean;
  refreshClosedTabs(sessionId: string): Promise<void>;
  broadcastClose(sessionId: string): void;
  now?: () => number;
  iso?: () => string;
  graceMs?: number;
  turnEndGraceMs?: number;
  pollMs?: number;
  pollMaxMs?: number;
};

/**
 * Tracks sessions whose side view was opened automatically for Aside work (when it had
 * been closed before), watches for those Aside tabs to close, and closes the side view
 * back down once no live Aside tab remains. Panels the user opened themselves, panels
 * held for manual control, and sessions with open naru Chrome tabs are never auto-closed.
 */
export function createAutoCloseController(deps: AutoCloseDeps) {
  const autoOpened = new Set<string>();
  const turnEnded = new Set<string>();
  const pollStartedAt = new Map<string, number>();
  const graceTimers = new Map<string, NodeJS.Timeout>();
  let pollTimer: NodeJS.Timeout | null = null;
  let polling = false;

  const now = () => (deps.now ?? Date.now)();
  const stamp = () => (deps.iso ?? iso)();
  const graceMs = deps.graceMs ?? AUTO_CLOSE_GRACE_MS;
  const turnEndGraceMs = deps.turnEndGraceMs ?? AUTO_CLOSE_TURN_END_GRACE_MS;
  const pollMs = deps.pollMs ?? AUTO_CLOSE_POLL_MS;
  const pollMaxMs = deps.pollMaxMs ?? AUTO_CLOSE_POLL_MAX_MS;

  const cancelGrace = (sessionId: string) => {
    const timer = graceTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    graceTimers.delete(sessionId);
  };

  const stopPoller = () => {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  };

  const clear = (sessionId: string) => {
    autoOpened.delete(sessionId);
    turnEnded.delete(sessionId);
    pollStartedAt.delete(sessionId);
    cancelGrace(sessionId);
    if (autoOpened.size === 0) stopPoller();
  };

  const closeNow = (sessionId: string): boolean => {
    const view = deps.getView(sessionId);
    clear(sessionId);
    if (!view || view.open !== 1) return false;
    deps.saveView(sessionId, { open: false, width: view.width ?? null, tab: view.tab ?? null, follow: view.follow === 1 }, stamp());
    deps.broadcastClose(sessionId);
    return true;
  };

  const evaluate = (sessionId: string, options: { immediate?: boolean; turnEnded?: boolean } = {}): boolean => {
    if (!autoOpened.has(sessionId)) return false;
    const view = deps.getView(sessionId);
    if (!view || view.open !== 1) {
      clear(sessionId);
      return false;
    }
    if (deps.isHeld(sessionId) || deps.hasActiveWork(sessionId)) {
      cancelGrace(sessionId);
      return false;
    }
    const tabs = deps.listTabs(sessionId);
    if (tabs.some((row) => row.browser === ASIDE && !row.closed_at)) {
      cancelGrace(sessionId);
      return false;
    }
    if (tabs.some((row) => row.browser === CHROME && !row.closed_at)) {
      clear(sessionId);
      return false;
    }
    if (options.immediate) return closeNow(sessionId);
    const ended = Boolean(options.turnEnded || turnEnded.has(sessionId));
    if (graceTimers.has(sessionId)) {
      if (!ended) return false;
      cancelGrace(sessionId);
    }
    const delay = ended ? turnEndGraceMs : graceMs;
    const timer = setTimeout(() => {
      graceTimers.delete(sessionId);
      evaluate(sessionId, { immediate: true });
    }, delay);
    timer.unref?.();
    graceTimers.set(sessionId, timer);
    return false;
  };

  const schedulePoll = () => {
    if (pollTimer || autoOpened.size === 0) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void runPoll();
    }, pollMs);
    pollTimer.unref?.();
  };

  const runPoll = async () => {
    if (polling || autoOpened.size === 0) return;
    polling = true;
    try {
      for (const sessionId of [...autoOpened]) {
        const started = pollStartedAt.get(sessionId) ?? now();
        if (now() - started > pollMaxMs) {
          clear(sessionId);
          continue;
        }
        if (deps.hasActiveWork(sessionId)) {
          cancelGrace(sessionId);
          continue;
        }
        try {
          await deps.refreshClosedTabs(sessionId);
        } catch {
          /* Aside temporarily unreachable */
        }
        evaluate(sessionId);
      }
    } finally {
      polling = false;
      if (autoOpened.size > 0) schedulePoll();
    }
  };

  return {
    isAutoOpened: (sessionId: string) => autoOpened.has(sessionId),
    markAutoOpened(sessionId: string) {
      autoOpened.add(sessionId);
      turnEnded.delete(sessionId);
      cancelGrace(sessionId);
      pollStartedAt.set(sessionId, now());
      schedulePoll();
    },
    noteActivity(sessionId: string) {
      if (!autoOpened.has(sessionId)) return;
      turnEnded.delete(sessionId);
      cancelGrace(sessionId);
      pollStartedAt.set(sessionId, now());
      schedulePoll();
    },
    clear,
    evaluate,
    onTurnEnd(sessionId: string) {
      if (!autoOpened.has(sessionId)) return;
      turnEnded.add(sessionId);
      pollStartedAt.set(sessionId, now());
      schedulePoll();
      void deps.refreshClosedTabs(sessionId)
        .then(() => { evaluate(sessionId, { turnEnded: true }); })
        .catch(() => undefined);
    },
    stop() {
      stopPoller();
      for (const timer of graceTimers.values()) clearTimeout(timer);
      graceTimers.clear();
      autoOpened.clear();
      turnEnded.clear();
      pollStartedAt.clear();
    },
  };
}

/**
 * How a frame reaches every open screen. Set by the server entrypoint (the chat socket's
 * client set): importing the websocket module here would loop back into the Claude
 * provider that imports this module.
 */
let sendToScreens: (text: string) => void = () => undefined;
export function setSideViewSender(send: (text: string) => void): void {
  sendToScreens = send;
}

function broadcast(payload: Record<string, unknown>): void {
  sendToScreens(JSON.stringify({ kind: 'side_view', ...payload, timestamp: iso() }));
}

/**
 * The last picture of each session's worked-on tab, in memory only (never on disk):
 * Claude's REPL tabs close with its Aside connection, and the side view then shows
 * this still instead of nothing. Newest 40 sessions.
 */
const lastScenes = new Map<string, { tabId: string; jpeg: Buffer; at: string }>();
const MAX_SCENES = 40;

export function lastScene(sessionId: string): { tabId: string; jpeg: Buffer; at: string } | null {
  return lastScenes.get(sessionId) ?? null;
}

async function captureAsideTab(tabId: string): Promise<Buffer | null> {
  const result = await sharedAsideAdapter().capture(tabId, [{ key: 'full', clip: null }], 40, false);
  return result.images.get('full') ?? null;
}

function storeScene(sessionId: string, tabId: string, jpeg: Buffer): void {
  lastScenes.delete(sessionId);
  lastScenes.set(sessionId, { tabId, jpeg, at: iso() });
  while (lastScenes.size > MAX_SCENES) lastScenes.delete(lastScenes.keys().next().value as string);
}

/**
 * Now, but strictly after the session's newest tab: two tabs written in the same
 * millisecond would otherwise tie, and the newest-first list could show the wrong one.
 */
function newestAt(sessionId: string): string {
  const newest = sideViewDb.listTabs(sessionId)[0]?.last_active;
  const at = newest ? Math.max(Date.now(), Date.parse(newest) + 1) : Date.now();
  return new Date(at).toISOString();
}

let tracker: SideViewTracker | null = null;

const autoClose = createAutoCloseController({
  getView: (sessionId) => sideViewDb.getView(sessionId),
  saveView: (sessionId, view, at) => sideViewDb.saveView(sessionId, view, at),
  listTabs: (sessionId) => sideViewDb.listTabs(sessionId),
  isHeld: (sessionId) => isHeldInSession(sessionId),
  hasActiveWork: (sessionId) => Boolean(tracker?.hasActiveWork(sessionId)),
  refreshClosedTabs: (sessionId) => noticeClosedTabs(sessionId),
  broadcastClose: (sessionId) => broadcast({ sessionId, reason: 'close', turnStart: false, focus: null, agent: false, browser: ASIDE }),
});

function getTracker(): SideViewTracker {
  tracker ??= new SideViewTracker({
    listTabs: () => sharedAsideAdapter().listTabs(),
    recordTab: (sessionId, targetId, owner: SessionTabOwner) => sideViewDb.upsertTab({ sessionId, browser: ASIDE, targetId, owner, at: newestAt(sessionId) }),
    claimedElsewhere: (sessionId, targetId) => sideViewDb.claimedElsewhere(sessionId, ASIDE, targetId),
    releaseElsewhere: (sessionId, targetId) => sideViewDb.releaseElsewhere(sessionId, ASIDE, targetId),
    touchTab: (sessionId, targetId) => sideViewDb.touchTab(sessionId, ASIDE, targetId, newestAt(sessionId)),
    closeTab: (sessionId, targetId) => sideViewDb.closeTab(sessionId, ASIDE, targetId, iso()),
    sessionTabIds: (sessionId) => new Set(sideViewDb.listTabs(sessionId).filter((row) => row.browser === ASIDE && !row.closed_at).map((row) => row.target_id)),
    isHeld: (sessionId) => isHeldInSession(sessionId),
    capture: captureAsideTab,
    storeScene,
    announce: (event) => {
      // The side view opens when a turn's screen work first gives the session a tab (spec §5.1), on every screen showing this session.
      if (event.turnStart) openOnWork(event.sessionId, ASIDE);
      else if (event.reason === 'work' || event.focus) autoClose.noteActivity(event.sessionId);
      broadcast({ ...event, browser: ASIDE });
      if (event.reason === 'tabs') {
        void refreshSideTabs(event.sessionId);
        autoClose.evaluate(event.sessionId);
      }
    },
  });
  return tracker;
}

function openOnWork(sessionId: string, source: typeof ASIDE | typeof CHROME): void {
  const view = sideViewDb.getView(sessionId);
  const wasOpen = view?.open === 1;
  sideViewDb.saveView(sessionId, { open: true, width: view?.width ?? null, tab: view?.tab ?? null, follow: true }, iso());
  if (source === ASIDE) {
    if (!wasOpen) autoClose.markAutoOpened(sessionId);
    else autoClose.noteActivity(sessionId);
  } else {
    autoClose.clear(sessionId);
  }
}

export function onSideViewTurnEnd(sessionId: string): void {
  autoClose.onTurnEnd(sessionId);
}

// --- naru Chrome (M17 §5.3 early): the browser a person opens in the side view, and Claude's own naru Chrome tools ---

/**
 * Records the open tabs of the naru Chrome sessions this conversation owns; tabs no
 * longer open are marked closed. Returns the ids that were new.
 */
function syncChromeTabs(sessionId: string, owner: SessionTabOwner): string[] {
  const owned = browserUseService.ownedChromeTabs(sessionId);
  const open = new Set(owned.flatMap((item) => item.tabIds));
  const rows = sideViewDb.listTabs(sessionId).filter((row) => row.browser === CHROME);
  const known = new Set(rows.map((row) => row.target_id));
  const added: string[] = [];
  for (const id of open) {
    if (!known.has(id)) {
      sideViewDb.upsertTab({ sessionId, browser: CHROME, targetId: id, owner, at: iso() });
      added.push(id);
    }
  }
  for (const row of rows) {
    if (!row.closed_at && !open.has(row.target_id)) sideViewDb.closeTab(sessionId, CHROME, row.target_id, iso());
  }
  return added;
}

async function waitWhileHeld(sessionId: string): Promise<void> {
  const until = Date.now() + 15 * 60_000;
  while (isHeldInSession(sessionId) && Date.now() < until) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 500);
      timer.unref?.();
    });
  }
}

export type BrowserReadiness = {
  /** Settings > Browser is on and the runtime is installed: a tab can be opened. */
  ready: boolean;
  enabled: boolean;
  installed: boolean;
  /** Chrome (or Chromium) was found on this computer. */
  chromeFound: boolean;
  installing: boolean;
};

export async function browserReadiness(): Promise<BrowserReadiness> {
  const status = await browserUseService.getStatus();
  return {
    ready: Boolean(status.available),
    enabled: Boolean(status.enabled),
    installed: Boolean(status.playwrightInstalled),
    chromeFound: Boolean(status.chromiumInstalled),
    installing: Boolean(status.installInProgress),
  };
}

/** [브라우저 준비하기]: Settings > Browser on, and the runtime installed if it is missing (a minute or two once). */
export async function prepareBrowser(): Promise<BrowserReadiness> {
  if (!browserUseService.isEnabled()) await browserUseService.updateSettings({ enabled: true });
  const before = await browserReadiness();
  if (!before.installed && !before.installing) {
    const result = await browserUseService.installRuntime();
    if (!result.success) throw Object.assign(new Error(result.message || 'Browser runtime install failed'), { status: 500 });
  }
  return browserReadiness();
}

/** A person opens a naru Chrome tab in the side view: a session this conversation owns, then the address. */
export async function openBrowserTab(sessionId: string, url: string | null): Promise<{ tab: string }> {
  const readiness = await browserReadiness();
  if (!readiness.ready) throw Object.assign(new Error('browser_not_ready'), { status: 409 });
  const session = await browserUseService.createAgentSession({ ownerId: sessionId }) as { tabId?: string | null; status?: string; message?: string | null };
  if (session.status !== 'ready' || !session.tabId) throw Object.assign(new Error(session.message || 'naru Chrome did not open'), { status: 500 });
  sideViewDb.upsertTab({ sessionId, browser: CHROME, targetId: session.tabId, owner: 'user', at: iso() });
  if (url) await browserUseService.navigateTab(session.tabId, { url });
  const view = sideViewDb.getView(sessionId);
  autoClose.clear(sessionId);
  sideViewDb.saveView(sessionId, { open: true, width: view?.width ?? null, tab: null, follow: true }, iso());
  broadcast({ sessionId, reason: 'tabs', turnStart: false, focus: session.tabId, agent: false, browser: CHROME });
  return { tab: session.tabId };
}

/** The side view's address bar on one of this conversation's naru Chrome tabs. */
export async function navigateBrowserTab(sessionId: string, tab: string, action: { url?: string | null; back?: boolean; reload?: boolean }) {
  const mine = sideViewDb.listTabs(sessionId).some((row) => row.browser === CHROME && row.target_id === tab && !row.closed_at);
  if (!mine) throw Object.assign(new Error('Not a tab of this conversation'), { status: 404 });
  const result = await browserUseService.navigateTab(tab, action);
  sideViewDb.touchTab(sessionId, CHROME, tab, iso());
  return result;
}

export function stopSideView(): void {
  autoClose.stop();
  tracker?.stop();
  tracker = null;
  lastScenes.clear();
}

type HookInput = { tool_name?: unknown; tool_input?: unknown; tool_use_id?: unknown; tool_response?: unknown; cwd?: unknown };

/**
 * naru Chrome tools that only look, close, or open an empty shell session: they never open
 * the side view on their own. The side view opens once a page is actually navigated to or
 * interacted with, so an empty or failed `create_session` never pops up a blank browser.
 */
const CHROME_LOOK_ONLY = new Set(['create_session', 'list_sessions', 'snapshot', 'take_screenshot', 'wait_for', 'close_session', 'inspect']);

/** A naru Chrome call that opens or works a page (a new session, navigate, click, type, a new tab). */
export function chromeCallWorksPage(toolName: string, input: unknown): boolean {
  if (!toolName.startsWith(BROWSER_TOOL_PREFIX)) return false;
  const name = toolName.slice(BROWSER_TOOL_PREFIX.length);
  if (CHROME_LOOK_ONLY.has(name)) return false;
  if (name === 'tabs') {
    const action = (input as { action?: unknown } | undefined)?.action;
    return action === 'new' || action === 'select';
  }
  if (name === 'highlight') {
    const inp = input as { clear?: unknown; selector?: unknown; text?: unknown; x?: unknown } | undefined;
    return !(inp?.clear === true && !inp.selector && !inp.text && typeof inp.x !== 'number');
  }
  return true;
}

/**
 * naru-kit (provider-parity step 4): before a naru Chrome call — wait while a person
 * holds one of this conversation's tabs, then show work started. Claude's PreToolUse
 * hook and the naru-mcp bridge (Codex · Gemini) both call it, so every AI waits alike.
 */
export async function beforeChromeCall(sessionId: string): Promise<void> {
  await waitWhileHeld(sessionId);
  // Work started (the handle's dot); the side view opens after the call, if it gave a page.
  broadcast({ sessionId, reason: 'work', turnStart: false, focus: null, agent: false, browser: CHROME });
}

/**
 * naru-kit (Aside MCP gate): before an Aside MCP tool call from Codex or Gemini —
 * classifies the call, waits while a person holds one of this conversation's Aside tabs,
 * and records the pre-call tab list, matching Claude's PreToolUse hook.
 */
export async function beforeAsideCall(
  sessionId: string,
  toolUseId: string,
  toolName: string,
  toolInput: unknown,
  cwd: string | null,
  turn: { announced: boolean },
): Promise<boolean> {
  const call = classifyToolCall(toolName, toolInput, cwd);
  if (!call) return false;
  await getTracker().before(toolUseId, sessionId, call, turn);
  return true;
}

/** After an Aside MCP tool call finishes, matching Claude's PostToolUse hook. */
export async function afterAsideCall(toolUseId: string, response: unknown): Promise<void> {
  await getTracker().after(toolUseId, response);
}

/** After a naru Chrome call: take its tabs, open the side view on the first page worked this turn. */
export function afterChromeCall(
  sessionId: string,
  toolName: string,
  toolInput: unknown,
  turn: { announced: boolean },
  options: { failed?: boolean } = {},
): void {
  if (options.failed) return;
  const added = syncChromeTabs(sessionId, 'claude');
  const asked = (toolInput as { sessionId?: unknown } | undefined)?.sessionId;
  const worked = typeof asked === 'string' ? browserUseService.ownedChromeTabs(sessionId).find((item) => item.sessionId === asked)?.activeTabId ?? null : null;
  const focus = added.at(-1) ?? worked;
  if (focus) sideViewDb.touchTab(sessionId, CHROME, focus, iso());
  // §15.6: the AI worked in the desktop app's own browser pane (shown by the app, no tab row here).
  const inPane = typeof asked === 'string'
    ? browserUseService.isPaneSession(asked)
    : toolName === `${BROWSER_TOOL_PREFIX}create_session` && hasPaneLink(sessionId);
  // Opens the side view only for a call that opened or worked a page this conversation owns.
  const turnStart = (Boolean(focus) || inPane) && chromeCallWorksPage(toolName, toolInput) && !turn.announced;
  if (turnStart) {
    turn.announced = true;
    openOnWork(sessionId, CHROME);
  }
  broadcast({ sessionId, reason: 'tabs', turnStart, focus, agent: false, browser: CHROME });
}

function replCallGainedInfo(prev: AsideCall, next: AsideCall): boolean {
  if (prev.kind !== 'repl' || next.kind !== 'repl') return false;
  return (prev.opens === 0 && next.opens !== 0)
    || next.openTargets.length > prev.openTargets.length
    || next.borrowIds.length > prev.borrowIds.length
    || (!prev.borrowActive && next.borrowActive)
    || (!prev.pageWork && Boolean(next.pageWork));
}

/**
 * naru-turn (provider-parity step 4): the same Aside tracking for an AI with no
 * hooks, from its live messages. A call's start is seen only once it runs, so the
 * tracker lists the tabs at once instead of waiting for a person to let go; a
 * result that arrives before the start was recorded waits for it.
 */
export function createSideViewMessageTracker(appSessionId: string, cwd: string | null) {
  const turn = { announced: false };
  const starts = new Map<string, { call: AsideCall; promise: Promise<void> }>();
  return {
    onToolUse(toolUseId: string, toolName: string, input: unknown): void {
      const call = classifyToolCall(toolName, input, cwd);
      if (!call) return;
      const existing = starts.get(toolUseId);
      if (existing) {
        // Codex repeats the same running call row; Gemini may fill `code` on a later update.
        if (replCallGainedInfo(existing.call, call)) {
          existing.call = call;
          existing.promise = existing.promise.then(() => {
            getTracker().updateCall(toolUseId, call);
          });
        }
        return;
      }
      const promise = getTracker().before(toolUseId, appSessionId, call, turn, { wait: false }).catch((error) => {
        console.warn('[side-view] before-call tracking failed:', (error as Error)?.message || error);
      });
      starts.set(toolUseId, { call, promise });
    },
    async onToolResult(toolUseId: string, response: unknown): Promise<void> {
      const started = starts.get(toolUseId);
      if (!started) return;
      starts.delete(toolUseId);
      await started.promise;
      try {
        await getTracker().after(toolUseId, response);
      } catch (error) {
        console.warn('[side-view] after-call tracking failed:', (error as Error)?.message || error);
      }
    },
    newTurn(): void {
      turn.announced = false;
    },
    turnEnd(): void {
      onSideViewTurnEnd(appSessionId);
    },
  };
}

function toolResponseFailed(response: unknown): boolean {
  if (!response || typeof response !== 'object') return false;
  return (response as { isError?: unknown; is_error?: unknown }).isError === true
    || (response as { isError?: unknown; is_error?: unknown }).is_error === true;
}

/**
 * PreToolUse / PostToolUse hooks for one turn. `appSessionId` resolves the app session
 * (it can be learned only after the turn starts). Every failure is swallowed: the side
 * view must never stop a tool call. Call `newTurn()` when a held process starts another
 * user turn so the side view can open again if it was closed in an earlier turn.
 */
export function createSideViewHooks(appSessionId: () => string | null): {
  PreToolUse: Array<{ matcher: string; timeout: number; hooks: Array<(input: HookInput) => Promise<Record<string, never>>> }>;
  PostToolUse: Array<{ matcher: string; hooks: Array<(input: HookInput) => Promise<Record<string, never>>> }>;
  newTurn(): void;
  turnEnd(): void;
} {
  const turn = { announced: false };
  const matcher = 'mcp__aside__repl|mcp__aside__exec|Bash';
  const chromeMatcher = `${BROWSER_TOOL_PREFIX}.*`;
  const isChromeTool = (name: string) => name.startsWith(BROWSER_TOOL_PREFIX);
  return {
    newTurn(): void {
      turn.announced = false;
    },
    turnEnd(): void {
      const sessionId = appSessionId();
      if (sessionId) onSideViewTurnEnd(sessionId);
    },
    PreToolUse: [{
      matcher,
      // Waiting for a person who holds the tab, or for another agent run, can take minutes.
      timeout: 1800,
      hooks: [async (input) => {
        try {
          const toolName = typeof input?.tool_name === 'string' ? input.tool_name : '';
          const cwd = typeof input?.cwd === 'string' ? input.cwd : null;
          const call = classifyToolCall(toolName, input?.tool_input, cwd);
          const sessionId = appSessionId();
          const toolUseId = typeof input?.tool_use_id === 'string' ? input.tool_use_id : null;
          if (call && sessionId && toolUseId) await getTracker().before(toolUseId, sessionId, call, turn);
        } catch (error) {
          console.warn('[side-view] before-call tracking failed:', (error as Error)?.message || error);
        }
        return {};
      }],
    }, {
      matcher: chromeMatcher,
      timeout: 1800,
      hooks: [async (input) => {
        try {
          const sessionId = appSessionId();
          const toolName = typeof input?.tool_name === 'string' ? input.tool_name : '';
          if (!sessionId || !isChromeTool(toolName)) return {};
          await beforeChromeCall(sessionId);
        } catch (error) {
          console.warn('[side-view] before naru Chrome call failed:', (error as Error)?.message || error);
        }
        return {};
      }],
    }],
    PostToolUse: [{
      matcher: chromeMatcher,
      hooks: [async (input) => {
        try {
          const sessionId = appSessionId();
          const toolName = typeof input?.tool_name === 'string' ? input.tool_name : '';
          if (!sessionId || !isChromeTool(toolName)) return {};
          afterChromeCall(sessionId, toolName, input?.tool_input, turn, { failed: toolResponseFailed(input?.tool_response) });
        } catch (error) {
          console.warn('[side-view] after naru Chrome call failed:', (error as Error)?.message || error);
        }
        return {};
      }],
    }, {
      matcher,
      hooks: [async (input) => {
        try {
          const toolUseId = typeof input?.tool_use_id === 'string' ? input.tool_use_id : null;
          if (toolUseId) await getTracker().after(toolUseId, input?.tool_response);
        } catch (error) {
          console.warn('[side-view] after-call tracking failed:', (error as Error)?.message || error);
        }
        return {};
      }],
    }],
  };
}

export type SideViewState = {
  view: { open: boolean; width: number | null; tab: string | null; follow: boolean } | null;
  /** A still of the last worked-on tab exists (GET …/last-scene). */
  lastScene: { tab: string; at: string } | null;
  tabs: Array<{ id: string; browser: string; owner: SessionTabOwner; closed: boolean; lastActive: string }>;
  /** §15.6: a desktop app lends this conversation its real browser pane (Claude's browser tools work there). */
  pane: { linked: boolean; computer: string | null };
};

/**
 * Marks the session's tabs that are no longer open in Aside as closed. Claude's tabs
 * close when its Aside connection ends, after the last tool call that could have
 * noticed. A slow or absent Aside leaves the rows as they are.
 */
async function noticeClosedTabs(sessionId: string): Promise<void> {
  try {
    syncChromeTabs(sessionId, 'claude');
  } catch {
    /* naru Chrome off */
  }
  const open = sideViewDb.listTabs(sessionId).filter((row) => row.browser === ASIDE && !row.closed_at);
  if (open.length === 0) return;
  const listed = await Promise.race([
    sharedAsideAdapter().listTabs().then((tabs) => new Set(tabs.map((tab) => tab.id.toUpperCase()))).catch(() => null),
    new Promise<null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 2000);
      timer.unref?.();
    }),
  ]);
  if (!listed) return;
  for (const row of open) {
    if (!listed.has(row.target_id)) sideViewDb.closeTab(sessionId, ASIDE, row.target_id, iso());
  }
}

export async function readSideViewChecked(sessionId: string): Promise<SideViewState> {
  await noticeClosedTabs(sessionId);
  autoClose.evaluate(sessionId, { immediate: true });
  return readSideView(sessionId);
}

export function readSideView(sessionId: string): SideViewState {
  const view = sideViewDb.getView(sessionId);
  const scene = lastScenes.get(sessionId);
  return {
    view: view ? { open: view.open === 1, width: view.width, tab: view.tab, follow: view.follow === 1 } : null,
    lastScene: scene ? { tab: scene.tabId, at: scene.at } : null,
    tabs: sideViewDb.listTabs(sessionId).map((row) => ({
      id: row.target_id,
      browser: row.browser,
      owner: row.owner,
      closed: Boolean(row.closed_at),
      lastActive: row.last_active,
    })),
    pane: { linked: Boolean(paneLinkFor(sessionId)), computer: paneLinkFor(sessionId)?.computer ?? null },
  };
}

export function writeSideView(sessionId: string, view: { open: boolean; width: number | null; tab: string | null; follow: boolean }): void {
  const prev = sideViewDb.getView(sessionId);
  // Closing, opening manually from closed, or pinning a specific tab hands control to the user.
  if (!view.open || prev?.open !== 1 || !view.follow) autoClose.clear(sessionId);
  sideViewDb.saveView(sessionId, view, iso());
}
