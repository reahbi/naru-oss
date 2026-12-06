import { browserPaneBridge, tunnelPathFor } from '@/modules/side-view/desktopBrowser';

type LinkScope = Pick<Window, 'open'> & { naruDesktop?: unknown };

/** A CLI's sign-in address (an OAuth authorize page), not just any link it printed. */
export function looksLikeSignIn(uri: string): boolean {
  try {
    const url = new URL(uri);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return url.searchParams.has('client_id') || /\/(oauth2?|authorize|auth)(\/|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * naru (2026-12-05): a link from a terminal opens as if on the computer the terminal
 * runs on (the page's own server). The desktop app opens it in the real system browser
 * of the computer in front of the person — Google refuses sign-in in an app window — and,
 * when the terminal runs on another computer, carries the sign-in's localhost return
 * address (`redirect_uri`) to that computer. Elsewhere it is a plain new tab.
 */
export function openTerminalLink(uri: string, scope: LinkScope = window): void {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  const openTab = () => {
    scope.open(url.href, '_blank', 'noopener,noreferrer');
  };
  const bridge = browserPaneBridge(scope);
  if (!bridge?.openLink) {
    openTab();
    return;
  }
  bridge.openLink({ url: url.href, tunnelPath: tunnelPathFor(null) }).catch(openTab);
}
