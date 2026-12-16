import i18n from '@/modules/i18n/config';
import { LOCAL_COMPUTER_ID } from '@/shared/naruComputer';

/**
 * naru (M17, docs/specs/side-view.md §15): the desktop app's real browser pane, as seen
 * from the page. The app (electron/naru/host-preload.cjs) exposes `window.naruDesktop
 * .browserPane`; in a plain browser it is missing and the side view keeps its live frames.
 */

export type PaneTab = {
  id: string;
  url: string;
  title: string;
  favicon: string | null;
  loading: boolean;
  error: { code: number; description: string; url: string } | null;
  zoom: number;
  asleep: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
};

export type Viewport = 'desktop' | 'tablet' | 'phone';

export type PaneState = {
  sessionId: string;
  /** The pane's localhost is this computer's own (no tunnel). */
  local: boolean;
  target: string | null;
  viewport: Viewport;
  activeId: string | null;
  /** Claude acted in this pane in the last few seconds. */
  agent?: boolean;
  /** [메모] is on. */
  memo?: boolean;
  /** naru (T3a): active design mode when memo picker is running. */
  memoMode?: 'annotate' | 'grab' | null;
  memoCount?: number;
  tabs: PaneTab[];
};

export type PaneRect = { x: number; y: number; width: number; height: number };

export type PaneElementInfo = {
  tag: string;
  selector: string;
  text: string;
  name: string;
  role: string;
  css?: Record<string, string> | null;
};

/** A note the person left on the page with [메모] (electron/naru/browser-pane-memo.js). */
export type PaneMemo = {
  number: number;
  note: string;
  kind: 'element' | 'area' | 'grab';
  url: string;
  title: string;
  viewport: { width: number; height: number };
  /** Where the page was scrolled when the memo was saved (older desktop apps leave it out). */
  scroll?: { x: number; y: number };
  /** The spot in viewport coordinates (CSS px). */
  rect: { x: number; y: number; width: number; height: number };
  element: PaneElementInfo | null;
  /** naru (T3a): additional elements picked with Shift+Click multi-select. */
  extraElements?: PaneElementInfo[];
  /** naru (T3a): localhost-only React component stack and source file:line. */
  react?: { components: string[]; source?: string | null };
  /** A password box was there (it is greyed in the pictures). */
  password: boolean;
  /** PNG data URL of a close-up around the spot, or null (the capture failed). */
  picture: string | null;
  /** JPEG data URL of the whole viewport with this memo's pin and the earlier ones (newer desktop apps). */
  page?: string | null;
  /** Page-picture pixels per CSS pixel (about 1.6 for a narrow side view on a Retina Mac, under 1 when wide). */
  pageScale?: number;
};

export type PaneCommand =
  | { sessionId: string; name: 'focus-address' | 'toggle-side' | 'toggle-wide' | 'escape' | 'draw-mode' }
  | { sessionId: string; name: 'memo'; memo: PaneMemo };

export type BrowserPaneBridge = {
  version: number;
  /** Makes the conversation's pane and lends it to Claude (no showing). */
  ensure?(options: { sessionId: string; tunnelPath: string }): Promise<PaneState>;
  attach(options: { sessionId: string; tunnelPath: string }): Promise<PaneState>;
  detach(sessionId: string): Promise<void>;
  setRect(sessionId: string, rect: PaneRect | null): void;
  open(sessionId: string, url: string, options?: { newTab?: boolean }): Promise<string>;
  /**
   * 3: opens a link as if on the page's computer — in this computer's system browser,
   * with a localhost `redirect_uri` carried to the page's computer when that is another one.
   */
  openLink?(options: { url: string; tunnelPath: string }): Promise<{ forwardedPort: number | null }>;
  nav(sessionId: string, tabId: string | null, action: 'back' | 'forward' | 'reload' | 'hard-reload' | 'stop' | 'url', url?: string): Promise<void>;
  select(sessionId: string, tabId: string): Promise<void>;
  close(sessionId: string, tabId: string): Promise<void>;
  zoom(sessionId: string, step: number): Promise<void>;
  viewport(sessionId: string, mode: Viewport): Promise<void>;
  devtools(sessionId: string): Promise<void>;
  annotate?(sessionId: string, onOrMode: boolean | 'annotate' | 'grab'): Promise<boolean>;
  /** Restores persistent page comment pins on the active tab (T3c). */
  restorePins?(sessionId: string, pins: Array<{ number: number; selector?: string | null; xPct?: number | null; yPct?: number | null; status?: string }>): Promise<number>;
  /** Takes the memo pins off the page and starts numbering at 1 again (the batch went). */
  clearMemos?(sessionId: string): Promise<void>;
  /** Takes one memo's pin off the page (dropped from the batch). */
  removeMemo?(sessionId: string, number: number): Promise<void>;
  focus(sessionId: string): Promise<void>;
  capture(sessionId: string): Promise<string | null>;
  onState(callback: (state: PaneState) => void): () => void;
  onCommand(callback: (command: PaneCommand) => void): () => void;
};

export function browserPaneBridge(scope: unknown = typeof window === 'undefined' ? undefined : window): BrowserPaneBridge | null {
  const bridge = (scope as { naruDesktop?: { browserPane?: BrowserPaneBridge } } | undefined)?.naruDesktop?.browserPane;
  return bridge && typeof bridge.attach === 'function' ? bridge : null;
}

const pagesOf = new Map<string, number>();
/** Remembers how many pages (not blank tabs) a conversation has open in the app's browser; returns it. */
export function notePane(state: PaneState): number {
  const count = state.tabs.filter((tab) => tab.url && tab.url !== 'about:blank').length;
  pagesOf.set(state.sessionId, count);
  return count;
}
export const panePages = (sessionId: string): number => pagesOf.get(sessionId) ?? 0;

/** The tunnel to the conversation's computer: this server's own, or another computer's through the hub. */
export function tunnelPathFor(computerId: string | null | undefined): string {
  return computerId && computerId !== LOCAL_COMPUTER_ID ? `/c/${encodeURIComponent(computerId)}/side-view-tunnel` : '/side-view-tunnel';
}

/** Elements of naru's own that float over the page (menus, dialogs, popovers). */
const OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-radix-popper-content-wrapper]',
  '[data-naru-overlay]',
].join(',');

const intersects = (a: DOMRect | PaneRect, b: DOMRect | PaneRect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * True when one of naru's menus or dialogs overlaps the pane. The real pane is drawn
 * above the whole page, so it must step aside (a still stands in) while one is open.
 */
export function overlayCovers(stage: PaneRect, root: ParentNode = document, inside: Element | null = null): boolean {
  for (const element of root.querySelectorAll(OVERLAY_SELECTOR)) {
    if (inside && inside.contains(element)) continue;
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    if (intersects(box, stage)) return true;
  }
  return false;
}

/** Shown in the address box: the address without the noise of a plain http/https prefix for localhost. */
export function displayUrl(url: string): string {
  if (!url || url === 'about:blank') return '';
  return url;
}

const RECENT_KEY = 'naru.browserPane.recent';
const RECENT_MAX = 8;

export function readRecent(storage: Pick<Storage, 'getItem'> | null = safeStorage()): string[] {
  try {
    const parsed = JSON.parse(storage?.getItem(RECENT_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberRecent(url: string, storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()): string[] {
  if (!/^https?:\/\//i.test(url)) return readRecent(storage);
  let origin: string;
  try {
    const parsed = new URL(url);
    origin = `${parsed.origin}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return readRecent(storage);
  }
  const next = [origin, ...readRecent(storage).filter((value) => value !== origin)].slice(0, RECENT_MAX);
  try {
    storage?.setItem(RECENT_KEY, JSON.stringify(next));
  } catch { /* storage full or blocked: the list is a convenience */ }
  return next;
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/** A localhost address that did not answer: most likely its test server is off. */
export function serverDown(error: PaneTab['error']): boolean {
  if (!error) return false;
  // -102 refused (this computer), -120 the tunnel's SOCKS refusal (another computer), -130 tunnel down.
  return /^(localhost|127\.|\[::1\])/i.test(hostOf(error.url))
    && [-100, -101, -102, -118, -120, -130, -324].includes(error.code);
}

/**
 * The words [서버 켜고 여기 띄우기] sends to the conversation's AI, as the person's own
 * message: it finds and starts the project's dev server and opens it in this pane
 * (the pane tools and their instructions are already on the turn, PANE_TOOL_INSTRUCTIONS).
 */
export function startServerRequest(failedUrl?: string | null): string {
  const host = failedUrl ? hostOf(failedUrl) : '';
  return [
    host
      ? i18n.t('chat:naruSideView.pane.startServerPromptHost', { host })
      : i18n.t('chat:naruSideView.pane.startServerPromptDefault'),
    i18n.t('chat:naruSideView.pane.startServerPromptTail'),
  ].join(' ');
}

/** A short line for a failed load, in words a non-developer reads. */
export function failureText(error: PaneTab['error'], computerName: string | null): string {
  if (!error) return '';
  const host = hostOf(error.url);
  if (error.code === -1) return i18n.t('chat:naruSideView.pane.failureCrashed');
  if (serverDown(error)) {
    return computerName
      ? i18n.t('chat:naruSideView.pane.failureServerDownOn', { computer: computerName, host })
      : i18n.t('chat:naruSideView.pane.failureServerDown', { host });
  }
  if (error.code === -105) return i18n.t('chat:naruSideView.pane.failureNotFound', { host: host || i18n.t('chat:naruSideView.pane.thatAddress') });
  if (error.code === -106) return i18n.t('chat:naruSideView.pane.failureOffline');
  return i18n.t('chat:naruSideView.pane.failureGeneric', { host: host || i18n.t('chat:naruSideView.pane.thePage'), description: error.description });
}

/** A data: URL from the app → a File the composer can attach. */
export function dataUrlToFile(dataUrl: string, name: string): File | null {
  const match = /^data:([^;,]+);base64,(.*)$/.exec(dataUrl);
  if (!match) return null;
  const bytes = Uint8Array.from(atob(match[2]), (char) => char.charCodeAt(0));
  return new File([bytes], name, { type: match[1] });
}
