import { useEffect } from 'react';
import ReactDOM from 'react-dom';
import { EyeOff, RotateCcw, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { cn } from '@/shared/utils';
import type { SidebarArchiveUndo } from '@/shared/types';

type SidebarUndoToastProps = {
  /** The session just hidden, or null when there is nothing to undo. */
  undo: SidebarArchiveUndo | null;
  onUndo: () => void;
  onDismiss: () => void;
  t: TFunction;
};

/**
 * Long enough to read the title and reach for the button, short enough that it
 * is gone by the time the next row is hidden.
 */
const DISMISS_AFTER_MS = 8_000;

/**
 * naru: what the one-click hide leaves behind.
 *
 * Hiding a session with no confirmation is only safe if taking it back is as
 * cheap as the click that hid it, so the offer sits in the corner for a few
 * seconds instead of in a dialog in the way.
 *
 * Rendered into `document.body` so it is not clipped by the sidebar panel, and
 * stays put when the sidebar is collapsed.
 */
export default function SidebarUndoToast({ undo, onUndo, onDismiss, t }: SidebarUndoToastProps) {
  useEffect(() => {
    if (!undo) {
      return;
    }

    // Keyed on the session id: hiding another row restarts the countdown
    // rather than inheriting the remainder of the previous one.
    const timeout = setTimeout(onDismiss, DISMISS_AFTER_MS);
    return () => clearTimeout(timeout);
  }, [onDismiss, undo]);

  if (!undo) {
    return null;
  }

  const hiddenLabel = t('sessions.hiddenToast', 'Hidden from naru');

  return ReactDOM.createPortal(
    <div
      className={cn(
        'fixed bottom-4 left-1/2 z-50 w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2',
        'md:left-4 md:translate-x-0',
      )}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2.5 shadow-xl">
        <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
          <EyeOff className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-medium text-foreground" title={undo.sessionTitle}>
            {undo.sessionTitle}
          </p>
          <p className="mt-0.5 text-[10px] leading-none text-muted-foreground">{hiddenLabel}</p>
        </div>
        <button
          type="button"
          className="flex h-7 flex-shrink-0 items-center gap-1.5 rounded-lg border border-border/70 bg-background px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onUndo}
        >
          <RotateCcw className="h-3 w-3" />
          {t('sessions.undo', 'Undo')}
        </button>
        <button
          type="button"
          className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onDismiss}
          aria-label={t('actions.dismiss', 'Dismiss')}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
