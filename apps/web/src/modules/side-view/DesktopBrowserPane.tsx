import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, Check, Code2, Crosshair, Globe, Loader2, MessageSquarePlus, Monitor, Pencil, Pin, Play, Plus, RotateCw, SendHorizontal, Smartphone, Tablet, Trash2, X } from 'lucide-react';

import { api } from '@/shared/api';
import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { sendFromComposer } from '@/shared/composerExtras';
import { addToComposer } from '@/shared/composerEvents';
import { WINDOW_SNAPSHOT_EVENT } from '@/modules/command-palette/windowSnapshot';
import DrawCanvasOverlay from '@/modules/side-view/DrawCanvasOverlay';
import { addTrayMemo, onTrayRemoved, onTraySent, useTrayMemos } from '@/modules/side-view/memoTray';
import {
  displayUrl,
  failureText,
  overlayCovers,
  readRecent,
  rememberRecent,
  serverDown,
  startServerRequest,
  tunnelPathFor,
  type BrowserPaneBridge,
  type PaneState,
  type PaneTab,
  type Viewport,
} from '@/modules/side-view/desktopBrowser';

/**
 * naru (M17, docs/specs/side-view.md §15.4): the side view's real browser in the desktop
 * app. This component draws the tab strip, the address bar and an empty box; the app
 * lays the real page over the box (electron/naru/browser-pane.js) and keeps it there
 * while the box moves. The page's localhost is the conversation's computer's.
 */

type Props = {
  bridge: BrowserPaneBridge;
  sessionId: string;
  computerId: string | null;
  computerName: string | null;
  /** The panel's own buttons (new tab is ours; wide and close are the panel's). */
  panelTools: ReactNode;
  onToggleSide: () => void;
  onToggleWide: () => void;
  /** Header content of the panel shared with the other views (the source switcher). */
  switcher: ReactNode;
  /** True while the side-view divider is being dragged; hides the native WebContentsView so it cannot steal pointer events. */
  resizing?: boolean;
};

const VIEWPORTS: Array<{ mode: Viewport; labelKey: string; icon: typeof Monitor }> = [
  { mode: 'desktop', labelKey: 'naruSideView.pane.viewportDesktop', icon: Monitor },
  { mode: 'tablet', labelKey: 'naruSideView.pane.viewportTablet', icon: Tablet },
  { mode: 'phone', labelKey: 'naruSideView.pane.viewportPhone', icon: Smartphone },
];

const tabLabel = (tab: PaneTab, fallback: string) => {
  if (tab.title) return tab.title;
  try {
    const url = new URL(tab.url);
    return url.host || fallback;
  } catch {
    return fallback;
  }
};

export default function DesktopBrowserPane({ bridge, sessionId, computerId, computerName, panelTools, onToggleSide, onToggleWide, switcher, resizing = false }: Props) {
  const { t } = useTranslation('chat');
  const [state, setState] = useState<PaneState | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState(false);
  const [still, setStill] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>(() => readRecent());
  // [서버 켜고 여기 띄우기] was pressed: the request is with the AI until a page shows.
  const [asked, setAsked] = useState(false);
  // naru (T3b): Draw Mode frozen still & overlay state.
  const [drawStill, setDrawStill] = useState<string | null>(null);
  // naru (T3c): persistent page comments & unsent-memo close-tab guard.
  type PageCommentItem = { id: string; url_pattern: string; selector: string | null; x_pct: number | null; y_pct: number | null; note: string; status: 'open' | 'resolved'; reply: string | null };
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [pageComments, setPageComments] = useState<PageCommentItem[]>([]);
  const [confirmCloseTabId, setConfirmCloseTabId] = useState<string | null>(null);
  // The memos waiting to go with the next message (also shown as a chip above the composer).
  const memos = useTrayMemos(sessionId);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const coveredRef = useRef(false);
  // The last place sent to the app: the chat streams many DOM changes, most of which move nothing.
  const sentRef = useRef<string>('');
  const sendRect = useCallback((rect: { x: number; y: number; width: number; height: number } | null) => {
    const key = rect ? `${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)},${Math.round(rect.height)}` : 'none';
    if (key === sentRef.current) return;
    sentRef.current = key;
    bridge.setRect(sessionId, rect);
  }, [bridge, sessionId]);

  // Attach this conversation's pane; the app keeps its tabs while the app runs.
  useEffect(() => {
    let live = true;
    setState(null);
    setAttachError(null);
    setAsked(false);
    const offState = bridge.onState((next) => {
      if (next.sessionId === sessionId && live) setState(next);
    });
    bridge.attach({ sessionId, tunnelPath: tunnelPathFor(computerId) })
      .then((next) => { if (live) setState(next); })
      .catch((reason: Error) => { if (live) setAttachError(reason.message); });
    return () => {
      live = false;
      offState();
      sentRef.current = '';
      bridge.setRect(sessionId, null);
      void bridge.detach(sessionId).catch(() => undefined);
    };
  }, [bridge, sessionId, computerId]);

  const active = state?.tabs.find((tab) => tab.id === state.activeId) ?? null;
  // A new tab with nothing in it yet shows the start page (the app's view steps aside).
  const blank = Boolean(active && !active.error && !active.loading && (!active.url || active.url === 'about:blank'));
  const showPage = Boolean(active && !active.error && !blank);

  // For beginners: one button asks this conversation's AI to start the project's dev server
  // and open it here. It goes as the person's own message (queued during a turn, like Enter).
  const askToStartServer = (failedUrl?: string) => {
    addToComposer({ sessionId, text: startServerRequest(failedUrl) });
    sendFromComposer(sessionId);
    setAsked(true);
  };
  useEffect(() => {
    if (showPage) setAsked(false);
  }, [showPage]);

  // Keep the app's page exactly over the stage box (or hidden while a naru menu, Draw overlay, or divider drag is active).
  const place = useCallback(() => {
    const stage = stageRef.current;
    if (!stage || !showPage || drawStill || commentsOpen || resizing) {
      sendRect(null);
      return;
    }
    const box = stage.getBoundingClientRect();
    const rect = { x: box.left, y: box.top, width: box.width, height: box.height };
    const covered = overlayCovers(rect, document, panelRef.current);
    if (covered !== coveredRef.current) {
      coveredRef.current = covered;
      if (covered) {
        // Take the still first, then step aside: no blank flash under the menu.
        void bridge.capture(sessionId).then((image) => {
          if (!coveredRef.current) return;
          setStill(image);
          sendRect(null);
        });
        return;
      }
      setStill(null);
    }
    if (!covered) sendRect(rect);
  }, [bridge, sessionId, showPage, drawStill, commentsOpen, resizing, sendRect]);

  const enterDrawMode = useCallback(async () => {
    if (!showPage) return;
    await bridge.annotate?.(sessionId, false).catch(() => undefined);
    const image = await bridge.capture(sessionId).catch(() => null);
    if (!image) return;
    sendRect(null);
    setDrawStill(image);
  }, [bridge, sessionId, showPage, sendRect]);

  const exitDrawMode = useCallback(() => {
    setDrawStill(null);
  }, []);

  const handleAttachDrawing = useCallback((pngDataUrl: string) => {
    window.dispatchEvent(new CustomEvent(WINDOW_SNAPSHOT_EVENT, {
      detail: {
        dataUrl: pngDataUrl,
        mimeType: 'image/png',
        appName: 'side-view-draw',
        windowTitle: active?.title || active?.url || 'Drawing',
        capturedAt: Date.now(),
      },
    }));
    setDrawStill(null);
  }, [active?.title, active?.url]);

  const loadComments = useCallback(async (url?: string) => {
    if (!url || url === 'about:blank') {
      setPageComments([]);
      return;
    }
    try {
      const response = await api.sideViewComments.list(sessionId, url, 'all');
      if (!response.ok) return;
      const body = await response.json() as { data?: PageCommentItem[] };
      const list = Array.isArray(body?.data) ? body.data : [];
      setPageComments(list);
      const openPins = list
        .filter((c) => c.status === 'open')
        .map((c, idx) => ({ number: idx + 1, selector: c.selector, xPct: c.x_pct, yPct: c.y_pct, status: c.status }));
      if (openPins.length > 0) {
        void bridge.restorePins?.(sessionId, openPins).catch(() => undefined);
      }
    } catch {
      // Best-effort comment sync.
    }
  }, [bridge, sessionId]);

  useLayoutEffect(() => {
    place();
  });

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const resize = new ResizeObserver(() => place());
    resize.observe(stage);
    resize.observe(document.body);
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    const mutations = new MutationObserver(later);
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state', 'style', 'class'] });
    window.addEventListener('resize', later);
    window.addEventListener('scroll', later, true);
    return () => {
      resize.disconnect();
      mutations.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', later);
      window.removeEventListener('scroll', later, true);
    };
  }, [place]);

  // Keys pressed inside the page that belong to naru.
  useEffect(() => bridge.onCommand((command) => {
    if (command.sessionId !== sessionId) return;
    if (command.name === 'focus-address') {
      addressRef.current?.focus();
      addressRef.current?.select();
    } else if (command.name === 'toggle-side') {
      onToggleSide();
    } else if (command.name === 'toggle-wide') {
      onToggleWide();
    } else if (command.name === 'memo') {
      addTrayMemo(sessionId, command.memo);
      // Persist regular annotated notes so pins survive reloads & revisits (T3c).
      if (command.memo.kind !== 'grab' && command.memo.url && command.memo.note) {
        const xPct = command.memo.viewport.width > 0
          ? (command.memo.rect.x + (command.memo.scroll?.x ?? 0)) / command.memo.viewport.width
          : null;
        const yPct = command.memo.viewport.height > 0
          ? (command.memo.rect.y + (command.memo.scroll?.y ?? 0)) / command.memo.viewport.height
          : null;
        void api.sideViewComments.create(sessionId, {
          url: command.memo.url,
          note: command.memo.note,
          selector: command.memo.element?.selector ?? null,
          xPct,
          yPct,
        }).then(() => loadComments(command.memo.url)).catch(() => undefined);
      }
    } else if (command.name === 'draw-mode') {
      void enterDrawMode();
    }
  }), [bridge, sessionId, onToggleSide, onToggleWide, enterDrawMode, loadComments]);

  // Pins follow the batch: a sent batch clears them (the next memo is 1 again), a memo
  // dropped from the chip loses its own. Older desktop apps lack these and keep their pins.
  useEffect(() => {
    const offSent = onTraySent((id) => {
      if (id === sessionId) void bridge.clearMemos?.(sessionId).catch(() => undefined);
    });
    const offRemoved = onTrayRemoved((id, memo) => {
      if (id === sessionId) void bridge.removeMemo?.(sessionId, memo.number).catch(() => undefined);
    });
    return () => { offSent(); offRemoved(); };
  }, [bridge, sessionId]);

  // Remember addresses that loaded, for the start page, and restore persistent pins (T3c).
  const lastUrl = active && !active.error && !active.loading ? active.url : '';
  useEffect(() => {
    if (lastUrl) {
      setRecent(rememberRecent(lastUrl));
      void loadComments(lastUrl);
    }
  }, [lastUrl, loadComments]);

  const requestCloseTab = (tabId: string) => {
    if (tabId === state?.activeId && memos.length > 0) {
      setConfirmCloseTabId(tabId);
      return;
    }
    void bridge.close(sessionId, tabId);
  };

  const openCommentCount = pageComments.filter((c) => c.status === 'open').length;
  const activeDesignMode = drawStill ? 'draw' : (state?.memo ? (state.memoMode || 'annotate') : null);

  const go = async (event?: FormEvent) => {
    event?.preventDefault();
    const value = address.trim();
    setEditing(false);
    addressRef.current?.blur();
    if (!value) return;
    if (active) await bridge.nav(sessionId, active.id, 'url', value);
    else await bridge.open(sessionId, value);
    void bridge.focus(sessionId);
  };
  const openAddress = (url: string) => {
    void bridge.open(sessionId, url, { newTab: !active || Boolean(active.url && active.url !== 'about:blank') }).then(() => bridge.focus(sessionId));
  };
  const newTab = () => {
    void bridge.open(sessionId, 'about:blank').then(() => {
      setAddress('');
      setEditing(true);
      addressRef.current?.focus();
    });
  };

  const shown = editing ? address : displayUrl(active?.url ?? '');
  const tabs = state?.tabs ?? [];
  const where = state && !state.local && computerName ? computerName : null;

  return (
    <div ref={panelRef} className="flex min-h-0 flex-1 flex-col" data-naru="side-view-real">
      <header className="flex min-w-0 items-center gap-1 border-b border-border px-2 pt-1.5">
        <div className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto" role="tablist" aria-label={t('naruSideView.pane.tabsAria')}>
          {tabs.map((tab) => (
            <div
              key={tab.id}
              role="tab"
              aria-selected={tab.id === state?.activeId}
              tabIndex={0}
              onClick={() => void bridge.select(sessionId, tab.id)}
              onKeyDown={(event) => { if (event.key === 'Enter') void bridge.select(sessionId, tab.id); }}
              onAuxClick={(event) => { if (event.button === 1) void bridge.close(sessionId, tab.id); }}
              className={cn(
                'group flex h-8 min-w-0 max-w-44 shrink cursor-default items-center gap-1.5 rounded-t-md border border-b-0 px-2 text-xs',
                tab.id === state?.activeId ? 'border-border bg-background text-foreground' : 'border-transparent text-muted-foreground hover:bg-muted/60',
              )}
              title={tab.url}
              data-naru="side-view-real-tab"
            >
              {tab.loading ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
              ) : tab.favicon ? (
                <img src={tab.favicon} alt="" className="h-3.5 w-3.5 shrink-0 rounded-sm" />
              ) : (
                <Globe className="h-3 w-3 shrink-0" />
              )}
              <span className="truncate">{tabLabel(tab, t('naruSideView.pane.newTab'))}</span>
              <button
                type="button"
                className="ml-0.5 rounded p-0.5 opacity-60 hover:bg-muted hover:opacity-100"
                onClick={(event) => { event.stopPropagation(); requestCloseTab(tab.id); }}
                aria-label={t('naruSideView.pane.closeTab')}
                title={t('naruSideView.pane.closeTabHint')}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
          <Button type="button" size="sm" variant="ghost" className="mb-0.5 h-7 w-7 shrink-0 p-0" onClick={newTab} aria-label={t('naruSideView.pane.newTab')} title={t('naruSideView.pane.newTabHint')} data-naru="side-view-real-new">
            <Plus className="h-4 w-4" />
          </Button>
        </div>
        {state?.agent && (
          <span className="mb-1 inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300" data-naru="side-view-real-agent">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />{t('naruSideView.pane.agentWorking')}
          </span>
        )}
        {switcher}
        <div className="mb-0.5 flex shrink-0 items-center">{panelTools}</div>
      </header>

      <div className="flex min-w-0 items-center gap-0.5 px-2 py-1.5">
        <Button type="button" size="sm" variant="ghost" className="h-7 w-7 shrink-0 p-0" onClick={() => void bridge.nav(sessionId, active?.id ?? null, 'back')} disabled={!active?.canGoBack} aria-label={t('naruSideView.back')} title={t('naruSideView.pane.backHint')}>
          <ArrowLeft className="h-3.5 w-3.5" />
        </Button>
        <Button type="button" size="sm" variant="ghost" className="h-7 w-7 shrink-0 p-0" onClick={() => void bridge.nav(sessionId, active?.id ?? null, 'forward')} disabled={!active?.canGoForward} aria-label={t('naruSideView.forward')} title={t('naruSideView.pane.forwardHint')}>
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 w-7 shrink-0 p-0"
          onClick={() => void bridge.nav(sessionId, active?.id ?? null, active?.loading ? 'stop' : 'reload')}
          disabled={!active}
          aria-label={active?.loading ? t('naruSideView.stop') : t('naruSideView.reload')}
          title={active?.loading ? t('naruSideView.stop') : t('naruSideView.pane.reloadHint')}
        >
          {active?.loading ? <X className="h-3.5 w-3.5" /> : <RotateCw className="h-3.5 w-3.5" />}
        </Button>
        <form className="min-w-0 flex-1" onSubmit={go}>
          <input
            ref={addressRef}
            value={shown}
            onFocus={(event) => { setAddress(displayUrl(active?.url ?? '')); setEditing(true); event.currentTarget.select(); }}
            onBlur={() => setEditing(false)}
            onChange={(event) => setAddress(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') { setEditing(false); event.currentTarget.blur(); void bridge.focus(sessionId); }
            }}
            placeholder={t('naruSideView.pane.addressPlaceholder')}
            spellCheck={false}
            className="h-7 w-full min-w-0 rounded-full bg-muted px-3 text-xs text-foreground outline-none focus:bg-background focus:ring-1 focus:ring-primary"
            data-naru="side-view-real-url"
            title={active?.url}
          />
        </form>
        <div className="ml-1 hidden shrink-0 items-center rounded-md bg-muted p-0.5 sm:flex" role="group" aria-label={t('naruSideView.pane.viewportAria')}>
          {VIEWPORTS.map(({ mode, labelKey, icon: Icon }) => {
            const label = t(labelKey);
            return (
              <button
                key={mode}
                type="button"
                onClick={() => void bridge.viewport(sessionId, mode)}
                className={cn('rounded p-1', state?.viewport === mode ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
                aria-label={label}
                aria-pressed={state?.viewport === mode}
                title={label}
                data-naru={`side-view-real-viewport-${mode}`}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            );
          })}
        </div>
        {bridge.annotate && (
          <div
            className="ml-1 flex shrink-0 items-center rounded-lg border border-border/80 bg-muted/60 p-0.5"
            role="group"
            aria-label={t('naruSideView.design.groupAria', { defaultValue: 'Design mode' })}
            data-naru="side-view-design-bar"
          >
            <button
              type="button"
              onClick={() => {
                setDrawStill(null);
                void bridge.annotate?.(sessionId, activeDesignMode === 'annotate' ? false : 'annotate');
              }}
              disabled={!showPage}
              aria-pressed={activeDesignMode === 'annotate'}
              title={t('naruSideView.pane.memoStartTitle')}
              data-naru="side-view-real-memo"
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors disabled:opacity-40',
                activeDesignMode === 'annotate'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-foreground/80 hover:bg-background hover:text-foreground',
              )}
            >
              <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden />
              <span>{t('naruSideView.pane.memo')}</span>
              {memos.length > 0 && (
                <span className="rounded-full bg-background/25 px-1.5 text-[10px] font-semibold leading-4" data-naru="side-view-real-memo-count">
                  {memos.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setDrawStill(null);
                void bridge.annotate?.(sessionId, activeDesignMode === 'grab' ? false : 'grab');
              }}
              disabled={!showPage}
              aria-pressed={activeDesignMode === 'grab'}
              title={t('naruSideView.design.grabTitle', { defaultValue: 'Grab element immediately (G)' })}
              data-naru="side-view-design-grab"
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors disabled:opacity-40',
                activeDesignMode === 'grab'
                  ? 'bg-teal-700 text-white shadow-sm'
                  : 'text-foreground/80 hover:bg-background hover:text-foreground',
              )}
            >
              <Crosshair className="h-3.5 w-3.5" aria-hidden />
              <span className="hidden lg:inline">{t('naruSideView.design.grab', { defaultValue: 'Grab' })}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (drawStill) exitDrawMode();
                else void enterDrawMode();
              }}
              disabled={!showPage}
              aria-pressed={activeDesignMode === 'draw'}
              title={t('naruSideView.design.drawTitle', { defaultValue: 'Draw on page screenshot (D)' })}
              data-naru="side-view-design-draw"
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors disabled:opacity-40',
                activeDesignMode === 'draw'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-foreground/80 hover:bg-background hover:text-foreground',
              )}
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden />
              <span className="hidden lg:inline">{t('naruSideView.design.draw', { defaultValue: 'Draw' })}</span>
            </button>
          </div>
        )}
        {showPage && (
          <Button
            type="button"
            size="sm"
            variant={commentsOpen ? 'secondary' : 'ghost'}
            className="h-7 shrink-0 gap-1 px-2 text-xs"
            onClick={() => setCommentsOpen((prev) => !prev)}
            title={t('naruSideView.comments.toggleTitle', { defaultValue: 'Saved page memos' })}
            data-naru="side-view-comments-toggle"
          >
            <Pin className="h-3.5 w-3.5" aria-hidden />
            {openCommentCount > 0 && <span className="tabular-nums">{openCommentCount}</span>}
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" className="h-7 w-7 shrink-0 p-0" onClick={() => void bridge.devtools(sessionId)} disabled={!active} aria-label={t('naruSideView.pane.devtools')} title={t('naruSideView.pane.devtoolsHint')}>
          <Code2 className="h-3.5 w-3.5" />
        </Button>
      </div>
      {active?.loading && <div className="mx-2 h-0.5 overflow-hidden rounded bg-muted"><div className="h-full w-1/3 animate-pulse bg-primary/60" /></div>}
      {confirmCloseTabId && (
        <div
          className="mx-2 mb-1 flex items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-foreground"
          role="alert"
          data-naru="side-view-close-guard"
        >
          <span>{t('naruSideView.comments.unsentCloseWarning', { count: memos.length, defaultValue: 'You have {{count}} unsent memo(s) on this tab.' })}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => setConfirmCloseTabId(null)}>
              {t('naruSideView.comments.keepOpen', { defaultValue: 'Cancel' })}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="h-6 px-2 text-xs"
              onClick={() => {
                const id = confirmCloseTabId;
                setConfirmCloseTabId(null);
                void bridge.close(sessionId, id);
              }}
            >
              {t('naruSideView.comments.closeAnyway', { defaultValue: 'Close tab' })}
            </Button>
          </div>
        </div>
      )}

      <div
        ref={stageRef}
        className={cn(
          'relative mx-2 mb-2 mt-1 min-h-0 flex-1 overflow-hidden rounded-md border',
          state?.agent ? 'border-emerald-500 ring-1 ring-emerald-500' : 'border-border',
          showPage ? 'bg-background' : 'bg-muted/30',
        )}
        data-naru="side-view-real-stage"
      >
        {drawStill && showPage ? (
          <DrawCanvasOverlay
            backgroundDataUrl={drawStill}
            onAttach={handleAttachDrawing}
            onClose={exitDrawMode}
          />
        ) : null}
        {commentsOpen && showPage ? (
          <div className="absolute inset-0 z-20 flex flex-col bg-card/98 p-4 text-sm" data-naru="side-view-comments-drawer">
            <div className="mb-3 flex items-center justify-between border-b border-border pb-2">
              <h3 className="text-sm font-semibold text-foreground">
                {t('naruSideView.comments.heading', { defaultValue: 'Saved page memos' })} ({pageComments.length})
              </h3>
              <button type="button" onClick={() => setCommentsOpen(false)} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                <X className="h-4 w-4" />
              </button>
            </div>
            {pageComments.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t('naruSideView.comments.empty', { defaultValue: 'No saved memos on this page yet. Use Memo mode to pin notes that stay across reloads.' })}
              </p>
            ) : (
              <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto">
                {pageComments.map((item, idx) => (
                  <li key={item.id} className={cn('rounded-lg border border-border p-3 text-[13px]', item.status === 'resolved' && 'opacity-65')}>
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-medium text-foreground">#{idx + 1} · {item.note}</p>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void api.sideViewComments.update(sessionId, item.id, { status: item.status === 'resolved' ? 'open' : 'resolved' }).then(() => loadComments(active?.url))}
                          className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 text-xs text-foreground hover:bg-muted"
                        >
                          <Check className="h-3 w-3" />
                          {item.status === 'resolved'
                            ? t('naruSideView.comments.reopen', { defaultValue: 'Reopen' })
                            : t('naruSideView.comments.resolve', { defaultValue: 'Resolve' })}
                        </button>
                        <button
                          type="button"
                          onClick={() => void api.sideViewComments.remove(sessionId, item.id).then(() => loadComments(active?.url))}
                          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                          aria-label={t('naruSideView.comments.delete', { defaultValue: 'Delete' })}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    {item.selector && <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">{item.selector}</p>}
                    {item.reply && <p className="mt-1.5 rounded bg-muted/60 px-2 py-1 text-xs text-foreground/90">{item.reply}</p>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
        {still && !drawStill && showPage ? <img src={still} alt="" className="absolute inset-0 h-full w-full object-contain object-top" /> : null}
        {resizing && showPage ? (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 bg-muted/40 p-6 text-center" data-naru="side-view-real-resizing">
            <Globe className="h-5 w-5 text-muted-foreground/70" aria-hidden />
            <p className="max-w-xs truncate text-xs font-medium text-foreground/80">
              {active ? tabLabel(active, t('naruSideView.browser')) : t('naruSideView.browser')}
            </p>
          </div>
        ) : null}
        {!state && !attachError ? (
          <div className="flex h-full items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : attachError ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-sm text-destructive">{t('naruSideView.pane.attachError', { message: attachError })}</div>
        ) : active?.error ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center" data-naru="side-view-real-error">
            <p className="max-w-sm text-sm text-foreground">{failureText(active.error, computerName)}</p>
            <p className="max-w-sm break-all text-xs text-muted-foreground">{active.error.url}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {serverDown(active.error) && (
                <StartServerButton asked={asked} onAsk={() => askToStartServer(active.error?.url)} />
              )}
              <Button type="button" size="sm" variant="secondary" className="gap-1.5" onClick={() => void bridge.nav(sessionId, active.id, 'reload')}>
                <RotateCw className="h-3.5 w-3.5" />{t('naruSideView.pane.retry')}
              </Button>
            </div>
            {serverDown(active.error) && <AskedNote asked={asked} />}
          </div>
        ) : !active || blank ? (
          <StartPage recent={recent} computerName={where} onOpen={openAddress} asked={asked} onAsk={() => askToStartServer()} focusInput={!active} />
        ) : null}
      </div>

      <footer className="flex h-9 min-w-0 shrink-0 items-center gap-2 border-t border-border px-3 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" data-naru="side-view-real-where">
          {state?.memo
            ? memos.length
              ? t('naruSideView.pane.memoModeCount', { count: memos.length })
              : t('naruSideView.pane.memoModeEmpty')
            : memos.length
              ? t('naruSideView.pane.memoQueued', { count: memos.length })
              : state?.agent
                ? t('naruSideView.pane.agentUsingTab')
                : where
                  ? t('naruSideView.pane.directWithHost', { computer: where })
                  : t('naruSideView.pane.direct')}
        </span>
        {memos.length > 0 && (
          <Button
            type="button"
            size="sm"
            className="h-6 shrink-0 gap-1 px-2 text-xs"
            onClick={() => {
              void bridge.annotate?.(sessionId, false);
              sendFromComposer(sessionId);
            }}
            title={t('naruSideView.pane.sendAllTitle')}
            data-naru="side-view-real-memo-send"
          >
            <SendHorizontal className="h-3 w-3" />{t('naruSideView.pane.sendAll')}
          </Button>
        )}
        {active && active.zoom !== 0 && (
          <button type="button" className="rounded px-1.5 hover:bg-muted" onClick={() => void bridge.zoom(sessionId, 0)} title={t('naruSideView.pane.resetZoom')}>
            {Math.round(Math.pow(1.2, active.zoom) * 100)}%
          </button>
        )}
      </footer>
    </div>
  );
}

function StartServerButton({ asked, onAsk }: { asked: boolean; onAsk: () => void }) {
  const { t } = useTranslation('chat');
  return (
    <Button
      type="button"
      size="sm"
      className="gap-1.5"
      onClick={onAsk}
      disabled={asked}
      title={t('naruSideView.pane.startServerTitle')}
      data-naru="side-view-real-start-server"
    >
      {asked ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
      {asked ? t('naruSideView.pane.startServerAsked') : t('naruSideView.pane.startServer')}
    </Button>
  );
}

function AskedNote({ asked }: { asked: boolean }) {
  const { t } = useTranslation('chat');
  return (
    <p className="max-w-sm text-xs text-muted-foreground" data-naru="side-view-real-start-server-note">
      {asked ? t('naruSideView.pane.startServerAskedNote') : t('naruSideView.pane.startServerNote')}
    </p>
  );
}

function StartPage({ recent, computerName, onOpen, asked, onAsk, focusInput }: {
  recent: string[];
  focusInput: boolean;
  computerName: string | null;
  onOpen: (url: string) => void;
  asked: boolean;
  onAsk: () => void;
}) {
  const { t } = useTranslation('chat');
  const [value, setValue] = useState('');
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-6" data-naru="side-view-real-start">
      <div className="flex w-full max-w-sm flex-col items-center gap-1.5 text-center">
        <StartServerButton asked={asked} onAsk={onAsk} />
        <AskedNote asked={asked} />
      </div>
      <div className="flex w-full max-w-sm items-center gap-2 text-[11px] text-muted-foreground">
        <span className="h-px flex-1 bg-border" />{t('naruSideView.pane.orOpenAddress')}<span className="h-px flex-1 bg-border" />
      </div>
      <form
        className="flex w-full max-w-sm flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim()) onOpen(value.trim());
        }}
      >
        <p className="text-center text-sm text-muted-foreground">
          {computerName ? t('naruSideView.pane.localhostOn', { computer: computerName }) : t('naruSideView.pane.enterAddress')}
        </p>
        <input
          autoFocus={focusInput}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={t('naruSideView.addressPlaceholder')}
          spellCheck={false}
          className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
          data-naru="side-view-real-start-address"
        />
      </form>
      {recent.length > 0 && (
        <div className="flex w-full max-w-sm flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t('naruSideView.pane.recentSites')}</span>
          {recent.map((url) => (
            <button key={url} type="button" onClick={() => onOpen(url)} className="truncate rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted" title={url}>
              {url.replace(/^https?:\/\//, '')}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
