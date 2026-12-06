import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Globe } from 'lucide-react';

import { cn } from '@/shared/utils';
import { setOpen, useSideEntry } from '@/modules/side-view/sideViewStore';
import { SHORTCUT_LABEL } from '@/modules/side-view/useSideView';

/**
 * naru (M17, docs/specs/side-view.md §5.1): the ways into the side view — one button
 * (the globe icon beside quick settings in the header and ⌘\ / Ctrl+\ open the same view;
 * the edge handle was dropped 2026-11-24 as a duplicate of the globe), and the sync that keeps
 * every session's state current.
 */

/** True for a minute after the session's last screen work (Claude or the Aside agent driving a tab). */
function useRecentWork(at: number | null): boolean {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const left = at === null ? 0 : at + 60_000 - Date.now();
    setBusy(left > 0);
    if (left <= 0) return undefined;
    const timer = setTimeout(() => setBusy(false), left);
    return () => clearTimeout(timer);
  }, [at]);
  return busy;
}

/**
 * The header's icon button, next to the quick-settings button at the row's right end
 * (both open something on the right). Filled while the side view is open; greyed out in a
 * session with no conversation yet. A green dot pulses on it while the view is closed and Claude
 * or the Aside agent has just worked on a screen.
 */
export function SideViewButton({ sessionId, className }: { sessionId: string | null; className?: string }) {
  const { t } = useTranslation('chat');
  const entry = useSideEntry(sessionId);
  const available = Boolean(sessionId);
  const open = available && entry.open;
  const busy = useRecentWork(entry.lastWorkAt);
  const label = !available
    ? t('naruSideView.noSession')
    : open
      ? t('naruSideView.closeHint', { shortcut: SHORTCUT_LABEL })
      : t('naruSideView.openHint', { shortcut: SHORTCUT_LABEL });
  return (
    <button
      type="button"
      disabled={!available}
      onClick={() => sessionId && setOpen(sessionId, !open)}
      title={label}
      aria-label={label}
      aria-pressed={open}
      data-naru="side-view-button"
      data-open={open ? 'true' : 'false'}
      className={cn(
        'relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors',
        open
          ? 'bg-foreground text-background hover:bg-foreground/90'
          : 'text-muted-foreground hover:bg-accent hover:text-foreground',
        !available && 'cursor-default text-muted-foreground/40 hover:bg-transparent hover:text-muted-foreground/40',
        className,
      )}
    >
      <Globe className="h-4 w-4" aria-hidden />
      {busy && !open && (
        <span data-naru="side-view-busy" className="absolute right-1 top-1 h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" aria-hidden />
      )}
    </button>
  );
}
