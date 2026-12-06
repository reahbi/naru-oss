import { memo, useEffect, useMemo, useState } from 'react';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import {
  buildUsageRows,
  formatResetText,
  formatUpdatedAgo,
  hasPlanUsageRows,
  leftOf,
  RING_C,
  RING_R,
  toneFor,
} from '@/modules/chat/composer/planUsageFormat';
import type {
  OverviewProviderId,
  ProviderPlanOverviewItem,
} from '@/modules/chat/hooks/usePlanUsage';
import type { LLMProvider } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';
import { cn } from '@/shared/utils';

type PlanUsageOverviewStripProps = {
  providers: ProviderPlanOverviewItem[];
  activeProvider: LLMProvider;
  fetchedAt?: string | null;
  refreshingProvider?: 'all' | OverviewProviderId | null;
  onRefresh?: (provider?: OverviewProviderId) => void;
  onSelectProvider?: (provider: LLMProvider) => void;
  onSelectAccount?: (provider: OverviewProviderId, accountId: string) => void;
};

function MiniRing({ pct }: { pct: number }) {
  const tone = toneFor(pct);
  return (
    <span className="relative grid h-7 w-7 shrink-0 place-items-center" aria-hidden>
      <svg viewBox="0 0 28 28" className="absolute inset-0 h-7 w-7 -rotate-90">
        <circle cx="14" cy="14" r={RING_R} fill="none" strokeWidth="2.5" className="stroke-muted" />
        <circle
          cx="14"
          cy="14"
          r={RING_R}
          fill="none"
          strokeWidth="2.5"
          strokeLinecap="round"
          stroke="currentColor"
          strokeDasharray={RING_C}
          strokeDashoffset={RING_C * (1 - pct / 100)}
          className={cn('transition-[stroke-dashoffset] duration-500', tone.ring)}
        />
      </svg>
      <span className={cn('relative text-[9px] font-semibold leading-none tabular-nums', tone.text)}>
        {pct}
      </span>
    </span>
  );
}

function ProviderQuotaCard({
  item,
  isSelected,
  isRefreshing,
  now,
  locale,
  onRefresh,
  onSelect,
  onSelectAccount,
}: {
  item: ProviderPlanOverviewItem;
  isSelected: boolean;
  isRefreshing: boolean;
  now: number;
  locale: string | undefined;
  onRefresh?: (provider: OverviewProviderId) => void;
  onSelect?: (provider: LLMProvider) => void;
  onSelectAccount?: (provider: OverviewProviderId, accountId: string) => void;
}) {
  const { t } = useTranslation('chat');
  const [modelsExpanded, setModelsExpanded] = useState(false);
  const [accountsExpanded, setAccountsExpanded] = useState(false);
  const accounts = item.accountPool?.accounts ?? [];
  const activeAccount = accounts.find((acc) => acc.active) ?? accounts[0] ?? null;
  const activeAccountIdx = activeAccount ? accounts.findIndex((acc) => acc.id === activeAccount.id) + 1 : 0;

  const usage = hasPlanUsageRows(item.usage) ? item.usage : null;
  const rowsData = useMemo(() => (usage ? buildUsageRows(usage, t) : null), [usage, t]);

  const primaryRows = rowsData?.primaryRows ?? [];
  const modelRows = rowsData?.modelRows ?? [];
  const visibleBars = primaryRows.length > 0 ? primaryRows : modelRows.slice(0, 2);
  const extraModelRows = primaryRows.length > 0 ? modelRows : modelRows.slice(2);

  const lefts = (rowsData?.chipRows ?? []).map((row) => leftOf(row.window, now).left);
  const lowest = lefts.length > 0 ? Math.min(...lefts) : null;
  const isExhausted = lowest !== null && lowest <= 10;

  // Surface the reset countdown for the tightest (lowest remaining) window.
  const urgentRow = useMemo(() => {
    if (visibleBars.length === 0) return null;
    return visibleBars.reduce((tightest, row) => {
      const a = leftOf(tightest.window, now).left;
      const b = leftOf(row.window, now).left;
      return b < a ? row : tightest;
    }, visibleBars[0]);
  }, [visibleBars, now]);

  const resetLine = urgentRow ? formatResetText(urgentRow.window, now, t, locale) : '';

  return (
    <div
      data-naru="usage-overview-card"
      data-provider={item.provider}
      data-selected={isSelected ? 'true' : 'false'}
      className={cn(
        'group flex flex-col justify-between rounded-2xl border p-3.5 transition-all duration-200',
        isSelected
          ? 'border-primary/40 bg-card shadow-sm ring-1 ring-primary/10'
          : isExhausted
            ? 'border-border/55 bg-card/55 hover:border-border hover:bg-card/85'
            : 'border-border/75 bg-card/75 hover:border-primary/30 hover:bg-card hover:shadow-sm',
      )}
    >
      <div>
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelect?.(item.provider)}
            disabled={!onSelect}
            className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded-md"
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background/80">
              <LLMProviderLogo provider={item.provider} className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="truncate text-[13px] font-semibold tracking-tight text-foreground">
                  {item.displayName}
                </span>
                {item.planLabel && (
                  <span className="shrink-0 rounded-full border border-border/60 bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground">
                    {item.planLabel}
                  </span>
                )}
              </span>
            </span>
          </button>

          {lowest !== null ? (
            <MiniRing pct={lowest} />
          ) : (
            <button
              type="button"
              onClick={() => onRefresh?.(item.provider)}
              disabled={isRefreshing || !onRefresh}
              aria-label={t('planUsage.loadNow', { defaultValue: 'Check' })}
              className="inline-flex h-7 items-center gap-1 rounded-full border border-border/70 bg-background/80 px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary/30 hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw className={cn('h-3 w-3', isRefreshing && 'animate-spin')} aria-hidden />
              <span>{isRefreshing ? t('planUsage.refreshing', { defaultValue: 'Refreshing…' }) : t('planUsage.loadNow', { defaultValue: 'Check' })}</span>
            </button>
          )}
        </div>

        {accounts.length >= 2 && activeAccount && (
          <div className="mt-2">
            <button
              type="button"
              onClick={() => setAccountsExpanded((prev) => !prev)}
              aria-expanded={accountsExpanded}
              data-naru="usage-overview-account-chip"
              className="flex w-full items-center justify-between rounded-lg border border-border/60 bg-muted/40 px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-primary/35"
            >
              <span className="truncate">
                {activeAccount.alias} ({activeAccountIdx}/{accounts.length})
              </span>
              <ChevronDown
                className={cn('h-3 w-3 shrink-0 text-muted-foreground transition-transform', accountsExpanded && 'rotate-180')}
                aria-hidden
              />
            </button>
            {accountsExpanded && (
              <div className="mt-1.5 space-y-1 border-t border-dashed border-border/60 pt-1.5">
                {accounts.map((acc) => {
                  const primaryWin = acc.usage?.fiveHour ?? acc.usage?.weekly ?? null;
                  const primaryPrefix = acc.usage?.fiveHour ? '5h' : acc.usage?.weekly ? t('accountPool.weeklyShort') : null;
                  const primaryLeft = primaryWin ? leftOf(primaryWin, now).left : null;
                  const accTone = primaryLeft !== null ? toneFor(primaryLeft) : toneFor(100);
                  const resetShort = primaryWin ? formatResetText(primaryWin, now, t, locale) : '';
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => {
                        onSelectAccount?.(item.provider, acc.id);
                        setAccountsExpanded(false);
                      }}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-md border px-2 py-1 text-left text-[11px] transition-colors',
                        acc.active
                          ? 'border-primary/35 bg-primary/10 font-semibold text-foreground'
                          : 'border-transparent bg-muted/35 text-muted-foreground hover:border-primary/30 hover:text-foreground',
                      )}
                    >
                      <span className="min-w-0 truncate">
                        {acc.active ? '● ' : '○ '}
                        {acc.alias}
                        {acc.planLabel && (
                          <span className="ml-1 text-[10px] font-normal text-muted-foreground">({acc.planLabel})</span>
                        )}
                      </span>
                      <span className={cn('shrink-0 tabular-nums', accTone.text)}>
                        {primaryLeft !== null && primaryPrefix ? `${primaryPrefix} ${primaryLeft}%` : t('accountPool.unchecked')}
                        {resetShort ? ` · ${resetShort}` : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {usage && visibleBars.length > 0 ? (
          <div className="mt-3 space-y-2">
            {visibleBars.map((row) => {
              const { left } = leftOf(row.window, now);
              const tone = toneFor(left);
              return (
                <div key={row.key}>
                  <div className="flex items-baseline justify-between gap-2 text-[11px]">
                    <span className="truncate text-muted-foreground">{row.short}</span>
                    <span className={cn('font-semibold tabular-nums', tone.text)}>
                      {t('planUsage.left', { pct: left })}
                    </span>
                  </div>
                  <div
                    className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted"
                    role="progressbar"
                    aria-label={`${item.displayName} ${row.label}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={left}
                  >
                    <div
                      className={cn('h-full rounded-full transition-[width] duration-500', tone.bar)}
                      style={{ width: `${left}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="mt-3 text-xs text-muted-foreground">
            {isRefreshing
              ? t('planUsage.refreshing', { defaultValue: 'Refreshing…' })
              : t('planUsage.notLoadedYet', { defaultValue: 'Not checked yet' })}
          </p>
        )}

        {extraModelRows.length > 0 && (
          <div className="mt-2.5 border-t border-border/50 pt-2">
            <button
              type="button"
              onClick={() => setModelsExpanded((prev) => !prev)}
              aria-expanded={modelsExpanded}
              className="flex w-full items-center justify-between text-[11px] text-muted-foreground transition-colors hover:text-foreground"
            >
              <span>
                {t('planUsage.modelBuckets', {
                  count: extraModelRows.length,
                  defaultValue: '{{count}} model limits',
                })}
              </span>
              <ChevronDown
                className={cn('h-3.5 w-3.5 transition-transform duration-200', modelsExpanded && 'rotate-180')}
                aria-hidden
              />
            </button>
            {modelsExpanded && (
              <div className="mt-2 space-y-1.5">
                {extraModelRows.map((row) => {
                  const { left } = leftOf(row.window, now);
                  const tone = toneFor(left);
                  return (
                    <div key={row.key} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate text-muted-foreground">{row.short}</span>
                      <span className={cn('shrink-0 font-medium tabular-nums', tone.text)}>
                        {left}%
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-2 pt-0.5 text-[11px] text-muted-foreground">
        <span className="truncate">{resetLine || '\u00A0'}</span>
        {onSelect && (
          isSelected ? (
            <span className="inline-flex shrink-0 items-center gap-1 font-medium text-primary">
              <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden />
              {t('planUsage.selected', { defaultValue: 'Selected' })}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => onSelect(item.provider)}
              className="shrink-0 text-muted-foreground/75 transition-colors hover:text-foreground group-hover:text-foreground"
            >
              {t('planUsage.clickToSwitch', { defaultValue: 'Click to switch' })}
            </button>
          )
        )}
      </div>
    </div>
  );
}

/**
 * naru: rendered below the composer on the new-session screen ("이 물길에 무엇을 띄울까요")
 * so all connected paid AIs and their remaining quotas are visible at a glance.
 */
function PlanUsageOverviewStrip({
  providers,
  activeProvider,
  fetchedAt = null,
  refreshingProvider = null,
  onRefresh,
  onSelectProvider,
  onSelectAccount,
}: PlanUsageOverviewStripProps) {
  const { t, i18n } = useTranslation('chat');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const paidProviders = useMemo(
    () => providers.filter((item) => item.activePaid),
    [providers],
  );

  const latestFetchedAt = useMemo(() => {
    const timestamps = paidProviders
      .map((item) => item.usage?.fetchedAt)
      .filter((value): value is string => Boolean(value));
    if (timestamps.length === 0) return fetchedAt;
    return timestamps.reduce((latest, current) =>
      (Date.parse(current) > Date.parse(latest) ? current : latest),
    timestamps[0]);
  }, [paidProviders, fetchedAt]);

  if (paidProviders.length === 0) {
    return null;
  }

  const locale = i18n.resolvedLanguage || undefined;

  const updatedText = latestFetchedAt
    ? t('planUsage.updated', { ago: formatUpdatedAgo(latestFetchedAt, now, t) })
    : '';

  const isRefreshingAll = refreshingProvider === 'all';
  const gridColsClass = paidProviders.length === 1
    ? 'grid-cols-1 sm:max-w-sm'
    : paidProviders.length === 2
      ? 'grid-cols-1 sm:grid-cols-2'
      : 'grid-cols-1 sm:grid-cols-3';

  return (
    <section
      aria-label={t('planUsage.overviewTitle', { defaultValue: 'Connected AI usage' })}
      data-naru="plan-usage-overview"
      className="mx-auto -mt-1 w-full max-w-[var(--naru-chat-width)] px-2 pb-4 sm:px-4 md:px-4"
    >
      <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-medium tracking-tight text-muted-foreground">
            {t('planUsage.overviewTitle', { defaultValue: 'Connected AI usage' })}
          </h3>
          <span className="rounded-full bg-muted/70 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
            {t('planUsage.activeCount', {
              count: paidProviders.length,
              defaultValue: '{{count}} active',
            })}
          </span>
        </div>

        <div className="flex items-center gap-2 text-[11px] text-muted-foreground/80">
          {updatedText && <span className="hidden sm:inline">{updatedText}</span>}
          {onRefresh && (
            <button
              type="button"
              onClick={() => onRefresh()}
              disabled={refreshingProvider !== null}
              aria-label={t('planUsage.refresh', { defaultValue: 'Refresh' })}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw
                className={cn('h-3 w-3', (isRefreshingAll || refreshingProvider !== null) && 'animate-spin')}
                aria-hidden
              />
              <span>{t('planUsage.refresh', { defaultValue: 'Refresh' })}</span>
            </button>
          )}
        </div>
      </div>

      <div className={cn('grid gap-2.5', gridColsClass)}>
        {paidProviders.map((item) => (
          <ProviderQuotaCard
            key={item.provider}
            item={item}
            isSelected={activeProvider === item.provider}
            isRefreshing={refreshingProvider === 'all' || refreshingProvider === item.provider}
            now={now}
            locale={locale}
            onRefresh={onRefresh}
            onSelect={onSelectProvider}
            onSelectAccount={onSelectAccount}
          />
        ))}
      </div>
    </section>
  );
}

export default memo(PlanUsageOverviewStrip);
