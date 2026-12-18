import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRightLeft, ChevronDown, ChevronUp, CornerUpLeft, Loader2, Play } from 'lucide-react';

import { api } from '@/shared/api';
import type { LLMProvider, SessionHandoffInfo } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';
import { compactModelLabel } from '@/modules/chat/utils/modelLabel';

const PROVIDER_NAMES: Record<string, string> = {
  claude: 'Claude',
  gemini: 'Gemini',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
};

function formatSourceLabel(handoff: SessionHandoffInfo): string {
  const name = PROVIDER_NAMES[handoff.sourceProvider] ?? handoff.sourceProvider;
  if (!handoff.sourceModel) return name;
  return `${name} (${compactModelLabel(handoff.sourceModel)})`;
}

/** Loads cross-provider handoff metadata for the currently open session. */
export function useSessionHandoff(sessionId: string | null, isProcessing: boolean) {
  const [handoff, setHandoff] = useState<SessionHandoffInfo | null>(null);

  const load = useCallback(async () => {
    if (!sessionId) {
      setHandoff(null);
      return;
    }
    try {
      const response = await api.getSessionHandoff(sessionId);
      if (!response.ok) return;
      const body = (await response.json()) as { data?: { handoff?: SessionHandoffInfo | null } };
      setHandoff(body.data?.handoff ?? null);
    } catch {
      // Non-critical UI hint: keep whatever state we already have.
    }
  }, [sessionId]);

  useEffect(() => {
    setHandoff(null);
    void load();
  }, [load]);

  // Refresh once a turn starts/finishes so the banner transitions from pending -> delivered.
  useEffect(() => {
    if (!sessionId || !handoff || handoff.deliveredAt) return;
    void load();
  }, [isProcessing, sessionId, handoff?.deliveredAt, load]);

  // naru (handoff-summary.md §1.4): while the target AI writes the brief, look again every few seconds.
  useEffect(() => {
    if (!sessionId || handoff?.summaryStatus !== 'pending') return undefined;
    const timer = setInterval(() => { void load(); }, 3_000);
    return () => clearInterval(timer);
  }, [sessionId, handoff?.summaryStatus, load]);

  return { handoff, reloadHandoff: load };
}

type SessionHandoffBannerProps = {
  handoff: SessionHandoffInfo;
  isProcessing: boolean;
  onOpenSource: (sessionId: string) => void;
  onContinueNow?: (prompt: string) => void;
};

/**
 * Shown at the top of a conversation continued from another AI provider.
 * Matches SubagentChildBanner's visual weight while letting the user inspect
 * the transferred brief, jump back to the original chat, or trigger an instant
 * "continue" turn.
 */
export function SessionHandoffBanner({
  handoff,
  isProcessing,
  onOpenSource,
  onContinueNow,
}: SessionHandoffBannerProps) {
  const { t } = useTranslation('chat');
  const [expanded, setExpanded] = useState(false);

  const sourceLabel = formatSourceLabel(handoff);
  const isPending = !handoff.deliveredAt;
  const summary = handoff.summaryStatus ?? 'none';
  const isWriting = summary === 'pending';
  const brief = summary === 'ready' && handoff.summaryText ? handoff.summaryText : null;
  const count = handoff.turnCount;
  const noticeText = !isPending
    ? t('sessionHandoff.bannerDelivered', { source: sourceLabel })
    : count === 0
      ? t('sessionHandoff.bannerPendingEmpty', { source: sourceLabel })
      : isWriting
        ? t('sessionHandoff.summaryWriting', { source: sourceLabel, count })
        : summary === 'ready'
          ? t('sessionHandoff.summaryReady', { source: sourceLabel, count })
          : summary === 'fallback'
            ? t('sessionHandoff.summaryFallback', { source: sourceLabel })
            : t('sessionHandoff.bannerPending', { source: sourceLabel, count });
  const shownContext = brief ?? handoff.previewText;

  return (
    <div
      data-naru="session-handoff-banner"
      data-handoff-status={isPending ? 'pending' : 'delivered'}
      data-handoff-summary={summary}
      className="border-b border-border/60 bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <LLMProviderLogo provider={handoff.sourceProvider as LLMProvider} className="h-3.5 w-3.5 flex-shrink-0" />
          <ArrowRightLeft className="h-3 w-3 flex-shrink-0 opacity-60" aria-hidden />
          <LLMProviderLogo provider={handoff.targetProvider as LLMProvider} className="h-3.5 w-3.5 flex-shrink-0" />
          {isWriting && isPending && <Loader2 className="h-3 w-3 flex-shrink-0 animate-spin" aria-hidden />}
          <span className="truncate">{noticeText}</span>
        </span>

        <div className="flex flex-shrink-0 items-center gap-1.5">
          {isPending && onContinueNow && !isProcessing && (
            <button
              type="button"
              data-naru="session-handoff-continue-now"
              onClick={() => onContinueNow(t('sessionHandoff.continueNowPrompt'))}
              className="flex items-center gap-1 rounded border border-primary/40 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-primary/20"
            >
              <Play className="h-3 w-3" aria-hidden />
              {t('sessionHandoff.continueNow')}
            </button>
          )}

          {shownContext && (
            <button
              type="button"
              data-naru="session-handoff-toggle-context"
              onClick={() => setExpanded((prev) => !prev)}
              aria-expanded={expanded}
              className="flex items-center gap-1 rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-foreground transition-colors hover:bg-muted"
            >
              {expanded ? <ChevronUp className="h-3 w-3" aria-hidden /> : <ChevronDown className="h-3 w-3" aria-hidden />}
              {expanded ? t('sessionHandoff.hideContext') : brief ? t('sessionHandoff.showBrief') : t('sessionHandoff.showContext')}
            </button>
          )}

          <button
            type="button"
            data-naru="session-handoff-open-source"
            onClick={() => onOpenSource(handoff.sourceSessionId)}
            className="flex items-center gap-1 rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-foreground transition-colors hover:bg-muted"
          >
            <CornerUpLeft className="h-3 w-3" aria-hidden />
            {t('sessionHandoff.openSource')}
          </button>
        </div>
      </div>

      {expanded && shownContext && (
        <pre
          data-naru="session-handoff-preview"
          className="mt-1.5 max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-background/80 p-2 font-sans text-[11px] leading-relaxed text-foreground/85"
        >
          {shownContext}
        </pre>
      )}
    </div>
  );
}
