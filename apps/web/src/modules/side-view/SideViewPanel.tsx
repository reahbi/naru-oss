import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Crosshair, Expand, Globe, Hand, Loader2, Maximize2, Minimize2, Plus, RotateCw, X } from 'lucide-react';

import { Button } from '@/shared/ui';
import { authenticatedFetch } from '@/shared/api';
import { cn } from '@/shared/utils';
import { BrowserLiveViewer, controlLabel, LiveStage, useBrowserLive } from '@/modules/browser-live';
import DesktopBrowserPane from '@/modules/side-view/DesktopBrowserPane';
import PhoneScreenPane from '@/modules/side-view/PhoneScreenPane';
import { browserPaneBridge, notePane, panePages } from '@/modules/side-view/desktopBrowser';
import { SHOW_SIDE_BROWSER_EVENT } from '@/modules/side-view/remoteScreen';
import { SHORTCUT_LABEL } from '@/modules/side-view/useSideView';
import { chooseSource, handSource, LINGER_MS, sourceOnAsideWork, sourceOnOpen, sourceOnPaneWork, steadyTab } from '@/modules/side-view/steadyView';
import {
  fetchBrowserReadiness,
  followAgain,
  lastSceneUrl,
  loadEntry,
  navigateBrowser,
  openBrowser,
  pickTab,
  prepareBrowser,
  setOpen,
  setWidth,
  shownTab,
  tabWorkedAt,
  type BrowserReadiness,
  type SideEntry,
  type SideTab,
} from '@/modules/side-view/sideViewStore';

/**
 * naru (M17, docs/specs/side-view.md §5.1): the side view — a column right of the
 * chat for the session's own browser tabs, live: Aside tabs Claude or the Aside agent
 * worked in, and naru Chrome tabs (Claude's, or ones the person opened here by typing
 * an address — Claude reads those with its naru Chrome tools). Aside tabs are watch
 * only until [내가 조작하기] (Claude's next browser call then waits); a naru Chrome
 * tab the person opened is theirs to click and type in at once. It follows the tab
 * last worked on until one is picked by hand.
 */

import {
  clampSideWidth,
  computeSideRatio,
  readSideRatio,
  resolveSideWidth,
  SIDE_DEFAULT_WIDTH,
  SIDE_MIN_WIDTH,
  sideWidthBounds,
  splitPercents,
  writeSideRatio,
} from '@/modules/side-view/sideViewResize';

export { SIDE_DEFAULT_WIDTH, SIDE_MIN_WIDTH };

type Props = {
  sessionId: string;
  entry: SideEntry;
  computerId: string | null;
  computerName: string | null;
};

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const browserLabel = (browser: string, t: (key: string) => string) => (browser === 'chrome' ? t('naruSideView.browser') : 'Aside');
const sourceLabel = (browser: string, desktop: boolean, t: (key: string) => string) =>
  (desktop && browser === 'chrome' ? t('naruSideView.claudeBrowser') : browserLabel(browser, t));

/**
 * (§16) The tab to show, without jumping: work that alternates between tabs does not flip the
 * view, a new tab is followed after a moment, a tab picked by hand at once.
 */
function useSteadyTab(sessionId: string, entry: SideEntry): string | null {
  const wanted = shownTab(entry);
  const [shown, setShown] = useState(wanted);
  const switchedAt = useRef(0);
  const seen = useRef(new Set<string>());
  const picked = !entry.follow && entry.tab === wanted;
  const shownOpen = entry.tabs.some((tab) => tab.id === shown && !tab.closed);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const decide = () => {
      const now = Date.now();
      const next = steadyTab({
        shown,
        wanted,
        follow: !picked,
        shownOpen,
        seenBefore: Boolean(wanted && seen.current.has(wanted)),
        switchedAt: switchedAt.current,
        shownWorkedAt: shown ? tabWorkedAt(sessionId, shown) : 0,
        now,
      });
      if (next.againIn !== null) {
        timer = setTimeout(decide, next.againIn + 20);
        return;
      }
      if (wanted) seen.current.add(wanted);
      if (next.tab === shown) return;
      switchedAt.current = now;
      setShown(next.tab);
    };
    decide();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [sessionId, shown, wanted, picked, shownOpen, entry]);
  // The first tab, or the tab on screen gone from the list: no render with the old one.
  return shown && entry.tabs.some((tab) => tab.id === shown) ? shown : wanted;
}

/** (§16) True while a tab that closed on screen keeps its last picture, waiting for the next one. */
function useLinger(live: boolean, closed: boolean): boolean {
  const [lingering, setLingering] = useState(false);
  const wasLive = useRef(false);
  useEffect(() => {
    if (live) {
      wasLive.current = true;
      setLingering(true);
      return undefined;
    }
    if (!closed || !wasLive.current) return undefined;
    const timer = setTimeout(() => {
      wasLive.current = false;
      setLingering(false);
    }, LINGER_MS);
    return () => clearTimeout(timer);
  }, [live, closed]);
  return closed && lingering;
}

export default function SideViewPanel({ sessionId, entry, computerId, computerName }: Props) {
  const { t } = useTranslation('chat');
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [sharedWidth, setSharedWidth] = useState<number | null>(null);
  const [wide, setWide] = useState(false);
  const [savedRatio, setSavedRatio] = useState<number | null>(() => readSideRatio(sessionId));
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [resizing, setResizing] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  // [+]: a new browser tab is being opened (the start screen over the current tab).
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    setSavedRatio(readSideRatio(sessionId));
  }, [sessionId]);

  useEffect(() => () => {
    dragCleanupRef.current?.();
  }, []);

  // Room shared between the chat column and this side view (excluding any other sibling like the code editor).
  useEffect(() => {
    const panel = panelRef.current;
    const parent = panel?.parentElement;
    if (!panel || !parent) return undefined;
    const update = () => {
      let otherSiblings = 0;
      for (const child of Array.from(parent.children)) {
        if (child === panel || child === parent.firstElementChild) continue;
        otherSiblings += (child as HTMLElement).getBoundingClientRect().width;
      }
      const next = Math.max(0, Math.round(parent.clientWidth - otherSiblings));
      setSharedWidth(next > 0 ? next : null);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(parent);
    const mutations = new MutationObserver(update);
    mutations.observe(parent, { childList: true });
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      mutations.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  const bounds = sideWidthBounds(sharedWidth);
  const width = resolveSideWidth({
    sharedWidth,
    dragWidth,
    wide,
    savedRatio,
    savedWidth: entry.width,
  });
  const percents = splitPercents(width, sharedWidth);

  const commitWidth = (nextWidth: number) => {
    const clamped = clampSideWidth(nextWidth, sharedWidth);
    const nextRatio = computeSideRatio(clamped, sharedWidth);
    setWide(false);
    if (nextRatio !== null) {
      setSavedRatio(nextRatio);
      writeSideRatio(sessionId, nextRatio);
    }
    setWidth(sessionId, clamped);
  };

  const resetRatio = () => {
    if (sharedWidth) {
      commitWidth(Math.round(sharedWidth * 0.5));
    } else {
      setWide(false);
      setSavedRatio(0.5);
      writeSideRatio(sessionId, 0.5);
    }
  };

  const onResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (typeof event.button === 'number' && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    dragCleanupRef.current?.();

    const startX = event.clientX;
    const startWidth = width;
    const currentShared = sharedWidth;
    const target = event.currentTarget;
    try {
      target.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic events or browsers without capture support still work via window listeners.
    }

    let latest = startWidth;
    let pending: number | null = null;
    let frame: number | null = null;
    let finished = false;

    const flush = () => {
      frame = null;
      if (pending !== null) {
        const next = pending;
        pending = null;
        setDragWidth(next);
      }
    };

    setResizing(true);
    setDragWidth(startWidth);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const move = (moveEvent: PointerEvent) => {
      latest = clampSideWidth(startWidth + (startX - moveEvent.clientX), currentShared);
      pending = latest;
      if (frame === null) {
        const id = requestAnimationFrame(flush);
        if (pending !== null) frame = id;
      }
    };

    const cleanup = (commit: boolean) => {
      if (finished) return;
      finished = true;
      dragCleanupRef.current = null;
      if (frame !== null) cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('blur', up);
      try {
        if (target.hasPointerCapture?.(event.pointerId)) {
          target.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore if already released.
      }
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      setResizing(false);
      setDragWidth(null);
      if (commit) {
        const nextRatio = computeSideRatio(latest, currentShared);
        setWide(false);
        if (nextRatio !== null) {
          setSavedRatio(nextRatio);
          writeSideRatio(sessionId, nextRatio);
        }
        setWidth(sessionId, latest);
      }
    };

    const up = () => cleanup(true);
    dragCleanupRef.current = () => cleanup(false);

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('blur', up);
  };

  const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 24;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      commitWidth(width + step);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      commitWidth(width - step);
    } else if (event.key === 'Home' || event.key === '0') {
      event.preventDefault();
      resetRatio();
    }
  };

  const target = useSteadyTab(sessionId, entry);
  const targetRow = entry.tabs.find((tab) => tab.id === target) ?? null;
  // §15: in the desktop app the side view is a real browser; Claude's and the Aside agent's
  // tabs (live frames) take over when they start working, and the switcher goes back.
  const bridge = useMemo(() => browserPaneBridge(), []);
  // naru Chrome tabs in the desktop app are leftovers (Claude now works in the real pane): only Aside work takes over.
  const streamedWork = Boolean(targetRow && !targetRow.closed && targetRow.owner !== 'user' && (!bridge || targetRow.browser !== 'chrome'));
  // Pages open in the app's browser for this conversation: Aside work leaves them in front (§16).
  const pages = useRef(panePages(sessionId));
  const [real, setReal] = useState(() => sourceOnOpen({ desktop: Boolean(bridge), hand: handSource(sessionId), pages: pages.current, streamedWork }) === 'real');
  const pickSource = (source: 'real' | 'stream') => {
    chooseSource(sessionId, source);
    setDevice(null);
    setReal(source === 'real');
  };
  // The source that is not a browser: the phone (T6). A computer's whole screen is not a source
  // here: the header's [원격] button opens it as a tab of this browser (specs/computer-screen.md §10).
  const [device, setDevice] = useState<'phone' | null>(null);
  const phoneMode = device === 'phone';
  useEffect(() => {
    const show = (event: Event) => {
      if ((event as CustomEvent<{ sessionId?: string }>).detail?.sessionId !== sessionId) return;
      chooseSource(sessionId, 'real');
      setDevice(null);
      setReal(true);
    };
    window.addEventListener(SHOW_SIDE_BROWSER_EVENT, show);
    return () => window.removeEventListener(SHOW_SIDE_BROWSER_EVENT, show);
  }, [sessionId]);
  const seenTarget = useRef(target);
  const seenWorkAt = useRef(entry.lastWorkAt);
  const seenStreamed = useRef(streamedWork);
  // Claude started working in the real pane: show it, unless the person chose to watch the Aside work.
  const streamedWorkRef = useRef(streamedWork);
  useEffect(() => {
    streamedWorkRef.current = streamedWork;
  });
  useEffect(() => {
    let agent = false;
    return bridge?.onState((state) => {
      if (state.sessionId !== sessionId) return;
      pages.current = notePane(state);
      if (state.agent && !agent && sourceOnPaneWork({ hand: handSource(sessionId), streamedWork: streamedWorkRef.current }) === 'real') setReal(true);
      agent = Boolean(state.agent);
    });
  }, [bridge, sessionId]);
  useEffect(() => {
    const targetChanged = seenTarget.current !== target;
    const workChanged = entry.lastWorkAt !== null && seenWorkAt.current !== entry.lastWorkAt;
    const streamedStarted = streamedWork && !seenStreamed.current;
    seenStreamed.current = streamedWork;
    if (!targetChanged && !workChanged && !streamedStarted) return;
    seenTarget.current = target;
    seenWorkAt.current = entry.lastWorkAt;
    if (!bridge || !entry.follow || !streamedWork) return;
    setReal((now) => sourceOnAsideWork({ current: now ? 'real' : 'stream', hand: handSource(sessionId), pages: pages.current }) === 'real');
  }, [bridge, target, entry.follow, entry.lastWorkAt, streamedWork, sessionId]);
  const targetClosed = Boolean(targetRow?.closed);
  const lingering = useLinger(Boolean(targetRow) && !targetClosed && !real, targetClosed);
  // The Aside work shown is over and the person has a page of their own open: back to it.
  const wasLingering = useRef(false);
  useEffect(() => {
    if (wasLingering.current && !lingering && targetClosed && bridge && pages.current > 0) setReal(true);
    wasLingering.current = lingering;
  }, [bridge, lingering, targetClosed]);
  // A new connection for a new tab browser or a [다시 연결]; tab changes inside one browser go by switchTab.
  const [nonce, setNonce] = useState(0);
  const browsers = useMemo(() => [...new Set(entry.tabs.filter((tab) => !tab.closed).map((tab) => tab.browser))], [entry.tabs]);
  const close = () => setOpen(sessionId, false);
  const toggleWide = () => setWide((value) => !value);
  const tools = (
    <PanelTools
      wide={wide}
      onWide={() => setWide((value) => !value)}
      onNew={bridge ? () => pickSource('real') : () => setStarting(true)}
      onClose={close}
    />
  );
  const switcher = (
    <div className="inline-flex shrink-0 rounded-md bg-muted p-0.5 text-[11px]" data-naru="side-view-source">
      {bridge ? (
        <button
          type="button"
          className={cn('rounded px-2 py-0.5', !device && real ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
          onClick={() => pickSource('real')}
          data-naru="side-view-source-real"
        >
          {t('naruSideView.browser')}
        </button>
      ) : browsers.length === 0 ? (
        <button
          type="button"
          className={cn('rounded px-2 py-0.5', !device ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
          onClick={() => setDevice(null)}
          data-naru="side-view-source-browser"
        >
          {t('naruSideView.browser')}
        </button>
      ) : null}
      {browsers.map((browser) => (
        <button
          key={browser}
          type="button"
          className={cn('rounded px-2 py-0.5', !device && !real && targetRow?.browser === browser ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
          onClick={() => {
            const newest = entry.tabs.find((tab) => tab.browser === browser && !tab.closed);
            if (newest) pickTab(sessionId, newest.id);
            pickSource('stream');
          }}
          data-naru={`side-view-source-${browser === 'chrome' ? 'claude' : 'aside'}`}
        >
          {sourceLabel(browser, Boolean(bridge), t)}
          {/* Work going on there while the person looks at their own page. */}
          {bridge && real && streamedWork && targetRow?.browser === browser ? (
            <span className="ml-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500 align-middle" data-naru="side-view-source-busy" aria-hidden />
          ) : null}
        </button>
      ))}
      <button
        type="button"
        className={cn('rounded px-2 py-0.5', phoneMode ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
        onClick={() => setDevice((value) => (value === 'phone' ? null : 'phone'))}
        data-naru="side-view-source-phone"
      >
        {t('naruSideView.phone.tab', { defaultValue: 'Phone' })}
      </button>
    </div>
  );

  let body: ReactNode;
  if (phoneMode) {
    body = (
      <PhoneScreenPane
        switcher={switcher}
        panelTools={<PanelTools wide={wide} onWide={toggleWide} onClose={close} />}
      />
    );
  } else if (bridge && (real || !target)) {
    body = (
      <DesktopBrowserPane
        bridge={bridge}
        sessionId={sessionId}
        computerId={computerId}
        computerName={computerName}
        panelTools={<PanelTools wide={wide} onWide={toggleWide} onClose={close} />}
        onToggleSide={close}
        onToggleWide={toggleWide}
        switcher={switcher}
        resizing={resizing}
      />
    );
  } else if (starting || !target) {
    body = (
      <BrowserStart
        sessionId={sessionId}
        computerName={computerName}
        tools={tools}
        switcher={switcher}
        onCancel={target ? () => setStarting(false) : null}
        onOpened={() => {
          setStarting(false);
          setNonce((value) => value + 1);
        }}
      />
    );
  } else if (targetClosed && !lingering) {
    body = <ClosedScene sessionId={sessionId} entry={entry} tools={tools} switcher={switcher} onNew={() => setStarting(true)} />;
  } else {
    body = (
      <SideLive
        key={`${sessionId}:${targetRow?.browser ?? 'aside'}:${nonce}`}
        sessionId={sessionId}
        entry={entry}
        target={target}
        targetRow={targetRow}
        computerId={computerId}
        computerName={computerName}
        tools={tools}
        switcher={switcher}
        onReconnect={() => setNonce((value) => value + 1)}
      />
    );
  }

  return (
    <aside
      ref={panelRef}
      className="relative flex h-full min-h-0 shrink-0 flex-row bg-background"
      style={{ width }}
      data-naru="side-view"
      aria-label={t('naruSideView.title')}
    >
      {resizing && (
        <div
          className="fixed inset-0 z-50 cursor-col-resize select-none"
          data-naru="side-view-resize-shield"
          aria-hidden
        />
      )}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('naruSideView.resize')}
        aria-valuemin={bounds.min}
        aria-valuemax={bounds.max}
        aria-valuenow={width}
        tabIndex={0}
        title={t('naruSideView.resizeHint')}
        data-naru="side-view-resize"
        data-dragging={resizing ? 'true' : 'false'}
        className={cn(
          'group relative z-20 flex w-2.5 shrink-0 cursor-col-resize touch-none select-none items-center justify-center border-l border-border bg-muted/30 transition-colors hover:bg-primary/15 focus-visible:bg-primary/15 focus-visible:outline-none',
          resizing && 'bg-primary/20',
        )}
        onPointerDown={onResizeStart}
        onKeyDown={onResizeKeyDown}
        onDoubleClick={resetRatio}
      >
        <span className="absolute inset-y-0 -left-1.5 right-0" aria-hidden />
        <span
          className={cn(
            'pointer-events-none h-10 w-1 rounded-full transition-colors',
            resizing ? 'bg-primary' : 'bg-muted-foreground/35 group-hover:bg-primary/80',
          )}
          aria-hidden
        />
      </div>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {body}
        {resizing && percents && (
          <div
            className="pointer-events-none absolute left-1/2 top-24 z-30 -translate-x-1/2 rounded-full border border-border bg-background/95 px-3 py-1 text-xs font-medium text-foreground shadow-md backdrop-blur-sm"
            data-naru="side-view-resize-ratio"
          >
            {t('naruSideView.resizeRatio', { chat: percents.chat, side: percents.side })}
          </div>
        )}
      </div>
    </aside>
  );
}

/** The header's right-hand buttons: new browser tab, wide, close. */
function PanelTools({ wide, onWide, onNew, onClose }: { wide: boolean; onWide: () => void; onNew?: () => void; onClose: () => void }) {
  const { t } = useTranslation('chat');
  return (
    <>
      {onNew && (
        <Button type="button" size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={onNew} aria-label={t('naruSideView.newBrowserTab')} title={t('naruSideView.newBrowserTabHint')} data-naru="side-view-new">
          <Plus className="h-4 w-4" />
        </Button>
      )}
      <Button type="button" size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={onWide} aria-label={wide ? t('naruSideView.normalWidth') : t('naruSideView.wideView')} title={wide ? t('naruSideView.normalWidth') : t('naruSideView.wideView')} data-naru="side-view-wide">
        {wide ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-7 w-7 p-0"
        onClick={onClose}
        aria-label={t('naruSideView.close')}
        title={t('naruSideView.closeHint', { shortcut: SHORTCUT_LABEL })}
        data-naru="side-view-close"
      >
        <X className="h-4 w-4" />
      </Button>
    </>
  );
}

function Header({ children, tools }: { children: ReactNode; tools: ReactNode }) {
  return (
    <header className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-2">
      <Globe className="h-4 w-4 shrink-0 text-muted-foreground" />
      {children}
      <span className="flex-1" />
      {tools}
    </header>
  );
}

/**
 * Opening a browser by hand: on a computer where naru Chrome is not ready yet, one
 * button turns it on and installs it; then an address opens a tab this conversation
 * owns, which Claude can read.
 */
function BrowserStart({ sessionId, computerName, tools, switcher, onCancel, onOpened }: {
  sessionId: string;
  computerName: string | null;
  tools: ReactNode;
  switcher: ReactNode;
  onCancel: (() => void) | null;
  onOpened: () => void;
}) {
  const { t } = useTranslation('chat');
  const [readiness, setReadiness] = useState<BrowserReadiness | null>(null);
  const [busy, setBusy] = useState<'prepare' | 'open' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [address, setAddress] = useState('');

  useEffect(() => {
    let live = true;
    fetchBrowserReadiness(sessionId).then((value) => { if (live) setReadiness(value); }).catch((reason: Error) => { if (live) setError(reason.message); });
    return () => { live = false; };
  }, [sessionId]);

  const prepare = async () => {
    setBusy('prepare');
    setError(null);
    try {
      setReadiness(await prepareBrowser(sessionId));
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const open = async (event?: FormEvent) => {
    event?.preventDefault();
    setBusy('open');
    setError(null);
    try {
      await openBrowser(sessionId, address.trim() || null);
      onOpened();
    } catch (reason) {
      setError((reason as Error).message === 'browser_not_ready' ? t('naruSideView.browserNotReady') : (reason as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-naru="side-view-start">
      <Header tools={tools}>
        <span className="text-sm font-medium">{t('naruSideView.browser')}</span>
        {switcher}
        {onCancel && (
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={onCancel}>{t('naruSideView.backToLive')}</Button>
        )}
      </Header>
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
        {!readiness && !error ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        ) : readiness && !readiness.ready ? (
          <>
            <p className="max-w-xs text-sm text-muted-foreground">
              {readiness.chromeFound
                ? (computerName ? t('naruSideView.needPrepareOn', { computer: computerName }) : t('naruSideView.needPrepare'))
                : (computerName ? t('naruSideView.chromeMissingOn', { computer: computerName }) : t('naruSideView.chromeMissing'))}
            </p>
            {readiness.chromeFound && (
              <Button type="button" onClick={prepare} disabled={busy !== null} className="gap-2" data-naru="side-view-prepare">
                {busy === 'prepare' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Globe className="h-4 w-4" />}
                {busy === 'prepare' ? t('naruSideView.preparing') : t('naruSideView.prepareButton')}
              </Button>
            )}
          </>
        ) : readiness ? (
          <form onSubmit={open} className="flex w-full max-w-sm flex-col gap-3">
            <p className="text-sm text-muted-foreground">{t('naruSideView.startPrompt')}</p>
            <input
              autoFocus
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder={t('naruSideView.addressPlaceholder')}
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              data-naru="side-view-address"
            />
            <Button type="submit" disabled={busy !== null} className="gap-2" data-naru="side-view-open">
              {busy === 'open' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {address.trim() ? t('naruSideView.openAddress') : t('naruSideView.openBlank')}
            </Button>
          </form>
        ) : null}
        {error && <p className="max-w-xs text-xs text-destructive">{error}</p>}
      </div>
    </div>
  );
}

/**
 * The tab shown is closed (Claude's Aside tabs close when its Aside connection ends):
 * the last still the server kept, dimmed, with a line saying so.
 */
function ClosedScene({ sessionId, entry, tools, switcher, onNew }: { sessionId: string; entry: SideEntry; tools: ReactNode; switcher: ReactNode; onNew: () => void }) {
  const { t } = useTranslation('chat');
  const [url, setUrl] = useState<string | null>(null);
  const sceneAt = entry.lastScene?.at ?? null;
  useEffect(() => {
    if (!sceneAt) return undefined;
    let revoked = false;
    let objectUrl: string | null = null;
    void authenticatedFetch(lastSceneUrl(sessionId)).then(async (response) => {
      if (!response.ok || revoked) return;
      objectUrl = URL.createObjectURL(await response.blob());
      if (revoked) URL.revokeObjectURL(objectUrl);
      else setUrl(objectUrl);
    }).catch(() => undefined);
    return () => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [sessionId, sceneAt]);
  const openTabs = entry.tabs.filter((tab) => !tab.closed);
  const text = openTabs.length > 0
    ? t('naruSideView.tabClosedMore')
    : t('naruSideView.workEnded');
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-naru="side-view-closed">
      <Header tools={tools}>
        <span className="text-sm font-medium">{browserLabel(entry.tabs[0]?.browser ?? 'aside', t)}</span>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground" data-naru="side-view-status" data-status="closed">
          <span className="h-1.5 w-1.5 rounded-full bg-current" />{t('naruSideView.status.closed')}
        </span>
        {switcher}
      </Header>
      <div className="relative m-2 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/40">
        {url ? <img src={url} alt="" className="max-h-full max-w-full rounded-md opacity-40" data-naru="side-view-last-scene" /> : null}
        <div className="absolute inset-0 flex items-center justify-center p-4 text-center">
          <div className="flex flex-col items-center gap-2 rounded-md bg-background/90 px-3 py-2 text-sm shadow">
            <span>{text}</span>
            {url ? <span className="text-xs text-muted-foreground">{t('naruSideView.lastScene')}</span> : null}
            <Button type="button" size="sm" variant="secondary" className="h-7 gap-1 text-xs" onClick={onNew}>
              <Plus className="h-3.5 w-3.5" />{t('naruSideView.newBrowserTab')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

type Status = { key: 'claude' | 'agent' | 'mine' | 'other' | 'idle' | 'closed'; labelKey: string };

function statusOf(state: ReturnType<typeof useBrowserLive>['state'], owner: SideTab['owner'] | null, closed: boolean): Status {
  if (closed) return { key: 'closed', labelKey: 'naruSideView.status.closed' };
  const label = controlLabel(state.control, state.you);
  if (label.mine) return { key: 'mine', labelKey: owner === 'user' ? 'naruSideView.status.mineViewing' : 'naruSideView.status.mine' };
  if (state.control?.holder === 'user') return { key: 'other', labelKey: 'naruSideView.status.other' };
  if (state.control?.holder === 'agent') return owner === 'agent' ? { key: 'agent', labelKey: 'naruSideView.status.agent' } : { key: 'claude', labelKey: 'naruSideView.status.claude' };
  return { key: 'idle', labelKey: 'naruSideView.status.idle' };
}

const STATUS_CLASS: Record<Status['key'], string> = {
  claude: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  agent: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  mine: 'bg-primary/10 text-primary',
  other: 'bg-muted text-muted-foreground',
  idle: 'bg-muted text-muted-foreground',
  closed: 'bg-muted text-muted-foreground',
};

type LiveProps = {
  sessionId: string;
  entry: SideEntry;
  target: string;
  targetRow: SideTab | null;
  computerId: string | null;
  computerName: string | null;
  tools: ReactNode;
  switcher: ReactNode;
  onReconnect: () => void;
};

function SideLive({ sessionId, entry, target, targetRow, computerId, computerName, tools, switcher, onReconnect }: LiveProps) {
  const { t } = useTranslation('chat');
  const browser = targetRow?.browser === 'chrome' ? 'chrome' : 'aside';
  const own = targetRow?.owner === 'user';
  // The tab this connection opened with; later tabs of the same browser are reached by switchTab.
  const [hint] = useState(target);
  const { state, send } = useBrowserLive({ open: true, computerId, sessionId, tabHint: hint, currentTab: () => target, browser, side: true, quality: 45 });
  const label = controlLabel(state.control, state.you);
  const mine = label.mine;

  // Follow: move the open connection to the tab Claude or the agent worked on. The computer checks
  // the tab against its own list: ours is from when the connection opened and may lack a new tab (§16).
  const asked = useRef<string | null>(null);
  const targetOpen = Boolean(targetRow && !targetRow.closed);
  useEffect(() => {
    if (state.phase !== 'ready' || !state.tab) {
      asked.current = null;
      return;
    }
    if (state.tab.id === target) asked.current = null;
    else if (targetOpen && asked.current !== target) {
      asked.current = target;
      send({ type: 'switchTab', id: target });
    }
  }, [state.phase, state.tab, target, targetOpen, send]);

  // A naru Chrome tab the person opened here is theirs to click at once (Claude does not wait for it).
  useEffect(() => {
    if (!own || state.phase !== 'ready' || state.tab?.id !== target) return;
    if (state.control?.holder === 'user') return;
    send({ type: 'take', soft: true });
  }, [own, state.phase, state.tab?.id, state.control?.holder, target, send]);

  // The tab this connection showed closed, and another open one exists: reconnect to it.
  const tabGone = Boolean(targetRow?.closed) || (state.error?.code === 'tab_gone' && state.tab?.id === target);
  // The computer said the tab is gone (Claude's Aside tab closed with its connection): read the
  // session's tabs again, which marks it closed, so the panel says so instead of a still frame.
  useEffect(() => {
    if (state.error?.code === 'tab_gone') void loadEntry(sessionId);
  }, [state.error, sessionId]);
  const openTabs = useMemo(() => entry.tabs.filter((tab) => !tab.closed), [entry.tabs]);
  const reconnectedFor = useRef<string | null>(null);
  useEffect(() => {
    if (state.phase !== 'closed') return;
    if (target !== hint && reconnectedFor.current !== target) {
      reconnectedFor.current = target;
      onReconnect();
    }
  }, [state.phase, target, hint, onReconnect]);

  // The address bar (naru Chrome): what the page shows unless the person is typing.
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState(false);
  const [navError, setNavError] = useState<string | null>(null);
  const shownUrl = state.tab?.url || '';
  const go = async (action: { url?: string; back?: boolean; reload?: boolean }) => {
    if (!state.tab) return;
    setNavError(null);
    try {
      await navigateBrowser(sessionId, state.tab.id, action);
    } catch (reason) {
      setNavError((reason as Error).message);
    }
  };

  // (M17) A naru Chrome tab the person opened lays its page out at the stage's size, so text shows at its real size.
  const resizeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSize = useRef<{ width: number; height: number } | null>(null);
  const phaseRef = useRef(state.phase);
  useEffect(() => {
    phaseRef.current = state.phase;
  });
  const wantedSize = useRef<{ width: number; height: number } | null>(null);
  const sendSize = () => {
    if (resizeTimer.current) clearTimeout(resizeTimer.current);
    resizeTimer.current = setTimeout(() => {
      resizeTimer.current = null;
      const next = wantedSize.current;
      const last = lastSize.current;
      if (!next || phaseRef.current !== 'ready') return;
      if (last && Math.abs(last.width - next.width) < 8 && Math.abs(last.height - next.height) < 8) return;
      lastSize.current = next;
      send({ type: 'resize', ...next });
    }, 300);
  };
  const fitPage = (width: number, height: number) => {
    if (!own || browser !== 'chrome') return;
    wantedSize.current = { width: Math.max(360, Math.min(1920, width - 2)), height: Math.max(300, Math.min(1600, height - 2)) };
    sendSize();
  };
  // A new connection (or the first one) sends its size once it is ready.
  useEffect(() => {
    if (state.phase !== 'ready') return;
    lastSize.current = null;
    sendSize();
  }, [state.phase]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {
    if (resizeTimer.current) clearTimeout(resizeTimer.current);
  }, []);
  const [big, setBig] = useState(false);

  const status = statusOf(state, targetRow?.owner ?? null, tabGone);
  const machine = state.machine || computerName || '';
  const title = state.tab?.title || (shownUrl ? hostOf(shownUrl) : '');
  const sessionTabs = state.tabs;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Header tools={tools}>
        <span className="shrink-0 text-sm font-medium">{browserLabel(browser, t)}</span>
        {machine && <span className="hidden shrink-0 text-xs text-muted-foreground xl:inline">· {machine}</span>}
        <span className={cn('inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px]', STATUS_CLASS[status.key])} data-naru="side-view-status" data-status={status.key}>
          <span className={cn('h-1.5 w-1.5 rounded-full bg-current', status.key === 'claude' || status.key === 'agent' ? 'animate-pulse' : '')} />
          {t(status.labelKey)}
        </span>
        {switcher}
        <Button type="button" size="sm" variant="ghost" className="h-7 w-7 shrink-0 p-0" onClick={() => setBig(true)} aria-label={t('naruSideView.expand')} title={t('naruSideView.expandHint')} disabled={state.phase !== 'ready'} data-naru="side-view-big">
          <Expand className="h-3.5 w-3.5" />
        </Button>
      </Header>
      <BrowserLiveViewer
        open={big}
        onClose={() => setBig(false)}
        computerId={computerId}
        computerName={computerName}
        sessionId={sessionId}
        tabHint={state.tab?.id ?? target}
        browser={browser}
        side
      />

      <div className="flex min-w-0 items-center gap-1 px-2 py-1.5">
        {browser === 'chrome' ? (
          <>
            <Button type="button" size="sm" variant="ghost" className="h-7 w-7 shrink-0 p-0" onClick={() => go({ back: true })} aria-label={t('naruSideView.back')} title={t('naruSideView.back')} disabled={state.phase !== 'ready'}>
              <ArrowLeft className="h-3.5 w-3.5" />
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 w-7 shrink-0 p-0" onClick={() => go({ reload: true })} aria-label={t('naruSideView.reload')} title={t('naruSideView.reload')} disabled={state.phase !== 'ready'}>
              <RotateCw className="h-3.5 w-3.5" />
            </Button>
            <form
              className="min-w-0 flex-1"
              onSubmit={(event) => {
                event.preventDefault();
                const value = address.trim();
                setEditing(false);
                if (value) void go({ url: value });
                (document.activeElement as HTMLElement | null)?.blur();
              }}
            >
              <input
                value={editing ? address : shownUrl}
                onFocus={() => { setAddress(shownUrl); setEditing(true); }}
                onBlur={() => setEditing(false)}
                onChange={(event) => setAddress(event.target.value)}
                placeholder={t('naruSideView.urlPlaceholder')}
                className="h-7 w-full min-w-0 rounded-full bg-muted px-3 text-xs text-foreground outline-none focus:ring-1 focus:ring-primary"
                data-naru="side-view-url"
                title={shownUrl}
              />
            </form>
          </>
        ) : (
          <div className="flex h-7 min-w-0 flex-1 items-center rounded-full bg-muted px-3 text-xs text-muted-foreground" title={shownUrl}>
            <span className="truncate" data-naru="side-view-url">{shownUrl || title || ' '}</span>
          </div>
        )}
        {state.phase === 'closed' && !tabGone && (
          <Button type="button" size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={onReconnect} aria-label={t('naruSideView.reconnect')} title={t('naruSideView.reconnect')}>
            <RotateCw className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>

      <LiveStage
        state={state}
        send={send}
        mine={mine}
        active
        className={cn('mx-2 mb-2 rounded-md border bg-muted/40', mine && !own ? 'border-primary ring-1 ring-primary' : 'border-border')}
        overlay={tabGone && state.phase === 'closed' ? (
          <div className="rounded-md bg-background/90 px-3 py-2 text-sm shadow">
            {openTabs.length > 0
              ? t('naruSideView.tabClosedMore')
              : t('naruSideView.tabClosed')}
          </div>
        ) : null}
        emptyText={tabGone ? t('naruSideView.tabClosed') : null}
        watchHint={t('naruSideView.watchOnly')}
        onStageSize={own && browser === 'chrome' ? fitPage : undefined}
      />

      <footer className="flex min-w-0 flex-wrap items-center gap-2 border-t border-border px-3 py-2">
        {state.phase === 'ready' && !tabGone && !own && (mine ? (
          <Button type="button" size="sm" className="h-8 gap-1.5" onClick={() => send({ type: 'cede' })} data-naru="side-view-cede">
            <Hand className="h-3.5 w-3.5" />{t('naruSideView.cede')}
          </Button>
        ) : (
          <Button type="button" size="sm" variant="secondary" className="h-8 gap-1.5" onClick={() => send({ type: 'take' })} disabled={state.control?.holder === 'user'} data-naru="side-view-take">
            <Hand className="h-3.5 w-3.5" />{t('naruSideView.take')}
          </Button>
        ))}
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {navError
            ? navError
            : state.error && state.phase !== 'closed' && state.error.code !== 'tab_gone'
              ? state.error.message
              : own
                ? t('naruSideView.ownHint')
                : mine
                  ? t('naruSideView.mineHint')
                  : t('naruSideView.watchHint')}
        </span>
        {!entry.follow && (
          <Button type="button" size="sm" variant="ghost" className="h-8 gap-1 text-xs" onClick={() => followAgain(sessionId)} data-naru="side-view-follow">
            <Crosshair className="h-3.5 w-3.5" />{t('naruSideView.follow')}
          </Button>
        )}
        {sessionTabs.length > 1 && (
          <select
            className="h-8 max-w-48 truncate rounded-md border border-input bg-background px-2 text-xs"
            value={state.tab?.id ?? ''}
            onChange={(event) => pickTab(sessionId, event.target.value)}
            aria-label={t('naruSideView.tabs')}
            data-naru="side-view-tabs"
          >
            {sessionTabs.map((tab) => (
              <option key={tab.id} value={tab.id}>{tab.title || hostOf(tab.url) || tab.id}</option>
            ))}
          </select>
        )}
      </footer>
    </div>
  );
}
