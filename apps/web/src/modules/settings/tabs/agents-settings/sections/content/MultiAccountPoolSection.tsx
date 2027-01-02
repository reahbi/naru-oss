import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Pencil, Plus, RefreshCw, Save, ShieldCheck, Trash2, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import { buildUsageRows, formatResetText, formatUpdatedAgo, leftOf, toneFor } from '@/modules/chat/composer/planUsageFormat';
import { LOGIN_STATUS_POLL_MS, ProviderLoginModal } from '@/modules/provider-auth';
import {
  useProviderAccountPool,
  type ManagedAccountSummary,
  type ManagedProviderId,
  type MultiSessionRotationMode,
  type RotationPriorityMode,
  type RotationStrategy,
} from '@/modules/provider-auth/hooks/useProviderAccounts';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { Badge, Button } from '@/shared/ui';
import { cn } from '@/shared/utils';

type MultiAccountPoolSectionProps = {
  provider: ManagedProviderId;
  authenticated: boolean;
  onLoginAnother: () => void;
};

function AccountUsageBars({ account, now, locale }: { account: ManagedAccountSummary; now: number; locale: string | undefined }) {
  const { t } = useTranslation('chat');
  const { t: ts } = useTranslation('settings');
  const rowsData = useMemo(
    () => (account.usage ? buildUsageRows(account.usage, t) : null),
    [account.usage, t],
  );
  const allRows = useMemo(() => {
    if (!rowsData) return [];
    return [...rowsData.primaryRows, ...rowsData.modelRows.slice(0, 2)];
  }, [rowsData]);

  const resting = !account.active;

  if (allRows.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {ts(resting ? 'multiAccount.noUsageYetResting' : 'multiAccount.noUsageYet')}
      </p>
    );
  }

  const checkedMs = account.usage?.fetchedAt ? Date.parse(account.usage.fetchedAt) : NaN;
  const checkedDays = Number.isFinite(checkedMs) ? Math.floor((now - checkedMs) / 86_400_000) : 0;
  const checkedAgo = checkedDays >= 2
    ? ts('multiAccount.daysAgo', { count: checkedDays })
    : formatUpdatedAgo(account.usage?.fetchedAt, now, t);

  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {allRows.map((row) => {
          const { left } = leftOf(row.window, now);
          const tone = toneFor(left);
          const resetText = formatResetText(row.window, now, t, locale);
          return (
            <div key={row.key} className="rounded-lg border border-border/60 bg-muted/35 p-2.5">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="truncate font-medium text-muted-foreground">{row.short}</span>
                <span className={cn('font-semibold tabular-nums', tone.text)}>{ts('multiAccount.leftPct', { pct: left })}</span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                <div className={cn('h-full rounded-full transition-[width] duration-300', tone.bar)} style={{ width: `${left}%` }} />
              </div>
              <div className="mt-1.5 truncate text-[11px] text-muted-foreground">
                {resetText || ts('multiAccount.plentyLeft')}
              </div>
            </div>
          );
        })}
      </div>
      <p className="text-[11px] text-muted-foreground" data-naru="account-usage-checked">
        {resting
          ? ts('multiAccount.restingChecked', { ago: checkedAgo })
          : ts('multiAccount.usageChecked', { ago: checkedAgo })}
      </p>
    </div>
  );
}

/**
 * Integrated inside Settings > Models & Agents (Account category) for Gemini and Claude.
 * Manages saved account credentials, per-account quota/reset-time lookup, and
 * multi-session rotation policies without adding a separate Settings tab.
 */
export default function MultiAccountPoolSection({
  provider,
  authenticated: _authenticated,
  onLoginAnother: _onLoginAnother,
}: MultiAccountPoolSectionProps) {
  const { t, i18n } = useTranslation('settings');
  const locale = i18n.resolvedLanguage || undefined;
  const {
    pool,
    loading,
    busyAction,
    error,
    notice,
    captureCurrent,
    prepareAdd,
    finishAdd,
    switchAccount,
    updateAccount,
    removeAccount,
    updatePolicy,
    refreshAll,
  } = useProviderAccountPool(provider, true);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingAlias, setEditingAlias] = useState('');
  const [addModalState, setAddModalState] = useState<{
    open: boolean;
    backedUpAccountId: string | null;
    backedUpLabel: string | null;
  }>({ open: false, backedUpAccountId: null, backedUpLabel: null });
  const [now, setNow] = useState(() => Date.now());

  const refreshCooldownUntilMs = pool?.refreshCooldownUntil ? Date.parse(pool.refreshCooldownUntil) : NaN;
  const autoSwitchBlockedUntilMs = pool?.autoSwitchBlockedUntil ? Date.parse(pool.autoSwitchBlockedUntil) : NaN;
  const hasActiveGuardTimer =
    (Number.isFinite(refreshCooldownUntilMs) && refreshCooldownUntilMs > now) ||
    (Number.isFinite(autoSwitchBlockedUntilMs) && autoSwitchBlockedUntilMs > now);

  useEffect(() => {
    setNow(Date.now());
  }, [pool?.refreshCooldownUntil, pool?.autoSwitchBlockedUntil]);

  useEffect(() => {
    if (!hasActiveGuardTimer) return undefined;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasActiveGuardTimer]);

  const refreshCooldownSec = Number.isFinite(refreshCooldownUntilMs) && refreshCooldownUntilMs > now
    ? Math.max(1, Math.ceil((refreshCooldownUntilMs - now) / 1000))
    : 0;
  const autoSwitchGuardUntilLabel = Number.isFinite(autoSwitchBlockedUntilMs) && autoSwitchBlockedUntilMs > now
    ? new Date(autoSwitchBlockedUntilMs).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
    : null;

  const finishingAddRef = useRef(false);

  const handleStartAddAnother = async () => {
    const prepared = await prepareAdd();
    if (!prepared) return;
    finishingAddRef.current = false;
    setAddModalState({
      open: true,
      backedUpAccountId: prepared.backedUpAccountId,
      backedUpLabel: prepared.backedUpEmail || prepared.backedUpAlias,
    });
  };

  const handleFinishAddAnother = useCallback(async () => {
    if (finishingAddRef.current) return;
    finishingAddRef.current = true;
    const previousId = addModalState.backedUpAccountId;
    try {
      await finishAdd(previousId);
      setAddModalState({ open: false, backedUpAccountId: null, backedUpLabel: null });
    } finally {
      finishingAddRef.current = false;
    }
  }, [addModalState.backedUpAccountId, finishAdd]);

  const checkAddModalLoginSucceeded = useCallback(async () => {
    if (finishingAddRef.current) return;
    try {
      const response = await api.providers.authStatus(provider);
      if (!response.ok) return;
      const payload = (await response.json()) as { data?: { authenticated?: boolean } };
      if (payload.data?.authenticated) {
        await handleFinishAddAnother();
      }
    } catch {
      // Ignore transient polling failures; user can still click Confirm.
    }
  }, [handleFinishAddAnother, provider]);

  useEffect(() => {
    if (!addModalState.open) return undefined;
    const timer = window.setInterval(() => {
      void checkAddModalLoginSucceeded();
    }, LOGIN_STATUS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [addModalState.open, checkAddModalLoginSucceeded]);

  const accounts = pool?.accounts ?? [];
  const policy = pool?.policy;
  const providerName = provider === 'gemini' ? 'Gemini (Google)' : 'Claude';

  const startEditAlias = (acc: ManagedAccountSummary) => {
    setEditingId(acc.id);
    setEditingAlias(acc.alias);
  };

  const commitAlias = async (accId: string) => {
    const trimmed = editingAlias.trim();
    setEditingId(null);
    if (!trimmed) return;
    await updateAccount(accId, { alias: trimmed });
  };

  return (
    <div className="space-y-6" data-naru="multi-account-pool-section" data-provider={provider}>
      <SettingsSection
        title={t('multiAccount.sectionTitle', { provider: providerName })}
        description={t('multiAccount.sectionDescription')}
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5" />
              <span>{t('multiAccount.registeredCount', { count: accounts.length })}</span>
            </span>
            {autoSwitchGuardUntilLabel && (
              <Badge
                variant="secondary"
                className="inline-flex items-center gap-1 bg-emerald-100/70 text-[11px] text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300"
                data-naru="multi-account-switch-guard-badge"
              >
                <ShieldCheck className="h-3 w-3" />
                {t('multiAccount.switchGuardBadge', { time: autoSwitchGuardUntilLabel })}
              </Badge>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {accounts.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busyAction !== null || refreshCooldownSec > 0}
                onClick={() => void refreshAll()}
                data-naru="multi-account-refresh"
              >
                <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', busyAction === 'refresh' && 'animate-spin')} />
                {refreshCooldownSec > 0
                  ? t('multiAccount.refreshAllCooldown', { seconds: refreshCooldownSec })
                  : t('multiAccount.refreshAll')}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => void captureCurrent()}
              data-naru="multi-account-capture"
            >
              {busyAction === 'capture'
                ? <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                : <Save className="mr-1.5 h-3.5 w-3.5" />}
              {busyAction === 'capture' ? t('multiAccount.saving') : t('multiAccount.captureCurrent')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => void handleStartAddAnother()}
              data-naru="multi-account-login-another"
            >
              {busyAction === 'prepare-add'
                ? <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                : <Plus className="mr-1.5 h-3.5 w-3.5" />}
              {busyAction === 'prepare-add' ? t('multiAccount.preparingLogin') : t('multiAccount.addAnother')}
            </Button>
          </div>
        </div>

        {notice && (
          <div className="mb-3 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs text-foreground">
            {notice}
          </div>
        )}
        {error && (
          <div className="mb-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </div>
        )}

        {loading && accounts.length === 0 ? (
          <SettingsCard>
            <p className="p-4 text-sm text-muted-foreground">{t('multiAccount.loading')}</p>
          </SettingsCard>
        ) : accounts.length === 0 ? (
          <SettingsCard>
            <div className="space-y-2 p-4 text-sm text-muted-foreground">
              <p className="font-medium text-foreground">{t('multiAccount.emptyTitle')}</p>
              <p className="text-xs leading-relaxed">
                {t('multiAccount.emptyBodyPrefix')} <strong>[{t('multiAccount.captureCurrent')}]</strong>{' '}
                {t('multiAccount.emptyBodyMiddle')} <strong>[{t('multiAccount.addAnother')}]</strong>{' '}
                {t('multiAccount.emptyBodySuffix')}
              </p>
            </div>
          </SettingsCard>
        ) : (
          <div className="space-y-3">
            {accounts.map((account) => {
              const isSwitching = busyAction === `switch:${account.id}`;
              const cooldownUntil = account.soonestResetAt
                ? (() => {
                    const dt = new Date(account.soonestResetAt);
                    const nowDt = new Date(now);
                    const sameDay = dt.getFullYear() === nowDt.getFullYear()
                      && dt.getMonth() === nowDt.getMonth()
                      && dt.getDate() === nowDt.getDate();
                    return sameDay
                      ? dt.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
                      : dt.toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
                  })()
                : null;
              return (
                <div
                  key={account.id}
                  data-naru="multi-account-card"
                  data-active={account.active ? 'true' : 'false'}
                  className={cn(
                    'rounded-xl border p-4 transition-colors',
                    account.active
                      ? 'border-primary/50 bg-card ring-1 ring-primary/15'
                      : account.status === 'cooldown'
                        ? 'border-dashed border-border bg-muted/20'
                        : 'border-border bg-card',
                    !account.enabled && 'opacity-65',
                  )}
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      {editingId === account.id ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={editingAlias}
                            onChange={(e) => setEditingAlias(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void commitAlias(account.id);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            aria-label={t('multiAccount.aliasAria')}
                            className="h-7 w-32 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                            autoFocus
                          />
                          <Button type="button" size="sm" variant="outline" className="h-7 px-2" onClick={() => void commitAlias(account.id)}>
                            <Check className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ) : (
                        <span className="text-sm font-semibold text-foreground">{account.alias}</span>
                      )}

                      {account.email && (
                        <span className="truncate text-xs text-muted-foreground">{account.email}</span>
                      )}
                      {account.planLabel && (
                        <Badge
                          variant="secondary"
                          className={cn(
                            'text-[11px] font-medium',
                            /ultra|max\s*20x/i.test(account.planLabel)
                              ? 'bg-violet-100 text-violet-800 dark:bg-violet-900/35 dark:text-violet-300'
                              : /pro|max|plus|team|enterprise|workspace/i.test(account.planLabel)
                                ? 'bg-sky-100 text-sky-800 dark:bg-sky-900/35 dark:text-sky-300'
                                : 'bg-muted text-muted-foreground',
                          )}
                          data-naru="multi-account-plan-badge"
                        >
                          {account.planLabel}
                        </Badge>
                      )}
                      {account.active && (
                        <Badge className="bg-primary/15 text-primary hover:bg-primary/15 text-[11px]">
                          {t('multiAccount.activeBadge')}
                        </Badge>
                      )}
                      {account.pendingSwitch && (
                        <Badge variant="secondary" className="bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300 text-[11px]">
                          {t('multiAccount.pendingSwitchBadge')}
                        </Badge>
                      )}
                      {account.status === 'cooldown' && (
                        <Badge variant="secondary" className="bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300 text-[11px]">
                          {cooldownUntil
                            ? t('multiAccount.cooldownUntilBadge', { time: cooldownUntil })
                            : t('multiAccount.cooldownBadge')}
                        </Badge>
                      )}
                      {account.status === 'auth_expired' && (
                        <Badge variant="secondary" className="bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300 text-[11px]">
                          {t('multiAccount.authExpiredBadge')}
                        </Badge>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {!account.active && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busyAction !== null || account.status === 'auth_expired'}
                          onClick={() => void switchAccount(account.id)}
                          data-naru="multi-account-switch"
                        >
                          {isSwitching ? t('multiAccount.switching') : t('multiAccount.switchTo')}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-8 w-8 p-0 text-muted-foreground"
                        title={t('multiAccount.editAlias')}
                        aria-label={t('multiAccount.editAlias')}
                        onClick={() => startEditAlias(account)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
                        title={t('multiAccount.removeAccount')}
                        aria-label={t('multiAccount.removeAccount')}
                        disabled={busyAction !== null}
                        onClick={() => void removeAccount(account.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  <AccountUsageBars account={account} now={now} locale={locale} />

                  <div className="mt-3 flex items-center justify-between border-t border-border/50 pt-2.5 text-xs text-muted-foreground">
                    <span>{t('multiAccount.includeInRotation')}</span>
                    <SettingsToggle
                      checked={account.enabled}
                      onChange={(enabled) => void updateAccount(account.id, { enabled })}
                      ariaLabel={t('multiAccount.includeInRotationAria', { alias: account.alias })}
                      disabled={busyAction !== null}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </SettingsSection>

      {policy && (
        <SettingsSection
          title={t('multiAccount.policyTitle')}
          description={t('multiAccount.policyDescription')}
        >
          <SettingsCard divided>
            <SettingsRow
              label={t('multiAccount.autoRotateLabel')}
              description={t('multiAccount.autoRotateDesc')}
              className="py-3"
            >
              <SettingsToggle
                checked={policy.autoRotate}
                onChange={(autoRotate) => void updatePolicy({ autoRotate })}
                ariaLabel={t('multiAccount.autoRotateLabel')}
                disabled={busyAction !== null}
              />
            </SettingsRow>

            <SettingsRow
              label={t('multiAccount.multiSessionLabel')}
              description={t('multiAccount.multiSessionDesc')}
              className="py-3"
            >
              <select
                value={policy.multiSessionMode}
                onChange={(e) => void updatePolicy({ multiSessionMode: e.target.value as MultiSessionRotationMode })}
                aria-label={t('multiAccount.multiSessionLabel')}
                disabled={busyAction !== null}
                className="w-52 touch-manipulation rounded-lg border border-input bg-card p-2 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-60"
              >
                <option value="shared_active">{t('multiAccount.multiSessionShared')}</option>
                <option value="per_new_session_rotate">{t('multiAccount.multiSessionRotate')}</option>
              </select>
            </SettingsRow>

            <SettingsRow
              label={t('multiAccount.strategyLabel')}
              description={t('multiAccount.strategyDesc')}
              className="py-3"
            >
              <select
                value={policy.strategy}
                onChange={(e) => void updatePolicy({ strategy: e.target.value as RotationStrategy })}
                aria-label={t('multiAccount.strategyLabel')}
                disabled={busyAction !== null}
                className="w-52 touch-manipulation rounded-lg border border-input bg-card p-2 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-60"
              >
                <option value="sticky">{t('multiAccount.strategySticky')}</option>
                <option value="round_robin">{t('multiAccount.strategyRoundRobin')}</option>
              </select>
            </SettingsRow>

            <SettingsRow
              label={t('multiAccount.priorityLabel')}
              description={t('multiAccount.priorityDesc')}
              className="py-3"
            >
              <select
                value={policy.priorityMode}
                onChange={(e) => void updatePolicy({ priorityMode: e.target.value as RotationPriorityMode })}
                aria-label={t('multiAccount.priorityLabel')}
                disabled={busyAction !== null}
                className="w-52 touch-manipulation rounded-lg border border-input bg-card p-2 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-60"
              >
                <option value="most_remaining">{t('multiAccount.priorityMostRemaining')}</option>
                <option value="order">{t('multiAccount.priorityOrder')}</option>
                <option value="soonest_reset">{t('multiAccount.prioritySoonestReset')}</option>
              </select>
            </SettingsRow>

            <SettingsRow
              label={t('multiAccount.thresholdLabel')}
              description={t('multiAccount.thresholdDesc')}
              className="py-3"
            >
              <select
                value={String(policy.thresholdPct)}
                onChange={(e) => void updatePolicy({ thresholdPct: Number(e.target.value) })}
                aria-label={t('multiAccount.thresholdLabel')}
                disabled={busyAction !== null}
                className="w-52 touch-manipulation rounded-lg border border-input bg-card p-2 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-60"
              >
                <option value="0">{t('multiAccount.threshold0')}</option>
                <option value="5">{t('multiAccount.threshold5')}</option>
                <option value="10">{t('multiAccount.threshold10')}</option>
              </select>
            </SettingsRow>

            <SettingsRow
              label={t('multiAccount.resumeShortestLabel')}
              description={t('multiAccount.resumeShortestDesc')}
              className="py-3"
            >
              <SettingsToggle
                checked={policy.resumeShortestReset}
                onChange={(resumeShortestReset) => void updatePolicy({ resumeShortestReset })}
                ariaLabel={t('multiAccount.resumeShortestLabel')}
                disabled={busyAction !== null}
              />
            </SettingsRow>

            <SettingsRow
              label={t('multiAccount.minIntervalLabel')}
              description={t('multiAccount.minIntervalDesc')}
              className="py-3"
            >
              <select
                value={String(policy.minAutoSwitchIntervalMinutes ?? 10)}
                onChange={(e) => void updatePolicy({ minAutoSwitchIntervalMinutes: Number(e.target.value) })}
                aria-label={t('multiAccount.minIntervalLabel')}
                disabled={busyAction !== null}
                data-naru="multi-account-min-switch-interval"
                className="w-52 touch-manipulation rounded-lg border border-input bg-card p-2 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-60"
              >
                <option value="0">{t('multiAccount.offUnlimited')}</option>
                <option value="5">{t('multiAccount.minutesCount', { count: 5 })}</option>
                <option value="10">{t('multiAccount.minutesRecommended', { count: 10 })}</option>
                <option value="15">{t('multiAccount.minutesCount', { count: 15 })}</option>
                <option value="30">{t('multiAccount.minutesCount', { count: 30 })}</option>
              </select>
            </SettingsRow>

            <SettingsRow
              label={t('multiAccount.refreshCooldownLabel')}
              description={t('multiAccount.refreshCooldownDesc')}
              className="py-3"
            >
              <select
                value={String(policy.refreshCooldownSeconds ?? 60)}
                onChange={(e) => void updatePolicy({ refreshCooldownSeconds: Number(e.target.value) })}
                aria-label={t('multiAccount.refreshCooldownLabel')}
                disabled={busyAction !== null}
                data-naru="multi-account-refresh-cooldown"
                className="w-52 touch-manipulation rounded-lg border border-input bg-card p-2 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-60"
              >
                <option value="0">{t('multiAccount.offUnlimited')}</option>
                <option value="30">{t('multiAccount.secondsCount', { count: 30 })}</option>
                <option value="60">{t('multiAccount.minutesRecommended', { count: 1 })}</option>
                <option value="180">{t('multiAccount.minutesCount', { count: 3 })}</option>
                <option value="300">{t('multiAccount.minutesCount', { count: 5 })}</option>
              </select>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      )}

      <ProviderLoginModal
        key={`add-account-${provider}-${addModalState.open ? 'open' : 'closed'}`}
        isOpen={addModalState.open}
        onClose={() => void handleFinishAddAnother()}
        onComplete={(exitCode) => {
          if (exitCode === 0) {
            void checkAddModalLoginSucceeded();
          }
        }}
        provider={provider}
        isAuthenticated={false}
        titleOverride={t('multiAccount.addModalTitle', { provider: providerName })}
        confirmLabel={busyAction === 'finish-add' ? t('multiAccount.saving') : t('multiAccount.addModalConfirm')}
        confirmBusy={busyAction === 'finish-add'}
        onConfirm={() => void handleFinishAddAnother()}
        banner={
          <span>
            {addModalState.backedUpLabel ? (
              <>
                {t('multiAccount.addModalBackedUpPrefix')}
                <strong>{addModalState.backedUpLabel}</strong>
                {t('multiAccount.addModalBackedUpSuffix')}
              </>
            ) : null}
            {t('multiAccount.addModalGuidePrefix')} <strong>[{t('multiAccount.addModalConfirm')}]</strong>{' '}
            {t('multiAccount.addModalGuideSuffix')}
          </span>
        }
      />
    </div>
  );
}
