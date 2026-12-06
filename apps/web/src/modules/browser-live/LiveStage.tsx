import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';

import { cn } from '@/shared/utils';
import type { LiveState } from '@/modules/browser-live/useBrowserLive';
import { decideKey, mapToPage, WheelCoalescer, wheelPixels } from '@/modules/browser-live/protocol';

/**
 * naru (M13 §6.6, M17 side-view.md §5.1): the live picture of one tab and the way
 * into it. Clicks and the wheel go to the page in its own coordinates; the keyboard
 * goes through a hidden input so Korean IME composes here and only finished text is
 * sent; Ctrl/Cmd+V sends this computer's clipboard text. Input is sent only while
 * `mine` (this viewer holds the tab). Shared by the full-screen viewer (login
 * requests) and the side view.
 */
export type LiveStageProps = {
  state: LiveState;
  send: (message: Record<string, unknown>) => void;
  /** This viewer holds the tab: clicks, wheel and keys go to the page. */
  mine: boolean;
  /** Listening for wheel and keys (the stage is shown). */
  active: boolean;
  className?: string;
  /** Shown over the last frame (a closed tab, for example). */
  overlay?: ReactNode;
  /** Shown instead of the spinner when there is no frame and the connection is closed. */
  emptyText?: string | null;
  /** (M17) Shown while the pointer is over the page and this viewer only watches. */
  watchHint?: string | null;
  /** (M17) The stage's size in CSS pixels, as it changes (the side view fits a page to it). */
  onStageSize?: (width: number, height: number) => void;
};

/** CSS cursors a page may show here; anything else falls back to the arrow. */
const CURSORS = new Set(['default', 'pointer', 'text', 'crosshair', 'move', 'grab', 'grabbing', 'not-allowed', 'wait', 'progress', 'help', 'col-resize', 'row-resize', 'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize', 'zoom-in', 'zoom-out', 'copy', 'cell', 'vertical-text', 'context-menu', 'no-drop', 'all-scroll']);
const MOVE_EVERY_MS = 120;

export default function LiveStage({ state, send, mine, active, className, overlay, emptyText, watchHint, onStageSize }: LiveStageProps) {
  const { t } = useTranslation('chat');
  const imageRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const stateRef = useRef(state);
  const mineRef = useRef(mine);
  // Event handlers registered once read the latest state through these.
  useLayoutEffect(() => {
    stateRef.current = state;
    mineRef.current = mine;
  });

  const toPage = useCallback((clientX: number, clientY: number) => {
    const image = imageRef.current;
    const current = stateRef.current;
    if (!image || !image.naturalWidth) return null;
    const rect = image.getBoundingClientRect();
    return mapToPage({
      offsetX: clientX - rect.left,
      offsetY: clientY - rect.top,
      shownWidth: rect.width,
      shownHeight: rect.height,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      dpr: current.dpr,
      clip: current.clip,
      viewport: current.viewport,
    });
  }, []);

  // Wheel: non-passive so the chat behind does not scroll; 40 ms of deltas go as one.
  const wheel = useMemo(() => new WheelCoalescer((message) => send(message)), [send]);
  useEffect(() => {
    const stage = stageRef.current;
    if (!active || !stage) return undefined;
    const onWheel = (event: WheelEvent) => {
      // Only a held tab keeps the wheel; otherwise the panel scrolls normally.
      if (!mineRef.current) return;
      event.preventDefault();
      const point = toPage(event.clientX, event.clientY);
      if (!point) return;
      wheel.add(point, wheelPixels(event, stateRef.current.viewport?.height ?? 900));
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [active, toPage, wheel, state.phase]);

  // Keys: read in the capture phase while the hidden input has focus, before anything else in the app.
  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.activeElement !== inputRef.current) return;
      const decision = decideKey(event);
      if (decision.kind === 'key') {
        event.preventDefault();
        event.stopPropagation();
        if (mineRef.current) send(decision.message);
      } else if (decision.kind === 'paste' || decision.kind === 'text') {
        // The input / paste event carries it.
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [active, send]);

  // (M17) The size the page is shown at, in device pixels: the computer shrinks whole frames to it
  // (sharper and lighter than shrinking a Retina capture here). Again after each (re)connect.
  const ready = state.phase === 'ready' && state.fits;
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !ready) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = '';
    const report = () => {
      timer = null;
      const rect = stage.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.min(8192, Math.round(rect.width * dpr));
      const h = Math.min(8192, Math.round(rect.height * dpr));
      if (w < 64 || h < 64) return;
      const key = `${w}x${h}`;
      if (key === last) return;
      last = key;
      send({ type: 'fit', w, h });
    };
    report();
    const observer = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(report, 250);
    });
    observer.observe(stage);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [ready, send]);

  // (M17) The stage's size, for a page that follows it.
  const sizeRef = useRef(onStageSize);
  useLayoutEffect(() => {
    sizeRef.current = onStageSize;
  });
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !onStageSize) return undefined;
    const observer = new ResizeObserver(() => {
      const rect = stage.getBoundingClientRect();
      sizeRef.current?.(Math.floor(rect.width), Math.floor(rect.height));
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [Boolean(onStageSize)]); // eslint-disable-line react-hooks/exhaustive-deps

  // (M17) The holder's pointer goes to the page (hover effects, the page's own cursor), at most every 120 ms.
  const lastMoveRef = useRef(0);
  const moveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingMoveRef = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => () => {
    if (moveTimerRef.current) clearTimeout(moveTimerRef.current);
  }, []);
  const onMouseMove = (event: ReactMouseEvent<HTMLImageElement>) => {
    if (!mine) return;
    const point = toPage(event.clientX, event.clientY);
    if (!point) return;
    pendingMoveRef.current = point;
    const wait = MOVE_EVERY_MS - (Date.now() - lastMoveRef.current);
    const flush = () => {
      moveTimerRef.current = null;
      const next = pendingMoveRef.current;
      pendingMoveRef.current = null;
      if (!next || !mineRef.current) return;
      lastMoveRef.current = Date.now();
      send({ type: 'move', x: next.x, y: next.y });
    };
    if (wait <= 0) flush();
    else if (!moveTimerRef.current) moveTimerRef.current = setTimeout(flush, wait);
  };
  const [hovering, setHovering] = useState(false);
  const cursor = mine ? (state.cursor && CURSORS.has(state.cursor) ? state.cursor : 'default') : 'default';

  const focusKeyboard = () => inputRef.current?.focus({ preventScroll: true });

  const onClick = (event: ReactMouseEvent<HTMLImageElement>) => {
    if (!mine) return;
    focusKeyboard();
    const point = toPage(event.clientX, event.clientY);
    if (!point) return;
    send({ type: 'click', x: point.x, y: point.y, button: 'left', clickCount: Math.min(3, Math.max(1, event.detail || 1)) });
  };

  const onContextMenu = (event: ReactMouseEvent<HTMLImageElement>) => {
    if (!mine) return;
    event.preventDefault();
    const point = toPage(event.clientX, event.clientY);
    if (point) send({ type: 'click', x: point.x, y: point.y, button: 'right', clickCount: 1 });
  };

  const sendText = (text: string, type: 'text' | 'paste' = 'text') => {
    if (!text || !mineRef.current) return;
    send({ type, text: [...text].slice(0, 2000).join('') });
  };

  const clearInput = () => {
    if (inputRef.current) inputRef.current.value = '';
  };

  const connecting = state.phase === 'connecting' || state.phase === 'reconnecting';

  return (
    <div ref={stageRef} className={cn('relative flex min-h-0 flex-1 items-center justify-center overflow-hidden', className)}>
      {state.frameUrl ? (
        <img
          ref={imageRef}
          src={state.frameUrl}
          alt={state.tab?.title || 'browser'}
          draggable={false}
          onMouseDown={(event) => { if (mine) event.preventDefault(); }}
          onClick={onClick}
          onContextMenu={onContextMenu}
          onMouseMove={onMouseMove}
          onMouseEnter={() => setHovering(true)}
          onMouseLeave={() => setHovering(false)}
          style={{ cursor }}
          data-frame={state.frameNumber}
          data-naru="browser-live-frame"
          className={cn('max-h-full max-w-full select-none rounded-md shadow-sm', overlay ? 'opacity-40' : '')}
        />
      ) : (
        <div className="flex items-center gap-2 px-4 text-center text-sm text-muted-foreground">
          {state.phase === 'closed' ? null : <Loader2 className="h-4 w-4 shrink-0 animate-spin" />}
          {state.phase === 'closed'
            ? (emptyText || state.error?.message || t('naruBrowserLogin.closed'))
            : (state.error?.message || t('naruBrowserLogin.connecting'))}
        </div>
      )}
      {state.frameUrl && !overlay && !mine && hovering && watchHint ? (
        <div className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded-full bg-foreground/85 px-3 py-1 text-xs text-background shadow" data-naru="live-watch-hint">
          {watchHint}
        </div>
      ) : null}
      {state.frameUrl && overlay ? (
        <div className="absolute inset-0 flex items-center justify-center p-4 text-center">{overlay}</div>
      ) : null}
      {state.frameUrl && connecting && !overlay && (
        <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-md bg-background/90 px-2 py-1 text-xs text-muted-foreground shadow">
          <Loader2 className="h-3 w-3 animate-spin" />{t('naruBrowserLogin.reconnecting')}
        </div>
      )}
      {/* The keyboard: focused by clicking the page; IME composes here and only the finished text is sent. */}
      <input
        ref={inputRef}
        type="text"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-label={t('naruBrowserLogin.keyboard')}
        data-naru="browser-live-keyboard"
        className="absolute bottom-2 left-2 h-px w-px opacity-0"
        onCompositionEnd={(event) => {
          sendText(event.data);
          setTimeout(clearInput, 0);
        }}
        onInput={(event) => {
          const native = event.nativeEvent as InputEvent;
          if (native.isComposing) return;
          if (native.inputType === 'insertText' && native.data) sendText(native.data);
          if (native.inputType !== 'insertCompositionText') clearInput();
        }}
        onPaste={(event) => {
          event.preventDefault();
          sendText(event.clipboardData.getData('text/plain'), 'paste');
        }}
      />
    </div>
  );
}
