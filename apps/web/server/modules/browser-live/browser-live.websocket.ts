import { WebSocket, type RawData } from 'ws';

import { sideViewDb } from '@/modules/database/index.js';
import type { AuthenticatedWebSocketRequest } from '@/shared/types.js';

import { AsideAdapter, type BrowserAdapter } from './aside.adapter.js';
import { isInput, parseClientMessage, type OpenMessage } from './browser-live.protocol.js';
import { chooseTab, errorText, liveErrorCode, LiveTabs, MAX_VIEWERS_PER_TAB, setLiveMachineName, Viewer, type LiveTab } from './browser-live.service.js';
import { loginTab, preserveLoginTab, savedLoginTab } from './login-tab.js';
import { ChromeAdapter } from './chrome.adapter.js';
import {
  finishHandoff,
  getHandoff,
  isOpenStatus,
  markHandoffUser,
  markHandoffWaiting,
  onHandoffChanged,
  thisMachineName,
  type HandoffView,
} from './browser-login.service.js';

/**
 * naru (M13, docs/specs/browser-login.md §6.5): the `/browser-live` socket.
 * Authenticated like `/shell` (JWT + the Host/Origin guard, both before this
 * runs). The protocol is documented in browser-live.protocol.ts.
 *
 * The log gets only kinds and counts — never tab addresses, typed text, keys or
 * frames — and errors are logged by code only.
 */

export type BrowserLiveDependencies = {
  /** The app session's Claude turn is running (chatRunRegistry.isProcessing). */
  isAgentBusy(sessionId: string): boolean;
  /** For tests: a fake browser instead of Aside / naru Chrome. */
  createAdapter?(browser: LiveBrowser): BrowserAdapter;
};

export type LiveBrowser = 'aside' | 'chrome';
const BROWSERS = new Set<string>(['aside', 'chrome']);

/** One set of live tabs per browser on this computer (Aside, naru Chrome). */
const live = new Map<LiveBrowser, LiveTabs>();
let unsubscribe: (() => void) | null = null;

/**
 * naru (M17, side-view.md §5.2): one Aside connection for the live view and the side
 * view's tab tracking. `close()` only stops its process; the next call starts a new one.
 */
let sharedAside: AsideAdapter | null = null;
export function sharedAsideAdapter(): AsideAdapter {
  sharedAside ??= new AsideAdapter();
  return sharedAside;
}

/** A tab this session opened is held by a person in its side view (Claude's browser calls wait). */
export function isHeldInSession(sessionId: string): boolean {
  for (const set of live.values()) {
    for (const viewer of set.viewers()) {
      if (viewer.side && viewer.pausesClaude && viewer.sessionId === sessionId && viewer.tab?.lock.holder === viewer.id) return true;
    }
  }
  return false;
}

/** Whether `tabId` is one of the tabs this session opened or borrowed in `browser`. */
function isSessionTab(sessionId: string | null, browser: LiveBrowser, tabId: string): boolean {
  if (!sessionId) return false;
  try {
    return sideViewDb.listTabs(sessionId).some((row) => row.browser === browser && row.target_id === tabId);
  } catch {
    return false;
  }
}

/**
 * (M17 §16) The session's tabs changed while its side view is open: send the new list, or the
 * view knows only the tabs there were when it connected. Never throws.
 */
export async function refreshSideTabs(sessionId: string): Promise<void> {
  const set = live.get('aside');
  const viewers = set?.viewers().filter((viewer) => viewer.side && viewer.sessionId === sessionId) ?? [];
  if (!set || viewers.length === 0) return;
  try {
    const list = (await set.listTabs()).filter((item) => isSessionTab(sessionId, 'aside', item.id));
    for (const viewer of viewers) viewer.events.json({ type: 'tabs', tabs: list });
  } catch { /* Aside off or slow: the next change tries again */ }
}

function liveTabs(browser: LiveBrowser, deps: BrowserLiveDependencies): LiveTabs {
  const existing = live.get(browser);
  if (existing) return existing;
  setLiveMachineName(thisMachineName());
  const adapter = deps.createAdapter?.(browser) ?? (browser === 'chrome' ? new ChromeAdapter() : sharedAsideAdapter());
  const tabs = new LiveTabs(adapter, {
    isAgentBusy: (sessionId) => Boolean(sessionId && deps.isAgentBusy(sessionId)),
    isHandoffWaiting: (handoffId) => {
      if (!handoffId) return false;
      const handoff = getHandoff(handoffId);
      return Boolean(handoff && isOpenStatus(handoff.status));
    },
    onTake: (viewer) => {
      if (viewer.handoffId) markHandoffUser(viewer.handoffId);
    },
    onRelease: (viewer) => {
      if (viewer.handoffId) markHandoffWaiting(viewer.handoffId);
    },
  });
  live.set(browser, tabs);
  // A card button (or another device) ended the handoff a viewer has open.
  unsubscribe ??= onHandoffChanged((view: HandoffView) => {
    for (const set of live.values()) {
      for (const viewer of set.viewers()) {
        if (viewer.handoffId !== view.id) continue;
        viewer.events.json({ type: 'handoff', id: view.id, status: view.status });
        if (!isOpenStatus(view.status)) viewer.tab?.cede(viewer);
      }
    }
  });
  return tabs;
}

/** Commit the identity of a live tab, never the transient login URL or a guessed ID. */
export async function resolveLiveTab(browser: LiveBrowser, hint: string, openerTab?: string, sessionId?: string): Promise<string | null> {
  const adapter = browser === 'aside' ? sharedAsideAdapter() : new ChromeAdapter();
  const list = await adapter.listTabs();
  const tab = loginTab(list, hint);
  if (!tab) return null;
  if (browser === 'aside') {
    const opener = list.find(t => t.id === openerTab) ?? null;
    if (openerTab && (!opener || opener.id === tab.id)) return null;
    const own = sessionId ? sideViewDb.listTabs(sessionId).filter(t => t.browser === 'aside' && !t.closed_at).map(t => t.target_id) : [];
    await preserveLoginTab(tab, opener, own);
  }
  return tab.id;
}

/** Server shutdown: stop capturing, close the Aside process and naru Chrome's screencasts. */
export function closeBrowserLive(): void {
  unsubscribe?.();
  unsubscribe = null;
  for (const set of live.values()) set.close();
  live.clear();
}

/** For tests: forget the shared tabs so the next connection makes a new adapter. */
export function resetBrowserLiveForTest(): void {
  closeBrowserLive();
}

function readUserId(request: AuthenticatedWebSocketRequest): number | null {
  const user = request.user as { id?: unknown; userId?: unknown } | undefined;
  const id = Number(user?.id ?? user?.userId);
  return Number.isInteger(id) ? id : null;
}


export function handleBrowserLiveConnection(ws: WebSocket, request: AuthenticatedWebSocketRequest, deps: BrowserLiveDependencies): void {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const requested = url.searchParams.get('browser') || 'aside';
  const userId = readUserId(request);
  const json = (message: Record<string, unknown>) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  };
  const fail = (code: string, closeCode?: number) => {
    json({ type: 'error', code, message: errorText(code) });
    if (closeCode) ws.close(closeCode, code);
  };

  if (!BROWSERS.has(requested)) {
    fail('browser_unsupported', 1008);
    return;
  }
  let browser = requested as LiveBrowser;
  const codeOf = (error: unknown) => liveErrorCode(error, browser);

  let tabs: LiveTabs;
  let viewer: Viewer | null = null;
  let opened = false;
  let closed = false;
  let lastRefusal = 0;
  let badMessages = 0;
  const openTimer = setTimeout(() => {
    if (!opened) ws.close(1008, 'open expected');
  }, 15_000);
  openTimer.unref?.();

  const sink = {
    send: (data: Buffer, done: (error?: Error) => void) => ws.send(data, { binary: true }, done),
    isOpen: () => ws.readyState === WebSocket.OPEN,
  };

  const sendReady = (tab: LiveTab, current: Viewer, handoff: HandoffView | null, list: Awaited<ReturnType<LiveTabs['listTabs']>>) => {
    const meta = tab.meta;
    const listed = list.find((item) => item.id === tab.tabId);
    json({
      type: 'ready',
      viewport: meta?.viewport ?? null,
      dpr: meta?.dpr ?? 1,
      // The side view lists only the session's own tabs, never the user's others.
      tabs: current.side ? list.filter((item) => isSessionTab(current.sessionId, browser, item.id)) : list,
      tab: { id: tab.tabId, url: meta?.url ?? listed?.url ?? '', title: meta?.title ?? listed?.title ?? '' },
      control: tab.controlState(current),
      you: current.id,
      handoff: handoff ? { id: handoff.id, status: handoff.status, site: handoff.site, whyText: handoff.whyText } : null,
      machine: thisMachineName(),
      browser,
      // (M17) This server shrinks frames to a viewer's `fit`: a client sends it only when it sees this.
      fit: true,
    });
  };

  /** Puts the viewer on a tab: read its size first, then `ready`, then frames. */
  const attach = async (current: Viewer, tabId: string, handoff: HandoffView | null, list: Awaited<ReturnType<LiveTabs['listTabs']>>): Promise<boolean> => {
    const tab = tabs.get(tabId);
    if (tab.viewers.size >= MAX_VIEWERS_PER_TAB) {
      fail('too_many_viewers');
      return false;
    }
    let first: Buffer | undefined;
    try {
      if (handoff) first = await tab.firstPicture(current.quality);
      else await tab.prime(current.quality);
    } catch (error) {
      if (tab.viewers.size === 0) tab.stop();
      const code = codeOf(error);
      if (handoff && code === 'tab_gone') fail('login_tab_gone', 1008);
      else fail(code);
      return false;
    }
    if (handoff && !isOpenStatus(getHandoff(handoff.id)?.status ?? 'cancelled')) {
      if (tab.viewers.size === 0) tab.stop();
      fail('handoff_closed', 1008);
      return false;
    }
    if (closed || ws.readyState !== WebSocket.OPEN) {
      if (tab.viewers.size === 0) tab.stop();
      return false;
    }
    sendReady(tab, current, handoff, list);
    if (!tab.join(current, first)) {
      fail('too_many_viewers');
      return false;
    }
    return true;
  };

  const open = async (message: OpenMessage) => {
    let handoff: HandoffView | null = null;
    if (message.handoff) {
      handoff = getHandoff(message.handoff);
      if (!handoff || (message.session && handoff.sessionId !== message.session)) return fail('no_handoff', 1008);
      if (!isOpenStatus(handoff.status)) return fail('handoff_closed', 1008);
      // Older Android clients always requested Aside, even for a Chrome notification.
      if (!BROWSERS.has(handoff.browser)) return fail('browser_unsupported', 1008);
      browser = handoff.browser as LiveBrowser;
    }
    tabs = liveTabs(browser, deps);
    const sessionId = handoff?.sessionId ?? message.session;
    let list;
    try {
      list = await tabs.listTabs();
    } catch (error) {
      fail(codeOf(error), 1011);
      return;
    }
    if (closed) return;
    const chosen = handoff ? savedLoginTab(list, handoff.tab) : chooseTab(list, message.tab);
    if (!chosen) {
      if (handoff) return fail('login_tab_gone', 1008);
      return fail('tab_gone', 1011);
    }
    // M17: the side view may take a tab of its own session while Claude works (Claude then waits).
    const side = message.side && isSessionTab(sessionId, browser, chosen.id);
    const current = new Viewer(sink, { json }, sessionId, handoff && isOpenStatus(handoff.status) ? handoff.id : null, message.quality, side);
    viewer = current;
    if (!(await attach(current, chosen.id, handoff, list))) {
      viewer = null;
      if (ws.readyState === WebSocket.OPEN) ws.close(1011, 'not attached');
      return;
    }
    console.log('[browser-live] viewer joined', { browser, viewers: current.tab?.viewers.size ?? 0, handoff: Boolean(current.handoffId), side: current.side });
  };

  const handle = async (raw: RawData, isBinary: boolean) => {
    if (closed) return;
    if (isBinary) {
      fail('bad_message');
      return;
    }
    const parsed = parseClientMessage(raw, viewer?.tab?.meta?.viewport ?? null);
    if (!parsed.ok) {
      badMessages += 1;
      fail('bad_message');
      if (badMessages > 50) ws.close(1008, 'too many bad messages');
      return;
    }
    const message = parsed.message;
    if (!opened) {
      if (message.type !== 'open') {
        fail('bad_message');
        return;
      }
      opened = true;
      clearTimeout(openTimer);
      await open(message);
      return;
    }
    const current = viewer;
    const tab = current?.tab;
    if (!current || !tab) return;

    if (isInput(message)) {
      if (!tab.input(current, message)) {
        current.count('dropped');
        const now = Date.now();
        if (now - lastRefusal > 3000) {
          lastRefusal = now;
          const busy = tab.takeContext(current);
          fail(busy.agentBusy && !busy.handoffWaiting ? 'agent_busy' : 'not_holder');
        }
      }
      return;
    }
    switch (message.type) {
      case 'move':
        tab.hover(current, message.x, message.y);
        return;
      case 'resize': {
        // Only a naru Chrome tab the person opened in this session's side view follows its size.
        const own = current.side && browser === 'chrome' && current.sessionId
          && sideViewDb.listTabs(current.sessionId).some((row) => row.browser === 'chrome' && row.target_id === tab.tabId && row.owner === 'user');
        if (!own) return;
        try {
          await tab.resize(message.width, message.height);
        } catch (error) {
          fail(codeOf(error));
        }
        return;
      }
      case 'fit':
        tab.setFit(current, { w: message.w, h: message.h });
        return;
      case 'take': {
        const result = tab.take(current, message.soft === true);
        if (!result.ok) fail(result.code);
        return;
      }
      case 'cede':
        tab.cede(current);
        return;
      case 'clip': {
        const gen = tab.setClip(current, message.clip);
        json({ type: 'clip', clip: current.clip, gen });
        return;
      }
      case 'switchTab': {
        let list;
        try {
          list = await tabs.listTabs();
        } catch (error) {
          fail(codeOf(error));
          return;
        }
        if (!list.some((item) => item.id === message.id)) {
          fail('tab_gone');
          return;
        }
        if (message.id === tab.tabId) return;
        // The side view shows only the session's own tabs.
        if (current.side && !isSessionTab(current.sessionId, browser, message.id)) {
          fail('tab_gone');
          return;
        }
        tab.leave(current);
        current.clip = null;
        current.clipGen = 0;
        const handoff = current.handoffId ? getHandoff(current.handoffId) : null;
        if (!(await attach(current, message.id, handoff, list))) ws.close(1011, 'not attached');
        return;
      }
      case 'done':
      case 'fail': {
        if (!current.handoffId) {
          fail('no_handoff');
          return;
        }
        const result = finishHandoff(current.handoffId, message.type === 'done' ? 'done' : 'failed', { userId });
        if (!result.ok) fail('handoff_closed');
        return;
      }
      default:
        return;
    }
  };

  // One message at a time per connection, in order (open is async).
  let chain: Promise<void> = Promise.resolve();
  ws.on('message', (raw, isBinary) => {
    chain = chain.then(() => handle(raw, isBinary)).catch((error) => {
      console.warn('[browser-live] message failed', { code: codeOf(error) });
    });
  });

  ws.on('close', () => {
    closed = true;
    clearTimeout(openTimer);
    const current = viewer;
    viewer = null;
    if (current) {
      current.tab?.leave(current);
      console.log('[browser-live] viewer left', { browser, input: current.summary() });
    }
  });
  ws.on('error', () => undefined);
}
