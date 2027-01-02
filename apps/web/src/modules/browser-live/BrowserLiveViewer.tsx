import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Check, Globe, Hand, KeyRound, X } from 'lucide-react';

import { Badge, Button } from '@/shared/ui';
import { useBrowserLive } from '@/modules/browser-live/useBrowserLive';
import LiveStage from '@/modules/browser-live/LiveStage';
import { browserName, controlLabel, type HandoffStatus, type LiveBrowser } from '@/modules/browser-live/protocol';

/**
 * naru (M13, docs/specs/browser-login.md §6.6): one tab of this (or another)
 * computer's browser, live, inside naru. Clicks and the wheel go to the page in
 * its own coordinates (LiveStage, shared with the M17 side view). Opened from a
 * login card it takes control at once.
 *
 * Its own overlay rather than the shared Dialog: the Dialog keeps Escape and Tab
 * for itself, and both belong to the page here.
 */

export type BrowserLiveViewerProps = {
  open: boolean;
  onClose: () => void;
  computerId?: string | null;
  computerName?: string | null;
  sessionId?: string | null;
  handoff?: { id: string; site: string; whyText?: string | null } | null;
  tabHint?: string | null;
  /** Aside (default) or naru Chrome on that computer. */
  browser?: LiveBrowser;
  /** 다 했어요 / 안 할래요 pressed here (the card updates itself from the server too). */
  onHandoffFinished?: (status: HandoffStatus) => void;
  /** (M17) Opened from the side view on the session's own tab ([크게 보기]). */
  side?: boolean;
};

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export default function BrowserLiveViewer({ open, onClose, computerId, computerName, sessionId, handoff, tabHint, browser = 'aside', onHandoffFinished, side = false }: BrowserLiveViewerProps) {
  const { t } = useTranslation('chat');
  const { state, send, retry } = useBrowserLive({ open, computerId, sessionId, handoffId: handoff?.id ?? null, tabHint, browser, side });
  const label = controlLabel(state.control, state.you);
  const mine = label.mine;

  // The page's handoff ended (here, on the card, or on another device).
  const finishedRef = useRef(false);
  useEffect(() => {
    finishedRef.current = false;
  }, [open, handoff?.id]);
  useEffect(() => {
    const status = state.handoffStatus;
    if (!status || finishedRef.current) return;
    if (status === 'done' || status === 'failed' || status === 'cancelled') {
      finishedRef.current = true;
      onHandoffFinished?.(status);
      onClose();
    }
  }, [state.handoffStatus, onHandoffFinished, onClose]);

  if (!open) return null;

  const handoffOpen = state.handoffStatus === 'waiting' || state.handoffStatus === 'user';
  const machine = state.machine || computerName || '';
  
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" data-naru="browser-live">
      <div className="flex h-full max-h-[calc(100vh-2rem)] w-full max-w-[min(1600px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg" role="dialog" aria-modal="true" aria-label={t('naruBrowserLogin.viewerTitle')}>
        <header className="flex min-w-0 items-center gap-3 border-b border-border px-4 py-2.5">
          <Globe className="h-4 w-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-foreground" data-naru="browser-live-title">
              {[machine, browserName(state.browser ?? browser), state.tab?.title || (state.tab?.url ? hostOf(state.tab.url) : '')].filter(Boolean).join(' · ')}
            </p>
            {state.tab?.url && <p className="truncate text-xs text-muted-foreground">{state.tab.url}</p>}
          </div>
          {state.tabs.length > 1 && (
            <select
              className="h-8 max-w-64 truncate rounded-md border border-input bg-background px-2 text-xs"
              value={state.tab?.id ?? ''}
              onChange={(event) => send({ type: 'switchTab', id: event.target.value })}
              aria-label={t('naruBrowserLogin.tabs')}
              data-naru="browser-live-tabs"
            >
              {state.tabs.map((tab) => (
                <option key={tab.id} value={tab.id}>{tab.title || hostOf(tab.url) || tab.id}</option>
              ))}
            </select>
          )}
          {retry && <Button type="button" size="sm" onClick={retry} data-naru="browser-live-retry">{t('naruBrowserLogin.retry')}</Button>}
          <Badge variant={mine ? 'default' : 'secondary'} className="shrink-0 gap-1" data-naru="browser-live-control">
            {mine ? <Hand className="h-3 w-3" /> : null}
            {t(`naruBrowserLogin.control.${label.key}`)}
          </Badge>
          {state.phase === 'ready' && (mine ? (
            <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => send({ type: 'cede' })}>
              {t('naruBrowserLogin.cede')}
            </Button>
          ) : (
            <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => send({ type: 'take' })} disabled={state.control?.holder === 'agent' && !handoffOpen && !side} data-naru="browser-live-take">
              {t('naruBrowserLogin.take')}
            </Button>
          ))}
          <Button type="button" size="sm" variant="ghost" className="h-8 w-8 p-0" onClick={onClose} aria-label={t('naruBrowserLogin.close')}>
            <X className="h-4 w-4" />
          </Button>
        </header>

        <LiveStage state={state} send={send} mine={mine} active={open} className="bg-muted/40 p-2" watchHint={t('naruBrowserLogin.watchHint')} />

        <footer className="flex min-w-0 items-center gap-3 border-t border-border px-4 py-2.5">
          <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {state.phase === 'closed' && !state.frameUrl ? null : state.error ? state.error.message : mine
              ? t('naruBrowserLogin.typeHint')
              : t('naruBrowserLogin.viewOnlyHint')}
          </p>
          {handoff && handoffOpen && (
            <>
              <span className="hidden shrink-0 items-center gap-1 text-xs text-muted-foreground sm:flex">
                <KeyRound className="h-3.5 w-3.5" />{handoff.site}
              </span>
              <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => send({ type: 'fail' })} data-naru="browser-live-fail">
                {t('naruBrowserLogin.fail')}
              </Button>
              <Button type="button" size="sm" className="h-8 gap-1.5" onClick={() => send({ type: 'done' })} data-naru="browser-live-done">
                <Check className="h-3.5 w-3.5" />{t('naruBrowserLogin.done')}
              </Button>
            </>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );
}
