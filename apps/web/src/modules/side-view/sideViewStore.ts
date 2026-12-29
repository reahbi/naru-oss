import { useSyncExternalStore } from 'react';

import { authenticatedFetch } from '@/shared/api';
import { panePages } from '@/modules/side-view/desktopBrowser';

/**
 * naru (M17, docs/specs/side-view.md §5.1): the side view's state per session —
 * open or closed, width, which tab it shows, whether it follows Claude — kept on the
 * session's own computer (the hub relays the call by the session id in the path), so
 * the desktop app and a browser on another computer find the same state. The tab
 * list holds ids and owners only; titles come from the live connection.
 */

export type SideTabOwner = 'claude' | 'agent' | 'borrowed' | 'user';
export type SideTab = { id: string; browser: string; owner: SideTabOwner; closed: boolean; lastActive: string };

export type SideEntry = {
  loaded: boolean;
  open: boolean;
  width: number | null;
  /** The tab picked by hand (follow off), or the last one followed. */
  tab: string | null;
  follow: boolean;
  tabs: SideTab[];
  /** The tab the last event said Claude or the agent worked on. */
  focus: string | null;
  /** When screen work last happened in this session (ms), for the handle's dot. */
  lastWorkAt: number | null;
  /** A still of the last worked-on tab exists on the server (its `at` changes with each new one). */
  lastScene: { tab: string; at: string } | null;
};

export type SideViewEvent = {
  kind: 'side_view';
  sessionId: string;
  reason: 'work' | 'tabs' | 'close';
  turnStart: boolean;
  focus: string | null;
  agent: boolean;
  browser?: 'aside' | 'chrome';
};

const EMPTY: SideEntry = { loaded: false, open: false, width: null, tab: null, follow: true, tabs: [], focus: null, lastWorkAt: null, lastScene: null };

const entries = new Map<string, SideEntry>();
/** When the AI was last seen working on a tab (session → tab → ms): the view stays with a tab still being worked (§16). */
const workedAt = new Map<string, Map<string, number>>();
export const tabWorkedAt = (sessionId: string, tabId: string): number => workedAt.get(sessionId)?.get(tabId) ?? 0;
const listeners = new Set<() => void>();
const loading = new Map<string, Promise<void>>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

function emit(): void {
  for (const listener of listeners) listener();
}

function set(sessionId: string, patch: Partial<SideEntry>): SideEntry {
  const next = { ...(entries.get(sessionId) ?? EMPTY), ...patch };
  entries.set(sessionId, next);
  emit();
  return next;
}

export function getEntry(sessionId: string | null): SideEntry {
  if (!sessionId) return EMPTY;
  return entries.get(sessionId) ?? EMPTY;
}

const path = (sessionId: string) => `/api/side-view/sessions/${encodeURIComponent(sessionId)}`;
export const lastSceneUrl = (sessionId: string) => `${path(sessionId)}/last-scene`;

type ServerState = {
  view: { open: boolean; width: number | null; tab: string | null; follow: boolean } | null;
  tabs: SideTab[];
  lastScene?: { tab: string; at: string } | null;
};

/** Reads the session's state from its computer. Safe to call often: one request at a time per session. */
export function loadEntry(sessionId: string): Promise<void> {
  const running = loading.get(sessionId);
  if (running) return running;
  const request = (async () => {
    try {
      const response = await authenticatedFetch(path(sessionId));
      if (!response.ok) {
        set(sessionId, { loaded: true });
        return;
      }
      const body = await response.json() as ServerState;
      const view = body.view;
      set(sessionId, {
        loaded: true,
        tabs: Array.isArray(body.tabs) ? body.tabs : [],
        lastScene: body.lastScene ?? null,
        ...(view ? { open: view.open, width: view.width, tab: view.tab, follow: view.follow } : {}),
      });
    } catch {
      set(sessionId, { loaded: true });
    } finally {
      loading.delete(sessionId);
    }
  })();
  loading.set(sessionId, request);
  return request;
}

function save(sessionId: string, delayMs = 0): void {
  const existing = saveTimers.get(sessionId);
  if (existing) clearTimeout(existing);
  saveTimers.set(sessionId, setTimeout(() => {
    saveTimers.delete(sessionId);
    const entry = getEntry(sessionId);
    void authenticatedFetch(`${path(sessionId)}/view`, {
      method: 'PUT',
      body: JSON.stringify({ open: entry.open, width: entry.width, tab: entry.tab, follow: entry.follow }),
    }).catch(() => undefined);
  }, delayMs));
}

export function setOpen(sessionId: string, open: boolean): void {
  set(sessionId, { open });
  save(sessionId);
}

export function setWidth(sessionId: string, width: number): void {
  set(sessionId, { width: Math.round(width) });
  save(sessionId, 400);
}

/** Picked by hand: stop following. */
export function pickTab(sessionId: string, tabId: string): void {
  set(sessionId, { tab: tabId, follow: false });
  save(sessionId);
}

export function followAgain(sessionId: string): void {
  set(sessionId, { follow: true });
  save(sessionId);
}

/** A `side_view` frame from the chat socket. */
export function applyEvent(event: SideViewEvent): void {
  if (!event || event.kind !== 'side_view' || typeof event.sessionId !== 'string') return;
  if (event.reason === 'close') {
    // The desktop app may hold pages the person opened in its own browser pane: keep it open.
    if (panePages(event.sessionId) > 0) {
      setOpen(event.sessionId, true);
      void loadEntry(event.sessionId);
      return;
    }
    set(event.sessionId, { open: false });
    void loadEntry(event.sessionId).then(() => {
      if (panePages(event.sessionId) === 0) set(event.sessionId, { open: false });
    });
    return;
  }
  const before = getEntry(event.sessionId);
  const wasOpen = before.open;
  const hasKnownLiveAside = before.tabs.some((tab) => !tab.closed && tab.browser === 'aside' && (!event.focus || tab.id === event.focus));
  // When an Aside turn opens a closed panel before its live tab row is loaded here, wait for
  // `loadEntry` first so the desktop app mounts straight onto Aside instead of flashing an empty browser start page.
  const deferAsideOpen = Boolean(event.turnStart && !wasOpen && event.browser === 'aside' && !hasKnownLiveAside);
  const patch: Partial<SideEntry> = { lastWorkAt: Date.now() };
  // The server already saved "open" for a turn's first screen work (spec §5.1).
  if (event.turnStart && !deferAsideOpen) {
    patch.open = true;
    patch.follow = true;
  }
  if (event.focus) {
    patch.focus = event.focus;
    const times = workedAt.get(event.sessionId) ?? new Map<string, number>();
    times.set(event.focus, Date.now());
    workedAt.set(event.sessionId, times);
  }
  set(event.sessionId, patch);
  // The event names ids only; read the session's tab list again.
  void loadEntry(event.sessionId).then(() => {
    if (!event.turnStart) return;
    if (deferAsideOpen) {
      const loaded = getEntry(event.sessionId);
      const hasLiveAside = loaded.tabs.some((tab) => !tab.closed && tab.browser === 'aside');
      set(event.sessionId, hasLiveAside ? { open: true, follow: true } : { open: false });
      return;
    }
    set(event.sessionId, { open: true, follow: true });
  });
}

/** The tab the side view should show: the focus or newest open tab while following, else the one picked. */
export function shownTab(entry: SideEntry): string | null {
  const open = entry.tabs.filter((tab) => !tab.closed);
  // A tab picked by hand that has closed shows nothing any more: back to the work that goes on.
  const pickedClosed = open.length > 0 && entry.tabs.some((tab) => tab.id === entry.tab && tab.closed);
  if (entry.follow || pickedClosed) {
    if (entry.focus && open.some((tab) => tab.id === entry.focus)) return entry.focus;
    return open[0]?.id ?? entry.tabs[0]?.id ?? null;
  }
  return entry.tab ?? open[0]?.id ?? null;
}

export function hasScreen(entry: SideEntry): boolean {
  return entry.tabs.length > 0;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSideEntry(sessionId: string | null): SideEntry {
  return useSyncExternalStore(subscribe, () => getEntry(sessionId), () => getEntry(sessionId));
}

/** For tests. */
export function resetSideViewStore(): void {
  entries.clear();
  workedAt.clear();
  loading.clear();
  for (const timer of saveTimers.values()) clearTimeout(timer);
  saveTimers.clear();
  emit();
}

// --- naru Chrome in the side view (M17): the browser a person opens themselves ---

export type BrowserReadiness = { ready: boolean; enabled: boolean; installed: boolean; chromeFound: boolean; installing: boolean };

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
  return body;
}

/** Whether naru Chrome can open on the session's computer (Settings > Browser on, runtime installed). */
export async function fetchBrowserReadiness(sessionId: string): Promise<BrowserReadiness> {
  return readJson<BrowserReadiness>(await authenticatedFetch(`${path(sessionId)}/browser`));
}

/** [브라우저 준비하기]: turns Settings > Browser on and installs the runtime once (can take a minute or two). */
export async function prepareBrowser(sessionId: string): Promise<BrowserReadiness> {
  return readJson<BrowserReadiness>(await authenticatedFetch(`${path(sessionId)}/browser/prepare`, { method: 'POST', body: '{}' }));
}

/** Opens a naru Chrome tab the conversation owns (Claude can read it), at `url` when given. */
export async function openBrowser(sessionId: string, url: string | null): Promise<string> {
  const body = await readJson<{ tab: string }>(await authenticatedFetch(`${path(sessionId)}/browser`, { method: 'POST', body: JSON.stringify({ url }) }));
  set(sessionId, { open: true, follow: true, focus: body.tab });
  await loadEntry(sessionId);
  set(sessionId, { open: true, follow: true, focus: body.tab });
  return body.tab;
}

/** The address bar: go to `url`, back or reload. */
export async function navigateBrowser(sessionId: string, tab: string, action: { url?: string; back?: boolean; reload?: boolean }): Promise<void> {
  await readJson(await authenticatedFetch(`${path(sessionId)}/browser/navigate`, { method: 'POST', body: JSON.stringify({ tab, ...action }) }));
}
