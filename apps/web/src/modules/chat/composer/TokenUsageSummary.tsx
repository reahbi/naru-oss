import { memo } from 'react';
import { ActivityIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

type TokenUsageSummaryProps = {
  usage: Record<string, unknown> | null;
  onClick?: () => void;
};

export const formatTokenCount = (value: number) => {
  if (!Number.isFinite(value) || value <= 0) {
    return '0';
  }

  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  }

  if (value >= 10_000) {
    return `${Math.round(value / 1_000)}K`;
  }

  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}K`;
  }

  return value.toLocaleString();
};

const readUsageNumber = (value: unknown) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/** The tokens this session has used, from whichever shape the provider reported. */
export function usedTokensOf(usage: Record<string, unknown> | null | undefined): number {
  const breakdown =
    usage?.breakdown && typeof usage.breakdown === 'object'
      ? usage.breakdown as Record<string, unknown>
      : null;
  const inputTokens = readUsageNumber(usage?.inputTokens ?? breakdown?.input);
  const outputTokens = readUsageNumber(usage?.outputTokens ?? breakdown?.output);
  return readUsageNumber(usage?.used) || inputTokens + outputTokens;
}

/** The session's context window, when the provider reported one. */
export function contextLimitOf(usage: Record<string, unknown> | null | undefined): number {
  return readUsageNumber(usage?.total);
}

/**
 * Rendered by chat's ChatComposer to show the session's context-window usage
 * and open the detailed token breakdown on click.
 * naru: also shows the window's size ("124K / 200K"), turning amber then red as it fills.
 */
function TokenUsageSummary({ usage, onClick }: TokenUsageSummaryProps) {
  const { t } = useTranslation();
  const usedTokens = usedTokensOf(usage);
  const limit = contextLimitOf(usage);
  const usedPct = limit > 0 ? Math.round((usedTokens / limit) * 100) : 0;
  const tone = usedPct >= 90
    ? 'text-red-600 dark:text-red-400'
    : usedPct >= 75 ? 'text-amber-600 dark:text-amber-400' : 'text-foreground';
  const title = limit > 0
    ? t('chat:misc.tokensUsedOfLimit', { count: usedTokens, limit: formatTokenCount(limit), pct: usedPct })
    : t('chat:misc.tokensUsed', { count: usedTokens });

  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-2 text-xs text-muted-foreground shadow-sm transition-colors hover:border-primary/25 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:gap-2 sm:px-2.5"
      title={title}
      aria-label={t('chat:misc.showTokenUsage')}
    >
      <span className="grid h-5 w-5 place-items-center rounded-md bg-primary/10 text-primary">
        <ActivityIcon className="h-3.5 w-3.5" />
      </span>
      <span className={`font-medium tabular-nums ${tone}`}>
        {formatTokenCount(usedTokens)}
        {limit > 0 && <span className="font-normal text-muted-foreground/70"> / {formatTokenCount(limit)}</span>}
      </span>
      <span className="hidden text-muted-foreground/70 sm:inline">
        {t('chat:misc.tokensLabel', { count: usedTokens })}
      </span>
    </button>
  );
}

/** Memoized: the composer re-renders on every keystroke and this row's numbers only move when a turn ends. */
export default memo(TokenUsageSummary);
