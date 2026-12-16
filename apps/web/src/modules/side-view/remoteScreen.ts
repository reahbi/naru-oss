import { browserPaneBridge } from '@/modules/side-view/desktopBrowser';
import { setOpen } from '@/modules/side-view/sideViewStore';

/**
 * naru (docs/specs/computer-screen.md §10, §12): opening a computer's screen from the header's
 * [원격] button. It is not a web page to browse, so it gets a window of its own, apart from
 * the side browser: the desktop app makes one (no address bar, no tools; one per computer),
 * a plain browser opens a popup window. The viewer refuses to be framed, so it is never
 * embedded in naru's page. Only a desktop app from before §12 still shows it as a tab of the
 * side browser.
 */

/** Tells the side view to show its browser (and not the phone or an agent's tab). */
export const SHOW_SIDE_BROWSER_EVENT = 'naru:side-view-show-browser';

export type OpenedIn = 'app-window' | 'side-browser' | 'window';

type RemoteScreenBridge = { open(options: { key: string; url: string; title: string }): Promise<string> };

/** The desktop app's own-window bridge; null in a browser or an older app. */
export function remoteScreenBridge(scope: unknown = typeof window === 'undefined' ? undefined : window): RemoteScreenBridge | null {
  const bridge = (scope as { naruDesktop?: { remoteScreen?: RemoteScreenBridge } } | undefined)?.naruDesktop?.remoteScreen;
  return bridge && typeof bridge.open === 'function' ? bridge : null;
}

type Deps = {
  appWindow?: RemoteScreenBridge | null;
  bridge?: ReturnType<typeof browserPaneBridge>;
  openWindow?: (url: string, name: string, features: string) => unknown;
};

export function openComputerScreen(
  url: string,
  target: { sessionId: string | null; computerId: string | null; title: string },
  deps: Deps = {},
): OpenedIn {
  const key = target.computerId ?? 'local';
  const appWindow = deps.appWindow === undefined ? remoteScreenBridge() : deps.appWindow;
  if (appWindow) {
    void appWindow.open({ key, url, title: target.title }).catch(() => undefined);
    return 'app-window';
  }
  const bridge = deps.bridge === undefined ? browserPaneBridge() : deps.bridge;
  const { sessionId } = target;
  if (bridge && sessionId) {
    void bridge.open(sessionId, url, { newTab: true }).then(() => bridge.focus(sessionId)).catch(() => undefined);
    setOpen(sessionId, true);
    window.dispatchEvent(new CustomEvent(SHOW_SIDE_BROWSER_EVENT, { detail: { sessionId } }));
    return 'side-browser';
  }
  // One window per computer: a second press brings the same window back.
  const open = deps.openWindow ?? ((address, name, features) => window.open(address, name, features));
  open(url, `naru-screen-${key}`, 'popup,width=1440,height=900');
  return 'window';
}
