import { memo, useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ActivityIcon, Minimize2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ComposerMenuSeparator, ComposerMenuSurface } from '@/modules/chat/composer/ComposerMenuPrimitives';
import { useComposerMenuAnchor } from '@/modules/chat/hooks/useComposerMenuAnchor';
import {
  autoCompactKey,
  canAdjustAutoCompact,
  useAutoCompactOverrides,
  writeAutoCompactOverride,
} from '@/shared/autoCompactOverrides';
import { cn } from '@/shared/utils';

type TokenUsageSummaryProps = {
  usage: Record<string, unknown> | null;
  /** naru: the AI and model this composer sends with, whose compaction point the panel moves. */
  provider?: string | null;
  model?: string | null;
  modelLabel?: string | null;
  /** Opens the detailed token breakdown (the stock `/cost` view). */
  onClick?: () => void;
  /** naru: triggers `/compact` directly from the context panel without touching the composer draft. */
  onCompactNow?: () => void;
  compactDisabledReason?: 'running' | 'needTurn' | null;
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

/**
 * The session's context limit: where its AI compacts the conversation
 * (`autoCompactAt`) when the provider says, else the model's window.
 */
export function contextLimitOf(usage: Record<string, unknown> | null | undefined): number {
  return readUsageNumber(usage?.autoCompactAt) || readUsageNumber(usage?.total);
}

/** Whether the limit is the compaction point (true) or only the raw window. */
export function limitIsAutoCompact(usage: Record<string, unknown> | null | undefined): boolean {
  return readUsageNumber(usage?.autoCompactAt) > 0;
}

/**
 * naru (2026-12-07, updated 2026-12-22): the range the compaction point can
 * move in for each AI, in tokens. Claude Code takes a compaction window of
 * 100K–1M and compacts 33K below it; Gemini (`agy acp` 1.6.0+) honours
 * `AGY_CLI_AUTO_COMPACT_OVERRIDE` up to 75% of its window (786,432 on 1M);
 * Codex compacts at most at 90% of its resolved window (the window it reports
 * is 95% of that).
 */
const STEP = 10_000;
export function autoCompactRange(provider: string | null | undefined, window: number): { min: number; max: number } | null {
  if (!canAdjustAutoCompact(provider) || !(window > 0)) return null;
  const floorTo = (value: number) => Math.floor(value / STEP) * STEP;
  if (provider === 'claude') {
    // 70K, not 67K, so the slider's 10K steps land on round numbers.
    const max = Math.min(1_000_000, window) - 33_000;
    return max > 70_000 ? { min: 70_000, max } : null;
  }
  if (provider === 'gemini') {
    const max = floorTo(window * 0.75);
    const min = Math.min(50_000, floorTo(max / 2));
    return max > min ? { min, max } : null;
  }
  const max = floorTo((window * 0.9) / 0.95);
  const min = Math.min(50_000, floorTo(max / 2));
  return max > min ? { min, max } : null;
}

/** Where to compact: the user's pick for this model when there is one, else what the AI reported. */
export function effectiveLimitOf(
  usage: Record<string, unknown> | null | undefined,
  override: number | null,
  provider?: string | null,
): number {
  const window = readUsageNumber(usage?.total);
  const range = autoCompactRange(provider, window);
  if (override && range) return Math.min(Math.max(override, range.min), range.max);
  return contextLimitOf(usage);
}

/**
 * Rendered by chat's ChatComposer to show the session's context-window usage.
 * naru: also shows the limit ("124K / 367K 자동 압축"), turning amber then red as it fills. The limit is
 * where the session's AI compacts the conversation, so a full meter means "about to be summarised".
 * Clicking opens a panel that explains the numbers and, for Claude, Codex and Gemini, moves the
 * compaction point for the model (sent with the next turn; see src/shared/autoCompactOverrides.ts).
 * Always shown: how full a conversation is matters to everyone.
 */
function TokenUsageSummary({
  usage,
  provider,
  model,
  modelLabel,
  onClick,
  onCompactNow,
  compactDisabledReason = null,
}: TokenUsageSummaryProps) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close, 304);
  const overrides = useAutoCompactOverrides();
  const key = canAdjustAutoCompact(provider) ? autoCompactKey(String(provider), model) : null;
  const override = key ? overrides[key] ?? null : null;

  const usedTokens = usedTokensOf(usage);
  const window = readUsageNumber(usage?.total);
  const limit = effectiveLimitOf(usage, override, provider);
  const isCompactPoint = Boolean(override) || limitIsAutoCompact(usage);
  // agy does not say where it compacts; the server sends a measured estimate.
  const isEstimate = !override && usage?.autoCompactEstimated === true;
  const limitText = `${isEstimate ? '~' : ''}${formatTokenCount(limit)}`;
  const usedPct = limit > 0 ? Math.round((usedTokens / limit) * 100) : 0;
  const tone = usedPct >= 90
    ? 'text-red-600 dark:text-red-400'
    : usedPct >= 75 ? 'text-amber-600 dark:text-amber-400' : 'text-foreground';
  const title = limit > 0
    ? isCompactPoint
      ? t('chat:misc.tokensUsedOfAutoCompact', {
        count: usedTokens,
        limit: limitText,
        pct: usedPct,
        window: formatTokenCount(window > 0 ? window : limit),
      })
      : t('chat:misc.tokensUsedOfLimit', { count: usedTokens, limit: formatTokenCount(limit), pct: usedPct })
    : t('chat:misc.tokensUsed', { count: usedTokens });

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          updateAnchor();
          setIsOpen((current) => !current);
        }}
        className={cn(
          'inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-2 text-xs text-muted-foreground shadow-sm transition-colors hover:border-primary/25 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:gap-2 sm:px-2.5',
          isOpen && 'border-primary/25 text-foreground',
        )}
        title={title}
        aria-label={t('chat:misc.showTokenUsage')}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        data-naru="context-meter"
      >
        <span className="grid h-5 w-5 place-items-center rounded-md bg-primary/10 text-primary">
          <ActivityIcon className="h-3.5 w-3.5" />
        </span>
        <span className={`font-medium tabular-nums ${tone}`}>
          {formatTokenCount(usedTokens)}
          {limit > 0 && <span className="font-normal text-muted-foreground/70"> / {limitText}</span>}
        </span>
        <span className="hidden text-muted-foreground/70 sm:inline">
          {limit > 0 && isCompactPoint
            ? t('chat:contextPanel.chipCompact')
            : t('chat:misc.tokensLabel', { count: usedTokens })}
        </span>
      </button>
      {isOpen && anchor && createPortal(
        <ComposerMenuSurface anchor={anchor} menuRef={menuRef} ariaLabel={t('chat:contextPanel.title')}>
          <ContextPanel
            usedTokens={usedTokens}
            window={window}
            limit={limit}
            isCompactPoint={isCompactPoint}
            isEstimate={isEstimate}
            provider={provider ?? null}
            model={model ?? null}
            modelLabel={modelLabel ?? model ?? null}
            override={override}
            onShowDetails={onClick ? () => { close(); onClick(); } : undefined}
            onCompactNow={onCompactNow ? () => { close(); onCompactNow(); } : undefined}
            compactDisabledReason={compactDisabledReason}
          />
        </ComposerMenuSurface>,
        document.body,
      )}
    </>
  );
}

function ContextPanel({
  usedTokens,
  window,
  limit,
  isCompactPoint,
  isEstimate,
  provider,
  model,
  modelLabel,
  override,
  onShowDetails,
  onCompactNow,
  compactDisabledReason,
}: {
  usedTokens: number;
  window: number;
  limit: number;
  isCompactPoint: boolean;
  isEstimate: boolean;
  provider: string | null;
  model: string | null;
  modelLabel: string | null;
  override: number | null;
  onShowDetails?: () => void;
  onCompactNow?: () => void;
  compactDisabledReason?: 'running' | 'needTurn' | null;
}) {
  const { t } = useTranslation('chat');
  const scale = window > 0 ? window : limit;
  const range = autoCompactRange(provider, window);
  const [draft, setDraft] = useState<number>(limit);
  useEffect(() => setDraft(limit), [limit]);
  const pct = (value: number) => (scale > 0 ? Math.min(100, (value / scale) * 100) : 0);
  const usedShare = limit > 0 ? Math.round((usedTokens / limit) * 100) : 0;
  const commit = (value: number) => {
    if (!provider || !model) return;
    writeAutoCompactOverride(provider, model, value);
  };

  return (
    <div className="w-[288px] max-w-full px-2.5 py-2 text-xs" data-naru="context-panel">
      <p className="text-[11px] font-medium text-muted-foreground">{t('contextPanel.title')}</p>
      <p className="mt-1 text-sm font-semibold tabular-nums text-foreground">
        {formatTokenCount(usedTokens)}
        <span className="font-normal text-muted-foreground"> / {isEstimate ? '~' : ''}{formatTokenCount(limit)}</span>
        {limit > 0 && <span className="ml-1.5 text-xs font-normal text-muted-foreground">({usedShare}%)</span>}
      </p>

      {/* The bar is the model's whole window; the line marks where it compacts. */}
      {scale > 0 && (
        <div className="relative mt-2 h-2 rounded-full bg-muted" aria-hidden>
          <div className="absolute inset-y-0 left-0 rounded-full bg-primary/70" style={{ width: `${pct(usedTokens)}%` }} />
          {isCompactPoint && (
            <div className="absolute -inset-y-1 w-0.5 rounded bg-amber-500" style={{ left: `calc(${pct(draft)}% - 1px)` }} />
          )}
        </div>
      )}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-muted-foreground">
        <dt>{t('contextPanel.used')}</dt>
        <dd className="text-right tabular-nums text-foreground">{formatTokenCount(usedTokens)}</dd>
        <dt className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-0.5 rounded bg-amber-500" aria-hidden />
          {isEstimate ? t('contextPanel.compactAtEstimate') : isCompactPoint ? t('contextPanel.compactAt') : t('contextPanel.limit')}
        </dt>
        <dd className="text-right tabular-nums text-foreground">{isEstimate ? '~' : ''}{formatTokenCount(isCompactPoint ? draft : limit)}</dd>
        {window > 0 && (
          <>
            <dt>{t('contextPanel.window')}</dt>
            <dd className="text-right tabular-nums text-foreground">{formatTokenCount(window)}</dd>
          </>
        )}
      </dl>
      <p className="mt-2 leading-relaxed text-muted-foreground">
        {isEstimate
          ? t('contextPanel.explainEstimate')
          : isCompactPoint ? t('contextPanel.explain') : t('contextPanel.explainUnknown')}
      </p>

      <ComposerMenuSeparator />
      {range ? (
        <div className="pt-1" data-naru="context-panel-adjust">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-medium text-foreground">{t('contextPanel.adjustTitle')}</span>
            <span className="tabular-nums text-foreground">
              {formatTokenCount(draft)}
              {window > 0 && <span className="text-muted-foreground"> · {Math.round((draft / window) * 100)}%</span>}
            </span>
          </div>
          <input
            type="range"
            min={range.min}
            max={range.max}
            step={STEP}
            value={Math.min(Math.max(draft, range.min), range.max)}
            onChange={(event) => {
              const value = Number(event.target.value);
              setDraft(value);
              commit(value);
            }}
            aria-label={t('contextPanel.adjustTitle')}
            className="mt-2 w-full accent-primary"
          />
          <div className="flex justify-between text-[11px] tabular-nums text-muted-foreground">
            <span>{formatTokenCount(range.min)}</span>
            <span>{formatTokenCount(range.max)}</span>
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-[11px] text-muted-foreground">
              {t('contextPanel.appliesTo', { model: modelLabel ?? '' })}
            </span>
            {override ? (
              <button
                type="button"
                onClick={() => provider && model && writeAutoCompactOverride(provider, model, null)}
                className="shrink-0 rounded-md px-2 py-1 text-[11px] text-primary hover:bg-accent"
              >
                {t('contextPanel.reset')}
              </button>
            ) : (
              <span className="shrink-0 text-[11px] text-muted-foreground">{t('contextPanel.isDefault')}</span>
            )}
          </div>
        </div>
      ) : (
        <p className="pt-1 leading-relaxed text-muted-foreground">
          {canAdjustAutoCompact(provider)
            ? t('contextPanel.notYet')
            : t('contextPanel.cannotAdjust')}
        </p>
      )}

      {onCompactNow && (
        <>
          <ComposerMenuSeparator />
          <div className="pt-0.5">
            <button
              type="button"
              onClick={onCompactNow}
              disabled={Boolean(compactDisabledReason)}
              data-naru="context-panel-compact-now"
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-border/70 bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-primary/30 hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Minimize2 className="h-3.5 w-3.5 text-primary/80" aria-hidden />
              <span>{t('contextPanel.compactNow')}</span>
            </button>
            {compactDisabledReason && (
              <p className="mt-1 text-center text-[11px] text-muted-foreground">
                {compactDisabledReason === 'running'
                  ? t('contextPanel.compactNowRunning')
                  : t('contextPanel.compactNowNeedTurn')}
              </p>
            )}
          </div>
        </>
      )}

      {onShowDetails && (
        <>
          <ComposerMenuSeparator />
          <button
            type="button"
            onClick={onShowDetails}
            className="w-full rounded-md px-1 py-1 text-left text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {t('contextPanel.details')}
          </button>
        </>
      )}
    </div>
  );
}

/** Memoized: the composer re-renders on every keystroke and this row's numbers only move when a turn ends. */
export default memo(TokenUsageSummary);
