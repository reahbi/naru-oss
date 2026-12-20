import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Ghost, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import {
  ComposerMenuHeading,
  ComposerMenuSeparator,
  ComposerMenuSurface,
} from '@/modules/chat/composer/ComposerMenuPrimitives';
import {
  buildAccountWindowSummaries,
  buildUsageRows,
  formatResetText,
  formatUpdatedAgo,
  hasPlanUsageRows,
  leftOf,
  RING_C,
  RING_R,
  toneFor,
  type UsageRowItem,
} from '@/modules/chat/composer/planUsageFormat';
import { formatTokenCount, usedTokensOf } from '@/modules/chat/composer/TokenUsageSummary';
import { useComposerMenuAnchor } from '@/modules/chat/hooks/useComposerMenuAnchor';
import type {
  GatewayPlanUsage,
  OverviewProviderId,
  OverviewRefreshTarget,
  PlanUsage,
  ProviderPlanOverviewItem,
} from '@/modules/chat/hooks/usePlanUsage';
import type { ComposerMenuAnchor, LLMProvider } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';
import { cn } from '@/shared/utils';

export { hasPlanUsageRows };

const SINGLE_PANEL_W = 288;
const MULTI_PANEL_W = 352;
const EDGE = 8;

/**
 * The chip sits at the left of the composer, so left-aligning the panel to the
 * trigger keeps it cleanly inside the chat column (never overlapping the sidebar)
 * while still clamping safely to the viewport edges on narrower windows.
 */
function fitAnchor(
  anchor: ComposerMenuAnchor,
  panelWidth: number,
  triggerEl: HTMLElement | null,
): ComposerMenuAnchor {
  const width = Math.min(panelWidth, window.innerWidth - 2 * EDGE);
  if (triggerEl) {
    const rect = triggerEl.getBoundingClientRect();
    const left = Math.max(EDGE, Math.min(rect.left, window.innerWidth - EDGE - width));
    return {
      ...anchor,
      right: Math.max(EDGE, window.innerWidth - (left + width)),
      maxWidth: width,
    };
  }
  if (anchor.maxWidth >= panelWidth) return anchor;
  return { ...anchor, right: Math.max(EDGE, window.innerWidth - EDGE - width), maxWidth: width };
}

function UsageRow({ row, now, locale }: { row: UsageRowItem; now: number; locale: string | undefined }) {
  const { t } = useTranslation('chat');
  const { left } = leftOf(row.window, now);
  const tone = toneFor(left);
  const resetText = formatResetText(row.window, now, t, locale);

  return (
    <div className="px-2.5 py-2">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="font-medium text-foreground">{row.label}</span>
        <span className={cn('font-semibold tabular-nums', tone.text)}>{t('planUsage.left', { pct: left })}</span>
      </div>
      <div
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label={row.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={left}
      >
        <div className={cn('h-full rounded-full transition-[width] duration-500', tone.bar)} style={{ width: `${left}%` }} />
      </div>
      {resetText && <p className="mt-1 text-[11px] text-muted-foreground">{resetText}</p>}
    </div>
  );
}

function SecondaryProviderRow({
  item,
  now,
  locale,
  isRefreshing,
  canSwitchProvider,
  canHandoffProvider,
  handoffDisabled,
  onRefresh,
  onSelectProvider,
  onHandoffProvider,
}: {
  item: ProviderPlanOverviewItem;
  now: number;
  locale: string | undefined;
  isRefreshing: boolean;
  canSwitchProvider?: boolean;
  canHandoffProvider?: boolean;
  handoffDisabled?: boolean;
  onRefresh?: (provider: OverviewProviderId) => void;
  onSelectProvider?: (provider: LLMProvider) => void;
  onHandoffProvider?: (provider: LLMProvider) => void;
}) {
  const { t } = useTranslation('chat');
  const [expanded, setExpanded] = useState(false);

  const usage = hasPlanUsageRows(item.usage) ? item.usage : null;
  const rowsData = useMemo(() => (usage ? buildUsageRows(usage, t) : null), [usage, t]);
  const summaryRows = rowsData ? rowsData.chipRows.slice(0, 2) : [];
  const lefts = summaryRows.map((row) => leftOf(row.window, now).left);
  const lowest = lefts.length > 0 ? Math.min(...lefts) : null;
  const tone = lowest !== null ? toneFor(lowest) : null;

  return (
    <div className="rounded-lg px-1.5 py-1 transition-colors hover:bg-accent/50" data-naru="usage-popover-provider" data-provider={item.provider}>
      <div className="flex items-center gap-2 px-1 py-1">
        <button
          type="button"
          onClick={() => usage && setExpanded((prev) => !prev)}
          disabled={!usage}
          aria-expanded={usage ? expanded : undefined}
          className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
        >
          <LLMProviderLogo provider={item.provider} className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-xs font-medium text-foreground">{item.displayName}</span>
              {item.planLabel && (
                <span className="shrink-0 rounded-full border border-border/60 bg-muted/60 px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
                  {item.planLabel}
                </span>
              )}
            </span>
            {usage && summaryRows.length > 0 ? (
              <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] tabular-nums text-muted-foreground">
                {summaryRows.map((row, idx) => (
                  <span key={row.key}>
                    {row.short}{' '}
                    <span className={cn('font-semibold', toneFor(lefts[idx]).text)}>{lefts[idx]}%</span>
                  </span>
                ))}
              </span>
            ) : (
              <span className="mt-0.5 block text-[11px] text-muted-foreground">
                {isRefreshing
                  ? t('planUsage.refreshing', { defaultValue: 'Refreshing…' })
                  : t('planUsage.notLoadedYet', { defaultValue: 'Not checked yet' })}
              </span>
            )}
          </span>

          {usage && (
            <ChevronDown
              className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-200', expanded && 'rotate-180')}
              aria-hidden
            />
          )}
        </button>

        {!usage && onRefresh && (
          <button
            type="button"
            onClick={() => onRefresh(item.provider)}
            disabled={isRefreshing}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary/30 hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={cn('h-3 w-3', isRefreshing && 'animate-spin')} aria-hidden />
            {t('planUsage.loadNow', { defaultValue: 'Check' })}
          </button>
        )}

        {canSwitchProvider && onSelectProvider && (
          <button
            type="button"
            onClick={() => onSelectProvider(item.provider)}
            className="shrink-0 rounded-md border border-border/70 bg-background/80 px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-primary/35 hover:bg-accent"
          >
            {t('planUsage.switchTo', { defaultValue: 'Switch' })}
          </button>
        )}

        {!canSwitchProvider && canHandoffProvider && onHandoffProvider && (
          <button
            type="button"
            data-naru="usage-popover-handoff"
            data-provider={item.provider}
            disabled={handoffDisabled}
            onClick={() => onHandoffProvider(item.provider)}
            className="shrink-0 rounded-md border border-border/70 bg-background/80 px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-primary/35 hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('sessionHandoff.continueButton')}
          </button>
        )}
      </div>

      {usage && lowest !== null && tone && !expanded && (
        <div className="px-1 pb-1">
          <div className="h-1 overflow-hidden rounded-full bg-muted">
            <div className={cn('h-full rounded-full transition-[width] duration-500', tone.bar)} style={{ width: `${lowest}%` }} />
          </div>
        </div>
      )}

      {usage && rowsData && expanded && (
        <div className="mt-1 rounded-lg border border-border/50 bg-background/60 py-0.5">
          {rowsData.primaryRows.map((row) => <UsageRow key={row.key} row={row} now={now} locale={locale} />)}
          {rowsData.modelRows.length > 0 && rowsData.primaryRows.length > 0 && <ComposerMenuSeparator />}
          {rowsData.modelRows.map((row) => <UsageRow key={row.key} row={row} now={now} locale={locale} />)}
        </div>
      )}
    </div>
  );
}

function formatCredits(value: number, locale: string | undefined): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: value >= 100 ? 0 : 1 }).format(value);
}

function isBoundedGateway(gateway: GatewayPlanUsage): gateway is GatewayPlanUsage & { limit: number; remaining: number; leftPct: number } {
  return gateway.limit !== null && gateway.remaining !== null && gateway.leftPct !== null;
}

function GatewayPrimaryBlock({
  gateway,
  now,
  locale,
  isCurrent,
  showCurrentBadge,
}: {
  gateway: GatewayPlanUsage;
  now: number;
  locale: string | undefined;
  isCurrent: boolean;
  showCurrentBadge: boolean;
}) {
  const { t } = useTranslation('chat');
  const bounded = isBoundedGateway(gateway);
  const tone = bounded ? toneFor(gateway.leftPct) : toneFor(100);
  const usedText = formatCredits(gateway.used, locale);
  const remainingText = bounded ? formatCredits(gateway.remaining, locale) : '';
  const limitText = bounded ? formatCredits(gateway.limit, locale) : '';
  const resetText = formatResetText({ usedPct: bounded ? 100 - gateway.leftPct : 0, resetsAt: gateway.resetsAt }, now, t, locale);

  return (
    <div data-naru="usage-popover-gateway">
      <div className="flex items-center justify-between gap-2 px-2.5 pb-1 pt-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <Ghost className="h-3.5 w-3.5 shrink-0 text-violet-600 dark:text-violet-400" aria-hidden />
          <span className="truncate text-xs font-semibold text-foreground">{gateway.name}</span>
          {gateway.planLabel && (
            <span className="shrink-0 rounded-full border border-border/60 bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground">
              {gateway.planLabel}
            </span>
          )}
        </div>
        {isCurrent && showCurrentBadge && (
          <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
            {t('planUsage.currentBadge', { defaultValue: 'Active' })}
          </span>
        )}
      </div>

      <div className="px-2.5 py-2">
        {bounded ? (
          <>
            <div className="flex items-baseline justify-between gap-3 text-xs">
              <span className="font-medium tabular-nums text-foreground">
                {t('planUsage.creditsLeft', { remaining: remainingText, limit: limitText, defaultValue: '{{remaining}} / {{limit}} credits left' })}
              </span>
              <span className={cn('font-semibold tabular-nums', tone.text)}>
                {t('planUsage.left', { pct: gateway.leftPct })}
              </span>
            </div>
            <div
              className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-label={gateway.name}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={gateway.leftPct}
            >
              <div className={cn('h-full rounded-full transition-[width] duration-500', tone.bar)} style={{ width: `${gateway.leftPct}%` }} />
            </div>
          </>
        ) : (
          <div className="flex items-baseline justify-between gap-3 text-xs">
            <span className="font-medium tabular-nums text-foreground">
              {t('planUsage.creditsUsedThisMonth', { used: usedText, defaultValue: '{{used}} credits used this month' })}
            </span>
          </div>
        )}
        {resetText && <p className="mt-1 text-[11px] text-muted-foreground">{resetText}</p>}
      </div>

      {gateway.accounts.length >= 2 && (
        <div className="space-y-1 px-2.5 pb-1.5">
          {gateway.accounts.map((acc) => {
            const accBounded = acc.limit !== null && acc.remaining !== null && acc.leftPct !== null;
            const accTone = accBounded ? toneFor(acc.leftPct as number) : toneFor(100);
            return (
              <div key={acc.id} className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="min-w-0 truncate">
                  {acc.email ?? acc.id}
                  {acc.plan && <span className="ml-1 text-[10px]">({acc.plan})</span>}
                </span>
                <span className={cn('shrink-0 font-medium tabular-nums', accTone.text)}>
                  {accBounded
                    ? `${formatCredits(acc.remaining as number, locale)} / ${formatCredits(acc.limit as number, locale)}`
                    : t('planUsage.creditsUsedShort', { used: formatCredits(acc.used, locale), defaultValue: '{{used}} cr' })}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function GatewaySecondaryRow({
  gateway,
  now,
  locale,
}: {
  gateway: GatewayPlanUsage;
  now: number;
  locale: string | undefined;
}) {
  const { t } = useTranslation('chat');
  const [expanded, setExpanded] = useState(false);
  const bounded = isBoundedGateway(gateway);
  const tone = bounded ? toneFor(gateway.leftPct) : toneFor(100);
  const usedText = formatCredits(gateway.used, locale);
  const remainingText = bounded ? formatCredits(gateway.remaining, locale) : '';
  const limitText = bounded ? formatCredits(gateway.limit, locale) : '';
  const resetText = formatResetText({ usedPct: bounded ? 100 - gateway.leftPct : 0, resetsAt: gateway.resetsAt }, now, t, locale);

  return (
    <div className="rounded-lg px-1.5 py-1 transition-colors hover:bg-accent/50" data-naru="usage-popover-gateway">
      <div className="flex items-center gap-2 px-1 py-1">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <Ghost className="h-3.5 w-3.5 shrink-0 text-violet-600 dark:text-violet-400" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-xs font-medium text-foreground">{gateway.name}</span>
              {gateway.planLabel && (
                <span className="shrink-0 rounded-full border border-border/60 bg-muted/60 px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
                  {gateway.planLabel}
                </span>
              )}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] tabular-nums text-muted-foreground">
              {bounded ? (
                <>
                  <span>{t('planUsage.creditsLeft', { remaining: remainingText, limit: limitText, defaultValue: '{{remaining}} / {{limit}} credits left' })}</span>
                  <span className={cn('font-semibold', tone.text)}>{gateway.leftPct}%</span>
                </>
              ) : (
                <span>{t('planUsage.creditsUsedThisMonth', { used: usedText, defaultValue: '{{used}} credits used this month' })}</span>
              )}
            </span>
          </span>
          <ChevronDown
            className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-200', expanded && 'rotate-180')}
            aria-hidden
          />
        </button>
      </div>

      {bounded && !expanded && (
        <div className="px-1 pb-1">
          <div className="h-1 overflow-hidden rounded-full bg-muted">
            <div className={cn('h-full rounded-full transition-[width] duration-500', tone.bar)} style={{ width: `${gateway.leftPct}%` }} />
          </div>
        </div>
      )}

      {expanded && (
        <div className="mt-1 space-y-1.5 rounded-lg border border-border/50 bg-background/60 px-2.5 py-2 text-[11px] text-muted-foreground">
          {resetText && <p>{resetText}</p>}
          {gateway.accounts.map((acc) => {
            const accBounded = acc.limit !== null && acc.remaining !== null && acc.leftPct !== null;
            return (
              <div key={acc.id} className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate">
                  {acc.email ?? acc.id}
                  {acc.plan && <span className="ml-1 text-[10px]">({acc.plan})</span>}
                </span>
                <span className={cn('shrink-0 font-semibold tabular-nums', accBounded ? toneFor(acc.leftPct as number).text : 'text-foreground')}>
                  {accBounded
                    ? `${formatCredits(acc.remaining as number, locale)} / ${formatCredits(acc.limit as number, locale)}`
                    : t('planUsage.creditsUsedShort', { used: formatCredits(acc.used, locale), defaultValue: '{{used}} cr' })}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

type PlanUsageChipProps = {
  usage: PlanUsage | null;
  tokenUsage?: Record<string, unknown> | null;
  overview?: ProviderPlanOverviewItem[];
  gatewayUsage?: GatewayPlanUsage | null;
  activeProvider?: LLMProvider;
  activeModel?: string | null;
  refreshingProvider?: 'all' | OverviewRefreshTarget | null;
  onRefresh?: (provider?: OverviewRefreshTarget) => void;
  onSelectProvider?: (provider: LLMProvider) => void;
  onSelectAccount?: (provider: OverviewProviderId, accountId: string) => void;
  canSwitchProvider?: boolean;
  canHandoffProvider?: boolean;
  handoffDisabled?: boolean;
  onHandoffProvider?: (provider: LLMProvider) => void;
};

/**
 * naru: rendered by chat's ChatComposer. One small ring for how much of the
 * active plan is left (the lower window); opening it shows detailed windows for
 * the current AI alongside all other active paid AIs connected on this computer.
 */
function PlanUsageChip({
  usage,
  tokenUsage = null,
  overview,
  gatewayUsage = null,
  activeProvider,
  activeModel = null,
  refreshingProvider = null,
  onRefresh,
  onSelectProvider,
  onSelectAccount,
  canSwitchProvider = false,
  canHandoffProvider = false,
  handoffDisabled = false,
  onHandoffProvider,
}: PlanUsageChipProps) {
  const { t, i18n } = useTranslation('chat');
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);

  const paidOverview = useMemo(
    () => (overview ?? []).filter((item) => item.activePaid),
    [overview],
  );
  const isGatewayActive = Boolean(
    gatewayUsage
    && activeProvider === 'claude'
    && activeModel
    && activeModel.startsWith(gatewayUsage.modelPrefix),
  );
  const isMultiMode = paidOverview.length > 0 || Boolean(gatewayUsage);
  const panelWidth = isMultiMode ? MULTI_PANEL_W : SINGLE_PANEL_W;

  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close, panelWidth);
  // Ticks once a minute so reset countdowns and a window that just reset stay right.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const locale = i18n.resolvedLanguage || undefined;

  const activeOverviewItem = useMemo(() => {
    if (!isMultiMode) return null;
    return paidOverview.find((item) => item.provider === activeProvider) ?? paidOverview[0] ?? null;
  }, [isMultiMode, paidOverview, activeProvider]);

  const primaryUsage = hasPlanUsageRows(usage)
    ? usage
    : (activeOverviewItem && hasPlanUsageRows(activeOverviewItem.usage) ? activeOverviewItem.usage : null);

  const showGatewayAsPrimary = Boolean(
    gatewayUsage && (isGatewayActive || (!primaryUsage && paidOverview.length === 0)),
  );

  const otherPaidProviders = useMemo(() => {
    if (!isMultiMode) return [];
    if (showGatewayAsPrimary) return paidOverview;
    const primaryId = activeOverviewItem?.provider;
    return paidOverview.filter((item) => item.provider !== primaryId);
  }, [isMultiMode, showGatewayAsPrimary, paidOverview, activeOverviewItem]);

  if (!primaryUsage && paidOverview.length === 0 && !gatewayUsage) {
    return null;
  }

  const rowsData = primaryUsage ? buildUsageRows(primaryUsage, t) : null;
  const rows = rowsData?.primaryRows ?? [];
  const modelRows = rowsData?.modelRows ?? [];
  const chipRows = rowsData?.chipRows ?? [];

  const gatewayBounded = Boolean(gatewayUsage && isBoundedGateway(gatewayUsage));
  const lefts = chipRows.map((row) => leftOf(row.window, now).left);
  const lowest = showGatewayAsPrimary && gatewayUsage
    ? (gatewayBounded ? gatewayUsage.leftPct : null)
    : (lefts.length > 0 ? Math.min(...lefts) : null);
  const tone = lowest !== null ? toneFor(lowest) : toneFor(100);

  const latestFetchedAt = (showGatewayAsPrimary ? gatewayUsage?.fetchedAt : null)
    ?? primaryUsage?.fetchedAt
    ?? paidOverview.find((item) => item.usage?.fetchedAt)?.usage?.fetchedAt
    ?? gatewayUsage?.fetchedAt
    ?? null;
  const updated = formatUpdatedAgo(latestFetchedAt, now, t);
  const label = t('planUsage.trigger');
  const usedTokens = usedTokensOf(tokenUsage);
  const tokensText = formatTokenCount(usedTokens);

  const tooltipParts: string[] = [
    t('misc.tokensUsedShort', { tokens: tokensText, defaultValue: '{{tokens}} tokens' }),
  ];
  if (showGatewayAsPrimary && gatewayUsage) {
    tooltipParts.push(
      isBoundedGateway(gatewayUsage)
        ? `${gatewayUsage.name} ${t('planUsage.creditsLeft', {
          remaining: formatCredits(gatewayUsage.remaining, locale),
          limit: formatCredits(gatewayUsage.limit, locale),
          defaultValue: '{{remaining}} / {{limit}} credits left',
        })} (${gatewayUsage.leftPct}%)`
        : `${gatewayUsage.name} ${t('planUsage.creditsUsedThisMonth', {
          used: formatCredits(gatewayUsage.used, locale),
          defaultValue: '{{used}} credits used this month',
        })}`,
    );
  } else if (chipRows.length > 0) {
    tooltipParts.push(...chipRows.map((row, index) => `${row.short} ${lefts[index]}%`));
  }
  for (const other of otherPaidProviders) {
    if (hasPlanUsageRows(other.usage)) {
      const otherData = buildUsageRows(other.usage, t);
      const otherLefts = otherData.chipRows.map((row) => leftOf(row.window, now).left);
      if (otherLefts.length > 0) {
        tooltipParts.push(`${other.displayName} ${Math.min(...otherLefts)}%`);
      }
    }
  }
  if (!showGatewayAsPrimary && gatewayUsage) {
    tooltipParts.push(
      isBoundedGateway(gatewayUsage)
        ? `${gatewayUsage.name} ${formatCredits(gatewayUsage.remaining, locale)} / ${formatCredits(gatewayUsage.limit, locale)}`
        : `${gatewayUsage.name} ${t('planUsage.creditsUsedShort', { used: formatCredits(gatewayUsage.used, locale), defaultValue: '{{used}} cr' })}`,
    );
  }
  const tooltip = tooltipParts.join(' · ');

  const isActiveSameAsPrimary = !activeProvider || activeOverviewItem?.provider === activeProvider;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          setNow(Date.now());
          updateAnchor();
          setIsOpen((current) => !current);
        }}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={label}
        title={tooltip}
        data-naru="usage-ring"
        className={cn(
          'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-background/70 text-xs text-muted-foreground shadow-sm transition-colors hover:border-primary/25 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:w-auto sm:justify-start sm:gap-2 sm:px-2.5',
          isOpen && 'border-primary/25 text-foreground',
        )}
      >
        {showGatewayAsPrimary && gatewayUsage && !isBoundedGateway(gatewayUsage) ? (
          <>
            <Ghost className="h-3.5 w-3.5 shrink-0 text-violet-600 dark:text-violet-400" aria-hidden />
            <span
              data-naru="gateway-credits-inline"
              className="hidden text-[11px] font-medium tabular-nums text-foreground sm:inline"
            >
              {t('planUsage.creditsUsedShort', { used: formatCredits(gatewayUsage.used, locale), defaultValue: '{{used}} cr' })}
            </span>
          </>
        ) : (
          <>
            <span className="relative grid h-7 w-7 place-items-center" aria-hidden>
              <svg viewBox="0 0 28 28" className="absolute inset-0 h-7 w-7 -rotate-90">
                <circle cx="14" cy="14" r={RING_R} fill="none" strokeWidth="2.5" className="stroke-muted" />
                {lowest !== null && (
                  <circle
                    cx="14"
                    cy="14"
                    r={RING_R}
                    fill="none"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    stroke="currentColor"
                    strokeDasharray={RING_C}
                    strokeDashoffset={RING_C * (1 - lowest / 100)}
                    className={cn('transition-[stroke-dashoffset] duration-500', tone.ring)}
                  />
                )}
              </svg>
              <span className={cn('relative text-[9px] font-semibold leading-none tabular-nums', tone.text)}>
                {lowest !== null ? lowest : '–'}
              </span>
            </span>
            {showGatewayAsPrimary && gatewayUsage && isBoundedGateway(gatewayUsage) && (
              <span
                data-naru="gateway-credits-inline"
                className={cn('hidden text-[11px] font-medium tabular-nums sm:inline', tone.text)}
              >
                {formatCredits(gatewayUsage.remaining, locale)} / {formatCredits(gatewayUsage.limit, locale)}
              </span>
            )}
          </>
        )}
      </button>

      {isOpen && anchor && createPortal(
        <ComposerMenuSurface anchor={fitAnchor(anchor, panelWidth, triggerRef.current)} menuRef={menuRef} ariaLabel={label}>
          <div className={cn('max-w-full', isMultiMode ? 'w-[21rem]' : 'w-72')}>
            <div className="flex items-center justify-between gap-2">
              <ComposerMenuHeading>{t('planUsage.heading')}</ComposerMenuHeading>
              {onRefresh && (
                <button
                  type="button"
                  onClick={() => onRefresh()}
                  disabled={refreshingProvider !== null}
                  aria-label={t('planUsage.refresh', { defaultValue: 'Refresh' })}
                  title={t('planUsage.refresh', { defaultValue: 'Refresh' })}
                  className="mr-1.5 inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                >
                  <RefreshCw
                    className={cn('h-3 w-3', refreshingProvider !== null && 'animate-spin')}
                    aria-hidden
                  />
                  <span>{t('planUsage.refresh', { defaultValue: 'Refresh' })}</span>
                </button>
              )}
            </div>

            {showGatewayAsPrimary && gatewayUsage ? (
              <GatewayPrimaryBlock
                gateway={gatewayUsage}
                now={now}
                locale={locale}
                isCurrent={isGatewayActive}
                showCurrentBadge={otherPaidProviders.length > 0}
              />
            ) : (
              <>
                {isMultiMode && activeOverviewItem && (
                  <div className="flex items-center justify-between gap-2 px-2.5 pb-1 pt-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <LLMProviderLogo provider={activeOverviewItem.provider} className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate text-xs font-semibold text-foreground">
                        {activeOverviewItem.displayName}
                      </span>
                      {activeOverviewItem.planLabel && (
                        <span className="shrink-0 rounded-full border border-border/60 bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground">
                          {activeOverviewItem.planLabel}
                        </span>
                      )}
                    </div>
                    {isActiveSameAsPrimary && (otherPaidProviders.length > 0 || Boolean(gatewayUsage)) && (
                      <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                        {t('planUsage.currentBadge', { defaultValue: 'Active' })}
                      </span>
                    )}
                  </div>
                )}

                {primaryUsage ? (
                  <>
                    {rows.map((row) => <UsageRow key={row.key} row={row} now={now} locale={locale} />)}
                    {modelRows.length > 0 && rows.length > 0 && <ComposerMenuSeparator />}
                    {modelRows.map((row) => <UsageRow key={row.key} row={row} now={now} locale={locale} />)}
                  </>
                ) : (
                  activeOverviewItem && (
                    <div className="flex items-center justify-between gap-2 px-2.5 py-2 text-xs text-muted-foreground">
                      <span>
                        {refreshingProvider === activeOverviewItem.provider || refreshingProvider === 'all'
                          ? t('planUsage.refreshing', { defaultValue: 'Refreshing…' })
                          : t('planUsage.notLoadedYet', { defaultValue: 'Not checked yet' })}
                      </span>
                      {onRefresh && (
                        <button
                          type="button"
                          onClick={() => onRefresh(activeOverviewItem.provider)}
                          disabled={refreshingProvider !== null}
                          className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent disabled:opacity-50"
                        >
                          <RefreshCw
                            className={cn(
                              'h-3 w-3',
                              (refreshingProvider === activeOverviewItem.provider || refreshingProvider === 'all') && 'animate-spin',
                            )}
                            aria-hidden
                          />
                          {t('planUsage.loadNow', { defaultValue: 'Check' })}
                        </button>
                      )}
                    </div>
                  )
                )}

                {activeOverviewItem?.accountPool && activeOverviewItem.accountPool.accounts.length >= 2 && onSelectAccount && (
                  <>
                    <ComposerMenuSeparator />
                    <ComposerMenuHeading>
                      {t('accountPool.registeredHeading', { count: activeOverviewItem.accountPool.accounts.length })}
                    </ComposerMenuHeading>
                    <div className="space-y-1 px-2 pb-1.5" data-naru="usage-chip-accounts">
                      {activeOverviewItem.accountPool.accounts.map((acc) => {
                        const summaries = buildAccountWindowSummaries(acc.usage, now, t, locale);
                        const resetSummaries = summaries.filter((entry) => Boolean(entry.resetText));
                        return (
                          <button
                            key={acc.id}
                            type="button"
                            onClick={() => {
                              onSelectAccount(activeOverviewItem.provider, acc.id);
                              close();
                            }}
                            className={cn(
                              'flex w-full flex-col gap-0.5 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors',
                              acc.active
                                ? 'border-primary/40 bg-primary/10 font-semibold text-foreground'
                                : 'border-border/60 bg-muted/30 text-muted-foreground hover:border-primary/30 hover:text-foreground',
                            )}
                          >
                            <span className="flex w-full items-center justify-between gap-2">
                              <span className="min-w-0 truncate">
                                {acc.active ? '● ' : '○ '}
                                {acc.alias}
                                {acc.planLabel && (
                                  <span className="ml-1 text-[10px] font-normal text-muted-foreground">({acc.planLabel})</span>
                                )}
                                {acc.pendingSwitch && (
                                  <span className="ml-1 text-[10px] text-blue-600 dark:text-blue-400">({t('accountPool.pendingSwitchShort')})</span>
                                )}
                              </span>
                              <span className="flex shrink-0 items-center gap-1.5 text-[11px] font-medium tabular-nums">
                                {summaries.length > 0 ? (
                                  summaries.map((entry, idx) => (
                                    <span key={entry.key} className="inline-flex items-center gap-1">
                                      {idx > 0 && <span className="text-muted-foreground/50" aria-hidden>·</span>}
                                      <span className="text-muted-foreground">{entry.short}</span>
                                      <span className={entry.tone.text}>{entry.left}%</span>
                                    </span>
                                  ))
                                ) : (
                                  <span className="text-muted-foreground">{t('accountPool.unchecked')}</span>
                                )}
                              </span>
                            </span>
                            {resetSummaries.length > 0 && (
                              <span className="block space-y-0.5 pl-3 text-[10px] font-normal leading-tight text-muted-foreground">
                                {resetSummaries.map((entry) => (
                                  <span key={entry.key} className="block">
                                    {entry.short} · {entry.resetText}
                                  </span>
                                ))}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </>
            )}

            {(otherPaidProviders.length > 0 || (!showGatewayAsPrimary && Boolean(gatewayUsage))) && (
              <>
                <ComposerMenuSeparator />
                <ComposerMenuHeading>
                  {t('planUsage.otherProviders', { defaultValue: 'Other connected AIs' })}
                </ComposerMenuHeading>
                <div className="space-y-0.5 pb-1">
                  {otherPaidProviders.map((item) => (
                    <SecondaryProviderRow
                      key={item.provider}
                      item={item}
                      now={now}
                      locale={locale}
                      isRefreshing={refreshingProvider === 'all' || refreshingProvider === item.provider}
                      canSwitchProvider={canSwitchProvider}
                      canHandoffProvider={canHandoffProvider}
                      handoffDisabled={handoffDisabled}
                      onRefresh={onRefresh}
                      onSelectProvider={onSelectProvider ? (next) => {
                        onSelectProvider(next);
                        close();
                      } : undefined}
                      onHandoffProvider={onHandoffProvider ? (next) => {
                        onHandoffProvider(next);
                        close();
                      } : undefined}
                    />
                  ))}
                  {!showGatewayAsPrimary && gatewayUsage && (
                    <GatewaySecondaryRow gateway={gatewayUsage} now={now} locale={locale} />
                  )}
                </div>
              </>
            )}

            {latestFetchedAt && (
              <p className="px-2.5 pb-1.5 pt-1 text-[11px] text-muted-foreground/70">
                {t('planUsage.updated', { ago: updated })}
              </p>
            )}
          </div>
        </ComposerMenuSurface>,
        document.body,
      )}
    </>
  );
}

export default memo(PlanUsageChip);
