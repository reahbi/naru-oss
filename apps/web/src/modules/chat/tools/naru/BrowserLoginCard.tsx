import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Globe, KeyRound, Loader2, RotateCcw } from 'lucide-react';

import { Button } from '@/shared/ui';
import { BrowserLiveViewer, actOnHandoff, fetchHandoff, isOpenHandoff, type Handoff, type HandoffStatus } from '@/modules/browser-live';

/**
 * naru (M13, docs/specs/browser-login.md §6.6): the chat card for
 * `request_browser_login` — what site, why Aside could not log in, on which
 * computer and browser — with [브라우저 열기] [다 했어요] [안 할래요]. The call
 * stored in the transcript draws it (live and in history); the status comes from
 * the server by handoff id, polled while it is still open.
 */

export type BrowserLoginRequest = {
  requested: true;
  id: string;
  sessionId: string;
  machine: string;
  browser: string;
  tab: string | null;
  site: string;
  whyText: string;
  reason: string | null;
  status: HandoffStatus;
};

const textOf = (value: unknown): string => (typeof value === 'string'
  ? value
  : Array.isArray(value) ? value.map((part) => (part as { text?: string })?.text ?? '').join('') : '');

const tryJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** The tool result reaches the chat as text, MCP content blocks, or those blocks serialized again. */
export function parseBrowserLoginResult(toolResult: unknown): BrowserLoginRequest | null {
  let value: unknown = textOf((toolResult as { content?: unknown } | null)?.content);
  for (let depth = 0; depth < 3 && typeof value === 'string'; depth += 1) {
    const parsed = tryJson(value);
    value = Array.isArray(parsed) ? textOf(parsed) : parsed;
  }
  const request = value as BrowserLoginRequest | null;
  return request && request.requested === true && typeof request.id === 'string' && typeof request.sessionId === 'string' ? request : null;
}

const POLL_MS = 4000;

export default function BrowserLoginCard({ toolInput, toolResult, computerId }: { toolInput: unknown; toolResult: unknown; computerId?: string | null }) {
  const { t } = useTranslation('chat');
  const request = parseBrowserLoginResult(toolResult);
  const requestedSite = String((toolInput as { site?: string } | null)?.site ?? '');
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState(false);
  const status: HandoffStatus | null = handoff?.status ?? request?.status ?? null;

  const requestSession = request?.sessionId ?? null;
  const requestId = request?.id ?? null;
  const refresh = useCallback(async () => {
    if (!requestSession || !requestId) return;
    try {
      const fresh = await fetchHandoff(requestSession, requestId);
      if (fresh) setHandoff(fresh);
    } catch {
      /* keep the last known state */
    }
  }, [requestSession, requestId]);

  // Polled while it can still change; a closed one is read once.
  const stillOpen = status === null || isOpenHandoff(status);
  useEffect(() => {
    if (!requestId) return undefined;
    const first = setTimeout(() => void refresh(), 0);
    if (!stillOpen) return () => clearTimeout(first);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [requestId, refresh, stillOpen]);

  const act = async (action: 'done' | 'fail' | 'reopen') => {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      const next = await actOnHandoff(request.sessionId, request.id, action);
      if (next) setHandoff(next);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!toolResult) {
    return (
      <div className="flex items-center gap-2 py-1 text-sm text-muted-foreground" data-naru="browser-login">
        <Loader2 className="h-4 w-4 animate-spin" />{t('naruBrowserLogin.asking')}
      </div>
    );
  }
  if (!request) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300" data-naru="browser-login-error">
        {t('naruBrowserLogin.failedToAsk')}{requestedSite ? ` · ${requestedSite}` : ''}
        {textOf((toolResult as { content?: unknown })?.content) ? `: ${textOf((toolResult as { content?: unknown }).content).slice(0, 200)}` : ''}
      </div>
    );
  }

  const site = handoff?.site ?? request.site;
  const machine = handoff?.machine ?? request.machine;
  const whyText = handoff?.whyText ?? request.whyText;
  const open = isOpenHandoff(status);
  const browser = (handoff?.browser ?? request.browser) === 'chrome' ? 'chrome' : 'aside';
  const browserName = browser === 'chrome' ? 'Chrome' : 'Aside';

  return (
    <div className="my-1 max-w-md overflow-hidden rounded-xl border border-border bg-card shadow-sm" data-naru="browser-login" data-status={status ?? ''}>
      <div className="flex items-start gap-3 px-3 py-2.5">
        <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">
            {t('naruBrowserLogin.title')} · {site}
          </p>
          <p className="truncate text-xs text-muted-foreground">{whyText} · {machine}</p>
          {request.reason && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{request.reason}</p>}
        </div>
      </div>
      {open ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
          <Button type="button" size="sm" className="h-8 gap-1.5" onClick={() => setViewing(true)} data-naru="browser-login-open">
            <Globe className="h-3.5 w-3.5" />{t('naruBrowserLogin.open')}
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5" disabled={busy} onClick={() => void act('done')} data-naru="browser-login-done">
            <Check className="h-3.5 w-3.5" />{t('naruBrowserLogin.done')}
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-8" disabled={busy} onClick={() => void act('fail')} data-naru="browser-login-fail">
            {t('naruBrowserLogin.fail')}
          </Button>
          <span className="ml-auto text-[11px] text-muted-foreground">{browserName}</span>
        </div>
      ) : (
        <div className="flex items-center gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground" data-naru="browser-login-final">
          {status === 'done' && <><Check className="h-3.5 w-3.5 text-emerald-600" />{t('naruBrowserLogin.finished').replace(/^✓\s*/, '')}</>}
          {status === 'failed' && t('naruBrowserLogin.refused')}
          {status === 'cancelled' && t('naruBrowserLogin.cancelled')}
          {status === 'expired' && (
            <>
              {t('naruBrowserLogin.expired')} ·
              <button type="button" className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-2 hover:underline" disabled={busy} onClick={() => void act('reopen')} data-naru="browser-login-reopen">
                <RotateCcw className="h-3 w-3" />{t('naruBrowserLogin.reopen')}
              </button>
            </>
          )}
        </div>
      )}
      {error && <p className="px-3 pb-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      <BrowserLiveViewer
        open={viewing}
        onClose={() => setViewing(false)}
        computerId={computerId}
        computerName={machine}
        sessionId={request.sessionId}
        handoff={{ id: request.id, site, whyText }}
        tabHint={request.tab}
        browser={browser}
        onHandoffFinished={() => void refresh()}
      />
    </div>
  );
}
