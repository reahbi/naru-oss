import { useEffect } from 'react';

import { useWebSocket } from '@/shared/context/WebSocketContext';
import { applyEvent, loadEntry, setOpen, useSideEntry, type SideViewEvent } from '@/modules/side-view/sideViewStore';
import { browserPaneBridge, notePane, tunnelPathFor } from '@/modules/side-view/desktopBrowser';

/** naru (M17, docs/specs/side-view.md §5.1): the side view's sync and shortcut. */

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const SHORTCUT_LABEL = isMac ? '⌘\\' : 'Ctrl+\\';

/** Loads the open session's state and applies `side_view` frames from the chat socket. */
export function useSideViewSync(sessionId: string | null): void {
  const { subscribe } = useWebSocket();
  useEffect(() => subscribe((event) => {
    if ((event as { kind?: string } | null)?.kind === 'side_view') applyEvent(event as SideViewEvent);
  }), [subscribe]);
  useEffect(() => {
    if (sessionId) void loadEntry(sessionId);
  }, [sessionId]);
}

/**
 * (§15.6) In the desktop app, opening a conversation lends its real browser pane to Claude:
 * a browser tool call in that conversation then works in a tab the person sees here.
 */
export function useDesktopPaneLink(sessionId: string | null, computerId: string | null | undefined): void {
  useEffect(() => {
    const bridge = browserPaneBridge();
    if (!bridge?.ensure || !sessionId) return;
    void bridge.ensure({ sessionId, tunnelPath: tunnelPathFor(computerId) }).then(notePane).catch(() => undefined);
  }, [sessionId, computerId]);
}

/** ⌘\ (Ctrl+\ on Windows) opens or closes the open session's side view. */
export function useSideViewShortcut(sessionId: string | null, enabled: boolean): void {
  const entry = useSideEntry(sessionId);
  const available = enabled && Boolean(sessionId);
  useEffect(() => {
    if (!available || !sessionId) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '\\' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      setOpen(sessionId, !entry.open);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [available, sessionId, entry.open]);
}

