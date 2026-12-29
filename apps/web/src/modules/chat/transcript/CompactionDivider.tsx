import { memo, useState } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, Loader2, Minimize2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { CompactionInfo } from '@/shared/types';
import { formatTokenCount } from '@/modules/chat/composer/TokenUsageSummary';
import { Markdown } from '@/modules/chat/transcript/Markdown';
import { durationParts } from '@/modules/chat/utils/turnLine';

type CompactionDividerProps = {
  compact: CompactionInfo;
  summary?: string;
  fallbackText?: string;
};

/**
 * Draws a compaction event across all providers (Claude, Codex, Gemini) as a
 * chapter-style horizontal divider with a centered status pill and an optional
 * collapsible summary card.
 */
function CompactionDivider({ compact, summary, fallbackText }: CompactionDividerProps) {
  const { t } = useTranslation('chat');
  const [expanded, setExpanded] = useState(false);

  const phase = compact.phase;
  const preTokens = Number(compact.preTokens) || 0;
  const postTokens = Number(compact.postTokens) || 0;
  const durationMs = Number(compact.durationMs) || 0;

  let primaryLabel: string;
  if (phase === 'running') {
    primaryLabel = t('compaction.running');
  } else if (phase === 'failed') {
    primaryLabel = compact.error
      ? t('compaction.failedReason', { reason: compact.error })
      : t('compaction.failed');
  } else if (compact.trigger === 'auto') {
    primaryLabel = t('compaction.doneAuto');
  } else if (compact.trigger === 'manual') {
    primaryLabel = t('compaction.done');
  } else {
    primaryLabel = t('compaction.done') || fallbackText || t('misc.compacted');
  }

  const metaParts: string[] = [];
  if (phase === 'done') {
    if (preTokens > 0 && postTokens > 0) {
      const savedPct = preTokens > postTokens
        ? Math.round(((preTokens - postTokens) / preTokens) * 100)
        : 0;
      const delta = `${formatTokenCount(preTokens)} → ${formatTokenCount(postTokens)}`;
      metaParts.push(savedPct >= 1 ? `${delta} (-${savedPct}%)` : delta);
    } else if (preTokens > 0) {
      metaParts.push(formatTokenCount(preTokens));
    } else if (postTokens > 0) {
      metaParts.push(`→ ${formatTokenCount(postTokens)}`);
    }

    if (durationMs >= 1_000) {
      const parts = durationParts(durationMs);
      metaParts.push(t(`turnLine.duration.${parts.key}`, { h: parts.h, m: parts.m, s: parts.s }));
    }
  }

  const pillTone = phase === 'running'
    ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
    : phase === 'failed'
      ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
      : 'border-border/70 bg-muted/50 text-muted-foreground';

  const hasSummary = Boolean(summary && summary.trim());

  return (
    <div className="my-3 w-full" data-naru="compaction-row" data-phase={phase}>
      <div className="flex items-center gap-3">
        <div className="h-px flex-1 bg-border/70" aria-hidden />
        <div
          className={`inline-flex max-w-full flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 rounded-full border px-3 py-1 text-xs shadow-2xs ${pillTone}`}
        >
          {phase === 'running' ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />
          ) : phase === 'failed' ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
          ) : (
            <Minimize2 className="h-3.5 w-3.5 shrink-0 text-primary/80" aria-hidden />
          )}
          <span className="font-medium text-foreground/90">{primaryLabel}</span>
          {metaParts.map((part, idx) => (
            <span key={idx} className="inline-flex items-center gap-1.5 tabular-nums">
              <span aria-hidden>·</span>
              <span>{part}</span>
            </span>
          ))}
          {hasSummary && (
            <>
              <span aria-hidden>·</span>
              <button
                type="button"
                onClick={() => setExpanded((current) => !current)}
                aria-expanded={expanded}
                data-naru="compaction-summary-toggle"
                className="inline-flex items-center gap-0.5 font-medium text-foreground/80 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:underline"
              >
                <span>{expanded ? t('compaction.hideSummary') : t('compaction.showSummary')}</span>
                {expanded ? (
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                )}
              </button>
            </>
          )}
        </div>
        <div className="h-px flex-1 bg-border/70" aria-hidden />
      </div>

      {expanded && hasSummary && (
        <div
          className="mt-2 rounded-xl border border-border/70 bg-muted/30 px-4 py-3 text-left"
          data-naru="compaction-summary"
        >
          <p className="mb-2 text-[11px] font-medium text-muted-foreground">
            {t('compaction.summaryTitle')}
          </p>
          <Markdown className="prose prose-sm prose-gray max-w-none font-serif dark:prose-invert">
            {summary}
          </Markdown>
        </div>
      )}
    </div>
  );
}

export default memo(CompactionDivider);
