import { useCallback, useEffect, useRef, useState } from 'react';
import i18n from '@/modules/i18n/config';

import { browserLiveUrl, parseFrame, type ClipRect, type ControlState, type HandoffStatus, type LiveBrowser, type LiveTabInfo, type ServerMessage, type Viewport } from '@/modules/browser-live/protocol';

/**
 * naru (M13, docs/specs/browser-login.md §6.5, §6.6): one `/browser-live`
 * connection while the viewer is open. Frames become object URLs (the previous one
 * is released when the next is shown); a dropped connection is tried again after
 * 1, 2 and 4 seconds (browserless's schedule), except when the server said no.
 */

export type LiveOptions = {
  open: boolean;
  computerId?: string | null;
  sessionId?: string | null;
  handoffId?: string | null;
  tabHint?: string | null;
  quality?: number;
  browser?: LiveBrowser;
  /** The tab a dropped connection goes back to, when that is no longer `tabHint` (read at each try). */
  currentTab?: () => string | null;
  /** Opened by the side view on one of the session's own tabs (M17): it may take the tab while Claude works. */
  side?: boolean;
};

export type LiveState = {
  phase: 'connecting' | 'ready' | 'reconnecting' | 'closed';
  error: { code: string; message: string } | null;
  viewport: Viewport | null;
  dpr: number;
  tabs: LiveTabInfo[];
  tab: LiveTabInfo | null;
  control: ControlState | null;
  you: string | null;
  machine: string | null;
  browser: string | null;
  handoffStatus: HandoffStatus | null;
  frameUrl: string | null;
  frameNumber: number;
  clip: ClipRect | null;
  /** (M17) The page's cursor under this viewer's pointer while it holds the tab. */
  cursor: string | null;
  /** (M17) The computer shrinks frames to the size this viewer reports (`fit`); older servers do not. */
  fits: boolean;
};

const INITIAL: LiveState = {
  phase: 'connecting',
  error: null,
  viewport: null,
  dpr: 1,
  tabs: [],
  tab: null,
  control: null,
  you: null,
  machine: null,
  browser: null,
  handoffStatus: null,
  frameUrl: null,
  frameNumber: 0,
  clip: null,
  cursor: null,
  fits: false,
};

// The server closes with these when trying again would not help.
const FINAL_CLOSE_CODES = new Set([1008]);
const FINAL_ERRORS = new Set(['aside_missing', 'too_many_viewers', 'browser_unsupported', 'chrome_off', 'chrome_disabled']);
const RETRY_MS = [1000, 2000, 4000];
/** No `ready` this long after the socket opened: drop it and retry (the server gives up on Aside after 10 s). */
const READY_TIMEOUT_MS = 15_000;
const FIRST_PICTURE_MS = 12_000;
const ENDED_LOGIN = new Set(['tab_gone', 'login_tab_gone', 'no_handoff', 'handoff_closed']);

export function useBrowserLive(options: LiveOptions) {
  const [state, setState] = useState<LiveState>(INITIAL);
  const [revision, setRevision] = useState(0);
  const wsRef = useRef<WebSocket | null>(null);
  const urlRef = useRef<string | null>(null);
  const autoTakeRef = useRef(false);
  const { open, computerId, sessionId, handoffId, tabHint, quality, browser, side } = options;
  const currentTabRef = useRef(options.currentTab);
  useEffect(() => {
    currentTabRef.current = options.currentTab;
  });

  const send = useCallback((message: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    let stopped = false;
    let attempt = 0;
    let finalError = false;
    let readyTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    autoTakeRef.current = Boolean(handoffId);
    setState(INITIAL);

    const connect = () => {
      const url = browserLiveUrl(computerId, window.location, browser ?? 'aside');
      if (!url) {
        setState((prev) => ({ ...prev, phase: 'closed', error: { code: 'no_token', message: i18n.t('chat:naruBrowserLogin.noToken') } }));
        return;
      }
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;
      const current = () => !stopped && wsRef.current === ws;
      const clearWatch = () => {
        if (readyTimer) clearTimeout(readyTimer);
        readyTimer = null;
      };
      const disconnected = (code: number) => {
        if (!current()) return;
        clearWatch();
        wsRef.current = null;
        if (finalError || FINAL_CLOSE_CODES.has(code) || attempt >= (handoffId ? 1 : RETRY_MS.length)) {
          setState(prev => ({ ...prev, phase: 'closed', control: null,
            error: prev.error ?? (handoffId ? { code: 'no_picture', message: i18n.t('chat:naruBrowserLogin.noPicture') } : null) }));
          return;
        }
        setState(prev => ({ ...prev, phase: 'reconnecting', control: null }));
        retryTimer = setTimeout(connect, RETRY_MS[attempt++]);
      };
      // A socket can hang during the handshake, or say ready without delivering any pixels.
      // Don't wait for a close acknowledgement from a broken connection.
      const timeout = () => {
        if (!current()) return;
        if (handoffId) setState(prev => ({ ...prev, error: { code: 'no_picture', message: i18n.t('chat:naruBrowserLogin.noPicture') } }));
        disconnected(4000);
        ws.close(4000, 'no first picture');
      };
      readyTimer = setTimeout(timeout, handoffId ? FIRST_PICTURE_MS : READY_TIMEOUT_MS);
      ws.onopen = () => {
        if (!current()) return;
        ws.send(JSON.stringify({ type: 'open', tab: currentTabRef.current?.() ?? tabHint ?? null, handoff: handoffId ?? null, session: sessionId ?? null, quality: quality ?? 50, side: Boolean(side) }));
      };
      let lastShown = -1;
      ws.onmessage = async (event) => {
        if (!current()) return;
        if (event.data instanceof ArrayBuffer) {
          const frame = parseFrame(event.data);
          if (!frame) return;
          const next = URL.createObjectURL(new Blob([frame.jpeg], { type: 'image/jpeg' }));
          if (handoffId && readyTimer) {
            const probe = new Image();
            probe.src = next;
            try {
              await probe.decode();
            } catch {
              URL.revokeObjectURL(next);
              if (readyTimer) timeout();
              return;
            }
            if (!current() || lastShown >= frame.frameNumber) { URL.revokeObjectURL(next); return; }
            clearWatch();
            attempt = 0;
          }
          lastShown = frame.frameNumber;
          const previous = urlRef.current;
          urlRef.current = next;
          // A frame means the tab is there: a "tab_gone" from a capture that failed once no longer holds.
          setState((prev) => ({ ...prev, frameUrl: next, frameNumber: frame.frameNumber, error: prev.error?.code === 'tab_gone' ? null : prev.error }));
          if (previous) setTimeout(() => URL.revokeObjectURL(previous), 1000);
          return;
        }
        let message: ServerMessage;
        try {
          message = JSON.parse(String(event.data)) as ServerMessage;
        } catch {
          return;
        }
        switch (message.type) {
          case 'ready':
            if (!handoffId) { clearWatch(); attempt = 0; }
            setState((prev) => ({
              ...prev,
              phase: 'ready',
              error: null,
              viewport: message.viewport,
              dpr: message.dpr,
              tabs: message.tabs,
              tab: message.tab,
              control: message.control,
              you: message.you,
              machine: message.machine,
              browser: message.browser,
              handoffStatus: message.handoff?.status ?? null,
              clip: null,
              fits: message.fit === true,
            }));
            // A waiting handoff opened with [브라우저 열기] is taken right away (spec §6.5).
            if (autoTakeRef.current && (message.handoff?.status === 'waiting' || message.handoff?.status === 'user')) {
              ws.send(JSON.stringify({ type: 'take' }));
            }
            return;
          case 'tab':
            setState((prev) => ({
              ...prev,
              viewport: message.viewport ?? prev.viewport,
              dpr: message.dpr || prev.dpr,
              tab: { id: message.id, url: message.url, title: message.title },
              tabs: prev.tabs.map((tab) => (tab.id === message.id ? { ...tab, url: message.url, title: message.title } : tab)),
            }));
            return;
          case 'tabs':
            setState((prev) => ({ ...prev, tabs: message.tabs }));
            return;
          case 'control':
            setState((prev) => ({ ...prev, control: { holder: message.holder, by: message.by } }));
            return;
          case 'clip':
            setState((prev) => ({ ...prev, clip: message.clip }));
            return;
          case 'cursor':
            setState((prev) => (prev.cursor === message.cursor ? prev : { ...prev, cursor: message.cursor }));
            return;
          case 'handoff':
            setState((prev) => ({ ...prev, handoffStatus: message.status }));
            return;
          case 'error':
            // Once a picture was shown, a single capture can miss during a redirect.
            if (handoffId && message.code === 'tab_gone' && !readyTimer) return;
            if (handoffId && ENDED_LOGIN.has(message.code)) {
              const error = message.code === 'tab_gone'
                ? { code: 'login_tab_gone', message: i18n.t('chat:naruBrowserLogin.gone') }
                : { code: message.code, message: message.message };
              setState(prev => ({ ...prev, error, frameUrl: null }));
              disconnected(1008);
              ws.close();
              return;
            }
            if (FINAL_ERRORS.has(message.code)) finalError = true;
            setState((prev) => ({ ...prev, error: { code: message.code, message: message.message } }));
            return;
          default:
            return;
        }
      };
      ws.onclose = event => disconnected(event.code);
    };

    connect();
    return () => {
      stopped = true;
      if (readyTimer) clearTimeout(readyTimer);
      if (retryTimer) clearTimeout(retryTimer);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) ws.close();
      const last = urlRef.current;
      urlRef.current = null;
      if (last) URL.revokeObjectURL(last);
    };
  }, [open, computerId, sessionId, handoffId, tabHint, quality, browser, side, revision]);

  const retry = handoffId && state.phase === 'closed' && !ENDED_LOGIN.has(state.error?.code ?? '')
    ? () => setRevision(value => value + 1) : null;
  return { state, send, retry };
}
