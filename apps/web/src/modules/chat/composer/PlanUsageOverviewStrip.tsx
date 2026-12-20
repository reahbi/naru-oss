import { memo, useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, ChevronDown, Clock, Ghost, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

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
} from '@/modules/chat/composer/planUsageFormat';
import type {
  GatewayPlanUsage,
  OverviewProviderId,
  OverviewRefreshTarget,
  ProviderPlanOverviewItem,
} from '@/modules/chat/hooks/usePlanUsage';
import { formatTokenCount } from '@/modules/chat/composer/TokenUsageSummary';
import { useGlobalTokenMeter, type ProviderTokenMeter } from '@/shared/hooks/useGlobalTokenMeter';
import type { LLMProvider } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';
import { cn } from '@/shared/utils';

export type AccountSwitchFeedback = {
  provider: OverviewProviderId;
  tone: 'success' | 'info' | 'error';
  message: string;
};

type PlanUsageOverviewStripProps = {
  providers: ProviderPlanOverviewItem[];
  gatewayUsage?: GatewayPlanUsage | null;
  activeProvider: LLMProvider;
  activeModel?: string | null;
  fetchedAt?: string | null;
  refreshingProvider?: 'all' | OverviewRefreshTarget | null;
  switchingProvider?: OverviewProviderId | null;
  accountFeedback?: AccountSwitchFeedback | null;
  onRefresh?: (provider?: OverviewRefreshTarget) => void;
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
  tokenStats,
  isSelected,
  isRefreshing,
  isSwitching,
  feedback,
  now,
  locale,
  onRefresh,
  onSelectAccount,
}: {
  item: ProviderPlanOverviewItem;
  tokenStats?: ProviderTokenMeter;
  isSelected: boolean;
  isRefreshing: boolean;
  isSwitching: boolean;
  feedback: AccountSwitchFeedback | null;
  now: number;
  locale: string | undefined;
  onRefresh?: (provider: OverviewProviderId) => void;
  onSelectAccount?: (provider: OverviewProviderId, accountId: string) => void;
}) {
  const { t } = useTranslation('chat');
  const [modelsExpanded, setModelsExpanded] = useState(false);
  const [accountsExpanded, setAccountsExpanded] = useState(false);
  const accounts = item.accountPool?.accounts ?? [];
  const activeAccount = accounts.find((acc) => acc.active) ?? accounts[0] ?? null;
  const activeAccountIdx = activeAccount ? accounts.findIndex((acc) => acc.id === activeAccount.id) + 1 : 0;
  const pendingAccount = accounts.find((acc) => acc.pendingSwitch && acc.id !== activeAccount?.id) ?? null;

  const nextSwitchTarget = useMemo(() => {
    if (!activeAccount || accounts.length < 2) return null;
    const startIdx = accounts.findIndex((acc) => acc.id === activeAccount.id);
    const ordered = startIdx >= 0
      ? [...accounts.slice(startIdx + 1), ...accounts.slice(0, startIdx)]
      : accounts.filter((acc) => acc.id !== activeAccount.id);
    return (
      ordered.find((acc) => acc.enabled && acc.status !== 'auth_expired')
      ?? ordered.find((acc) => acc.status !== 'auth_expired')
      ?? null
    );
  }, [accounts, activeAccount]);

  const usage = hasPlanUsageRows(item.usage) ? item.usage : null;
  const rowsData = useMemo(() => (usage ? buildUsageRows(usage, t) : null), [usage, t]);

  const primaryRows = rowsData?.primaryRows ?? [];
  const modelRows = rowsData?.modelRows ?? [];
  const visibleBars = primaryRows.length > 0 ? primaryRows : modelRows.slice(0, 2);
  const extraModelRows = primaryRows.length > 0 ? modelRows : modelRows.slice(2);

  const lefts = (rowsData?.chipRows ?? []).map((row) => leftOf(row.window, now).left);
  const lowest = lefts.length > 0 ? Math.min(...lefts) : null;
  const isExhausted = lowest !== null && lowest <= 10;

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
          <div className="flex min-w-0 flex-1 items-center gap-2 text-left">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background/80">
              <LLMProviderLogo provider={item.provider} className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-[13px] font-semibold tracking-tight text-foreground">
                  {item.displayName}
                </span>
                {item.planLabel && (
                  <span className="shrink-0 rounded-full border border-border/60 bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground">
                    {item.planLabel}
                  </span>
                )}
                {isSelected && (
                  <span
                    data-naru="usage-overview-current-ai"
                    className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-primary"
                  >
                    {t('planUsage.currentAi', { defaultValue: 'Current AI' })}
                  </span>
                )}
              </span>
            </span>
          </div>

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
          <div className="mt-2 space-y-1.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setAccountsExpanded((prev) => !prev)}
                aria-expanded={accountsExpanded}
                data-naru="usage-overview-account-chip"
                className="flex min-w-0 flex-1 items-center justify-between rounded-lg border border-border/60 bg-muted/40 px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-primary/35"
              >
                <span className="truncate">
                  {activeAccount.alias} ({activeAccountIdx}/{accounts.length})
                </span>
                <ChevronDown
                  className={cn('h-3 w-3 shrink-0 text-muted-foreground transition-transform', accountsExpanded && 'rotate-180')}
                  aria-hidden
                />
              </button>
              {onSelectAccount && nextSwitchTarget && (
                <button
                  type="button"
                  disabled={isSwitching}
                  data-naru="usage-overview-account-switch"
                  title={t('accountPool.switchAria', {
                    alias: nextSwitchTarget.alias,
                    defaultValue: 'Switch to {{alias}}',
                  })}
                  aria-label={t('accountPool.switchAria', {
                    alias: nextSwitchTarget.alias,
                    defaultValue: 'Switch to {{alias}}',
                  })}
                  onClick={() => {
                    onSelectAccount(item.provider, nextSwitchTarget.id);
                    setAccountsExpanded(false);
                  }}
                  className="inline-flex h-[26px] shrink-0 items-center gap-1 rounded-lg border border-primary/35 bg-primary/10 px-2 text-[11px] font-semibold text-primary transition-colors hover:bg-primary hover:text-primary-foreground disabled:cursor-wait disabled:opacity-60"
                >
                  {isSwitching ? (
                    <RefreshCw className="h-3 w-3 animate-spin" aria-hidden />
                  ) : (
                    <ArrowLeftRight className="h-3 w-3" aria-hidden />
                  )}
                  <span>
                    {isSwitching
                      ? t('accountPool.switching', { defaultValue: 'Switching…' })
                      : t('accountPool.switch', { defaultValue: 'Switch' })}
                  </span>
                </button>
              )}
            </div>

            {pendingAccount && (
              <div
                data-naru="usage-overview-account-pending"
                className="flex items-center justify-between gap-2 rounded-md bg-blue-500/10 px-2 py-1 text-[10.5px] font-medium text-blue-700 dark:text-blue-300"
              >
                <span className="flex min-w-0 items-center gap-1 truncate">
                  <Clock className="h-3 w-3 shrink-0" aria-hidden />
                  <span className="truncate">
                    {t('accountPool.pendingSwitchBanner', {
                      alias: pendingAccount.alias,
                      defaultValue: "Switching to '{{alias}}' after turn",
                    })}
                  </span>
                </span>
                {onSelectAccount && (
                  <button
                    type="button"
                    disabled={isSwitching}
                    onClick={() => onSelectAccount(item.provider, activeAccount.id)}
                    className="shrink-0 underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
                  >
                    {t('accountPool.cancelPending', { defaultValue: 'Cancel' })}
                  </button>
                )}
              </div>
            )}

            {feedback && !(pendingAccount && feedback.tone === 'info') && (
              <p
                data-naru="usage-overview-account-feedback"
                role={feedback.tone === 'error' ? 'alert' : 'status'}
                className={cn(
                  'rounded-md px-2 py-1 text-[10.5px] font-medium leading-snug',
                  feedback.tone === 'error'
                    ? 'bg-destructive/10 text-destructive'
                    : feedback.tone === 'info'
                      ? 'bg-blue-500/10 text-blue-700 dark:text-blue-300'
                      : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
                )}
              >
                {feedback.message}
              </p>
            )}

            {accountsExpanded && (
              <div className="space-y-1 border-t border-dashed border-border/60 pt-1.5">
                {accounts.map((acc) => {
                  const summaries = buildAccountWindowSummaries(acc.usage, now, t, locale);
                  const resetSummaries = summaries.filter((entry) => Boolean(entry.resetText));
                  const canSwitchRow = !acc.active && !acc.pendingSwitch && Boolean(onSelectAccount) && acc.status !== 'auth_expired';
                  const rowContent = (
                    <>
                      <span className="flex w-full items-center justify-between gap-2">
                        <span className={cn('min-w-0 truncate', acc.active && 'font-semibold')}>
                          {acc.active ? '● ' : '○ '}
                          {acc.alias}
                          {acc.planLabel && (
                            <span className="ml-1 text-[10px] font-normal text-muted-foreground">({acc.planLabel})</span>
                          )}
                        </span>
                        {acc.active ? (
                          <span className="shrink-0 text-[10px] font-semibold text-primary">
                            {t('accountPool.inUse', { defaultValue: 'In use' })}
                          </span>
                        ) : acc.pendingSwitch ? (
                          <span className="shrink-0 text-[10px] font-semibold text-blue-600 dark:text-blue-400">
                            {t('accountPool.pendingSwitchShort', { defaultValue: 'after turn' })}
                          </span>
                        ) : (
                          <span
                            data-naru="usage-overview-account-option-switch"
                            className="shrink-0 rounded border border-primary/35 bg-background px-1.5 py-0.5 text-[10px] font-semibold text-primary transition-colors group-hover/acc:bg-primary group-hover/acc:text-primary-foreground"
                          >
                            {t('accountPool.switch', { defaultValue: 'Switch' })}
                          </span>
                        )}
                      </span>
                      <span data-naru="usage-overview-account-windows" className="flex items-center gap-1.5 text-[10px] font-medium tabular-nums">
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
                      {resetSummaries.length > 0 && (
                        <span className="block space-y-0.5 text-[10px] font-normal leading-tight text-muted-foreground">
                          {resetSummaries.map((entry) => (
                            <span key={entry.key} className="block">
                              {entry.short} · {entry.resetText}
                            </span>
                          ))}
                        </span>
                      )}
                    </>
                  );

                  if (canSwitchRow) {
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        disabled={isSwitching}
                        aria-label={t('accountPool.switchAria', {
                          alias: acc.alias,
                          defaultValue: 'Switch to {{alias}}',
                        })}
                        onClick={() => {
                          onSelectAccount?.(item.provider, acc.id);
                          setAccountsExpanded(false);
                        }}
                        className="group/acc flex w-full flex-col gap-0.5 rounded-md border border-transparent bg-muted/35 px-2 py-1.5 text-left text-[11px] text-muted-foreground transition-colors hover:border-primary/30 hover:text-foreground disabled:cursor-wait disabled:opacity-50"
                      >
                        {rowContent}
                      </button>
                    );
                  }

                  return (
                    <div
                      key={acc.id}
                      className={cn(
                        'flex flex-col gap-0.5 rounded-md border px-2 py-1.5 text-left text-[11px]',
                        acc.active
                          ? 'border-primary/35 bg-primary/10 text-foreground'
                          : 'border-transparent bg-muted/35 text-muted-foreground opacity-75',
                      )}
                    >
                      {rowContent}
                    </div>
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
              const resetText = formatResetText(row.window, now, t, locale);
              return (
                <div key={row.key} data-naru="usage-overview-bar" data-window={row.key}>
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
                  {resetText && (
                    <p
                      data-naru="usage-overview-reset"
                      className="mt-1 text-[10.5px] leading-snug text-muted-foreground"
                    >
                      {resetText}
                    </p>
                  )}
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
                  const resetText = formatResetText(row.window, now, t, locale);
                  return (
                    <div key={row.key} className="space-y-0.5 text-[11px]" data-naru="usage-overview-model-row">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-muted-foreground">{row.short}</span>
                        <span className={cn('shrink-0 font-medium tabular-nums', tone.text)}>
                          {left}%
                        </span>
                      </div>
                      {resetText && (
                        <p
                          data-naru="usage-overview-model-reset"
                          className="text-[10.5px] leading-snug text-muted-foreground"
                        >
                          {resetText}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      <div
        data-naru="usage-overview-provider-tokens"
        data-provider={item.provider}
        className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/45 pt-2 text-[11px] tabular-nums"
      >
        <span className="text-muted-foreground">
          {t('planUsage.todayTokensLabel', { defaultValue: 'Today tokens' })}
        </span>
        <span className="inline-flex items-center gap-1.5 font-semibold text-foreground/90">
          <span>{formatTokenCount(tokenStats?.todayTokens ?? 0)}</span>
          {(tokenStats?.tokensPerSec ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" aria-hidden />
              {tokenStats!.tokensPerSec} tok/s
            </span>
          )}
        </span>
      </div>
    </div>
  );
}

/**
 * naru: rendered below the composer on the new-session screen ("이 물길에 무엇을 띄울까요")
 * so all connected paid AIs and their remaining quotas are visible at a glance.
 */
function formatCredits(value: number, locale: string | undefined): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: value >= 100 ? 0 : 1 }).format(value);
}

function GatewayQuotaCard({
  gateway,
  isSelected,
  now,
  locale,
}: {
  gateway: GatewayPlanUsage;
  isSelected: boolean;
  now: number;
  locale: string | undefined;
}) {
  const { t } = useTranslation('chat');
  const bounded = gateway.limit !== null && gateway.remaining !== null && gateway.leftPct !== null;
  const tone = bounded ? toneFor(gateway.leftPct as number) : toneFor(100);
  const usedText = formatCredits(gateway.used, locale);
  const remainingText = bounded ? formatCredits(gateway.remaining as number, locale) : '';
  const limitText = bounded ? formatCredits(gateway.limit as number, locale) : '';
  const resetText = formatResetText({ usedPct: bounded ? 100 - (gateway.leftPct as number) : 0, resetsAt: gateway.resetsAt }, now, t, locale);

  return (
    <div
      data-naru="usage-overview-gateway"
      className={cn(
        'flex flex-col rounded-xl border bg-card/85 p-3 shadow-sm transition-colors',
        isSelected ? 'border-primary/45 ring-1 ring-primary/20' : 'border-border/70',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Ghost className="h-4 w-4 shrink-0 text-violet-600 dark:text-violet-400" aria-hidden />
          <span className="truncate text-xs font-semibold text-foreground">{gateway.name}</span>
          {gateway.planLabel && (
            <span className="shrink-0 rounded-full border border-border/60 bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground">
              {gateway.planLabel}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {isSelected && (
            <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
              {t('planUsage.currentAi', { defaultValue: 'Current AI' })}
            </span>
          )}
          {bounded && <MiniRing pct={gateway.leftPct as number} />}
        </div>
      </div>

      <div className="mt-2.5 space-y-2">
        <div>
          {bounded ? (
            <>
              <div className="flex items-baseline justify-between gap-2 text-[11px]">
                <span className="font-medium tabular-nums text-foreground">
                  {t('planUsage.creditsLeft', { remaining: remainingText, limit: limitText, defaultValue: '{{remaining}} / {{limit}} credits left' })}
                </span>
                <span className={cn('font-semibold tabular-nums', tone.text)}>
                  {t('planUsage.left', { pct: gateway.leftPct })}
                </span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                <div className={cn('h-full rounded-full transition-[width] duration-500', tone.bar)} style={{ width: `${gateway.leftPct}%` }} />
              </div>
            </>
          ) : (
            <div className="text-[11px] font-medium tabular-nums text-foreground">
              {t('planUsage.creditsUsedThisMonth', { used: usedText, defaultValue: '{{used}} credits used this month' })}
            </div>
          )}
          {resetText && (
            <p className="mt-1 flex items-center gap-1 text-[10.5px] text-muted-foreground">
              <Clock className="h-3 w-3 shrink-0" aria-hidden />
              <span className="truncate">{resetText}</span>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function PlanUsageOverviewStrip({
  providers,
  gatewayUsage = null,
  activeProvider,
  activeModel = null,
  fetchedAt = null,
  refreshingProvider = null,
  switchingProvider = null,
  accountFeedback = null,
  onRefresh,
  onSelectAccount,
}: PlanUsageOverviewStripProps) {
  const { t, i18n } = useTranslation('chat');
  const [now, setNow] = useState(() => Date.now());
  const tokenMeter = useGlobalTokenMeter();

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const paidProviders = useMemo(
    () => providers.filter((item) => item.activePaid).slice(0, 3),
    [providers],
  );
  const isGatewaySelected = Boolean(
    gatewayUsage
    && activeProvider === 'claude'
    && activeModel
    && activeModel.startsWith(gatewayUsage.modelPrefix),
  );

  const latestFetchedAt = useMemo(() => {
    const timestamps = [
      ...paidProviders.map((item) => item.usage?.fetchedAt),
      gatewayUsage?.fetchedAt,
    ].filter((value): value is string => Boolean(value));
    if (timestamps.length === 0) return fetchedAt;
    return timestamps.reduce((latest, current) =>
      (Date.parse(current) > Date.parse(latest) ? current : latest),
    timestamps[0]);
  }, [paidProviders, gatewayUsage, fetchedAt]);

  const totalCards = paidProviders.length + (gatewayUsage ? 1 : 0);
  if (totalCards === 0) {
    return null;
  }

  const locale = i18n.resolvedLanguage || undefined;

  const updatedText = latestFetchedAt
    ? t('planUsage.updated', { ago: formatUpdatedAgo(latestFetchedAt, now, t) })
    : '';

  const isRefreshingAll = refreshingProvider === 'all';
  const gridColsClass = totalCards === 1
    ? 'grid-cols-1 sm:max-w-sm'
    : totalCards === 2
      ? 'grid-cols-1 sm:grid-cols-2'
      : totalCards === 3
        ? 'grid-cols-1 sm:grid-cols-3'
        : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4';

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
              count: totalCards,
              defaultValue: '{{count}} active',
            })}
          </span>
          <span
            data-naru="usage-overview-total-tokens"
            className={cn(
              'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold tabular-nums',
              tokenMeter.tokensPerSec > 0
                ? 'border-primary/35 bg-primary/10 text-primary'
                : 'border-border/60 bg-muted/50 text-muted-foreground',
            )}
          >
            {tokenMeter.tokensPerSec > 0 && (
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" aria-hidden />
            )}
            <span>
              {t('planUsage.todayTotalTokens', {
                total: formatTokenCount(tokenMeter.todayTotalTokens),
                defaultValue: 'Total {{total}}',
              })}
            </span>
            {tokenMeter.tokensPerSec > 0 && (
              <span className="font-medium opacity-90">· {tokenMeter.tokensPerSec} tok/s</span>
            )}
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
            tokenStats={tokenMeter.byProvider[item.provider]}
            isSelected={activeProvider === item.provider && !isGatewaySelected}
            isRefreshing={refreshingProvider === 'all' || refreshingProvider === item.provider}
            isSwitching={switchingProvider === item.provider}
            feedback={accountFeedback?.provider === item.provider ? accountFeedback : null}
            now={now}
            locale={locale}
            onRefresh={onRefresh}
            onSelectAccount={onSelectAccount}
          />
        ))}
        {gatewayUsage && (
          <GatewayQuotaCard
            gateway={gatewayUsage}
            isSelected={isGatewaySelected}
            now={now}
            locale={locale}
          />
        )}
      </div>
    </section>
  );
}

export default memo(PlanUsageOverviewStrip);
