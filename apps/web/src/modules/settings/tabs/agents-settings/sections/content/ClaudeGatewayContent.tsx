import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ExternalLink, Ghost, LogIn, RefreshCw, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsSection from '@/modules/settings/SettingsSection';
import { authenticatedFetch } from '@/shared/api';
import { PROVIDER_DEFAULT_MODEL_CHANGED_EVENT } from '@/shared/constants';
import { readJson, type GatewayAccount, type GatewayStatus, type LoginFlow, type LoginProfile } from '@/modules/settings/tabs/agents-settings/sections/content/gatewayApi';
import { Badge, Button, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';

/**
 * naru: Settings > Agents, the model gateway's own tab.
 *
 * A gateway runs Claude on another subscription's credits: the chat, tools,
 * MCP and skills are Claude's, only the bill moves. This tab is where its
 * logins live — which accounts are signed in, how many credits are left, and a
 * sign-in that works from any device (approve a code on the sign-in page).
 * The gateway's name comes from the server, so nothing here names one.
 */

const POLL_MS = 3000;
const IDC_URL_STORAGE_KEY = 'naru_gateway_idc_start_url';
const IDC_REGION_STORAGE_KEY = 'naru_gateway_idc_region';
const COMMON_AWS_REGIONS = ['us-east-1', 'us-west-2', 'ap-northeast-2', 'ap-northeast-1', 'eu-central-1', 'eu-west-1', 'ap-southeast-1'];

function readStoredString(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function writeStoredString(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // storage unavailable
  }
}

function UsageBar({ used, limit }: { used: number; limit: number }) {
  const pct = limit > 0 ? Math.min(100, Math.max(0, (used / limit) * 100)) : 0;
  const left = 100 - pct;
  const tone = left < 10 ? 'bg-red-500' : left < 30 ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
      <div className={cn('h-full rounded-full transition-[width] duration-300', tone)} style={{ width: `${left}%` }} />
    </div>
  );
}

/** The gateway tab's body: connection, accounts with credits, sign-in, models. */
export default function ClaudeGatewayContent({
  status,
  onChanged,
}: {
  status: GatewayStatus;
  onChanged: () => Promise<void> | void;
}) {
  const { t, i18n } = useTranslation('settings');
  const name = status.name ?? '';
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [flow, setFlow] = useState<LoginFlow | null>(() => status.activeLogin ?? null);
  const [idcOpen, setIdcOpen] = useState(false);
  const [idcStartUrl, setIdcStartUrl] = useState(() => readStoredString(IDC_URL_STORAGE_KEY, ''));
  const [idcRegion, setIdcRegion] = useState(() => readStoredString(IDC_REGION_STORAGE_KEY, 'us-east-1'));
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollInFlight = useRef(false);
  const dismissedFlowIds = useRef<Set<string>>(new Set());
  const activeFlowIdRef = useRef<string | null>(flow?.flowId ?? null);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  activeFlowIdRef.current = flow?.flowId ?? null;

  // After login, account removal, or refresh, also notify the default-model picker
  // and open chat composer so newly unlocked gateway models appear without a reload.
  const notifyGatewayChanged = useCallback(async () => {
    await onChangedRef.current();
    window.dispatchEvent(new Event(PROVIDER_DEFAULT_MODEL_CHANGED_EVENT));
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollTimer.current = null;
  }, []);
  useEffect(() => stopPolling, [stopPolling]);

  // Restore an in-flight login tracked by the server when reopening Settings or switching tabs.
  useEffect(() => {
    if (!flow && status.activeLogin && !dismissedFlowIds.current.has(status.activeLogin.flowId)) {
      setFlow(status.activeLogin);
    }
  }, [flow, status.activeLogin]);

  const numberFormat = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  const dateFormat = new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' });

  const refresh = async () => {
    setBusy('refresh');
    setError(null);
    try {
      await readJson(await authenticatedFetch('/api/claude-gateway/refresh', { method: 'POST' }));
      await notifyGatewayChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const checkFlowNow = useCallback(async (flowId: string) => {
    if (pollInFlight.current || activeFlowIdRef.current !== flowId) return;
    stopPolling();
    pollInFlight.current = true;
    try {
      const result = await readJson<{ status: string; detail?: string | null; signedOut?: string[]; profiles?: LoginProfile[] }>(
        await authenticatedFetch(`/api/claude-gateway/login/${encodeURIComponent(flowId)}`),
      );
      if (activeFlowIdRef.current !== flowId) return;
      if (result.status === 'registered') {
        dismissedFlowIds.current.add(flowId);
        setFlow(null);
        setNotice(result.signedOut && result.signedOut.length > 0
          ? t('agents.gateway.login.doneSignedOut', { count: result.signedOut.length, name })
          : t('agents.gateway.login.done'));
        await notifyGatewayChanged();
        return;
      }
      if (result.status === 'selecting_profile') {
        setFlow((current) => (current && current.flowId === flowId
          ? { ...current, status: 'selecting_profile', profiles: result.profiles ?? [] }
          : current));
        return;
      }
      if (result.status === 'cancelled') {
        dismissedFlowIds.current.add(flowId);
        setFlow(null);
        return;
      }
      if (result.status === 'failed' || result.status === 'expired') {
        dismissedFlowIds.current.add(flowId);
        setFlow(null);
        setError(result.status === 'expired' ? t('agents.gateway.login.expired') : (result.detail || t('agents.gateway.login.failed')));
        return;
      }
      pollTimer.current = setTimeout(() => {
        void checkFlowNow(flowId);
      }, POLL_MS);
    } catch (e) {
      if (activeFlowIdRef.current !== flowId) return;
      setFlow(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      pollInFlight.current = false;
    }
  }, [name, notifyGatewayChanged, stopPolling, t]);

  useEffect(() => {
    if (!flow || flow.status === 'selecting_profile') {
      stopPolling();
      return undefined;
    }
    const flowId = flow.flowId;
    pollTimer.current = setTimeout(() => {
      void checkFlowNow(flowId);
    }, POLL_MS);
    return stopPolling;
  }, [checkFlowNow, flow, stopPolling]);

  // Returning from the browser after approving the device code checks right away
  // instead of waiting on a throttled background timer.
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return;
      if (activeFlowIdRef.current) {
        void checkFlowNow(activeFlowIdRef.current);
      } else {
        void onChangedRef.current();
      }
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [checkFlowNow]);

  const startLogin = async (method: string, extra?: { startUrl: string; region: string }) => {
    stopPolling();
    setBusy(`login:${method}`);
    setError(null);
    setNotice(null);
    try {
      const started = await readJson<Omit<LoginFlow, 'method'>>(await authenticatedFetch('/api/claude-gateway/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(extra ? { method, startUrl: extra.startUrl, region: extra.region } : { method }),
      }));
      if (extra) {
        writeStoredString(IDC_URL_STORAGE_KEY, extra.startUrl);
        writeStoredString(IDC_REGION_STORAGE_KEY, extra.region);
        setIdcOpen(false);
      }
      setFlow({ ...started, method });
      const target = started.verificationUriComplete || started.verificationUri;
      if (target) window.open(target, '_blank', 'noopener,noreferrer');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const selectProfile = async (profileArn: string) => {
    const current = flow;
    if (!current) return;
    setBusy(`profile:${profileArn}`);
    setError(null);
    try {
      const result = await readJson<{ status: string; signedOut?: string[] }>(
        await authenticatedFetch(`/api/claude-gateway/login/${encodeURIComponent(current.flowId)}/select-profile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profileArn }),
        }),
      );
      dismissedFlowIds.current.add(current.flowId);
      setFlow(null);
      setNotice(result.signedOut && result.signedOut.length > 0
        ? t('agents.gateway.login.doneSignedOut', { count: result.signedOut.length, name })
        : t('agents.gateway.login.done'));
      await notifyGatewayChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const cancelLogin = async () => {
    stopPolling();
    const current = flow;
    if (current) dismissedFlowIds.current.add(current.flowId);
    setFlow(null);
    if (current) {
      await authenticatedFetch(`/api/claude-gateway/login/${encodeURIComponent(current.flowId)}`, { method: 'DELETE' }).catch(() => undefined);
      await onChangedRef.current();
    }
  };

  const removeAccount = async (account: GatewayAccount) => {
    setBusy(`remove:${account.id}`);
    setError(null);
    try {
      await readJson(await authenticatedFetch(`/api/claude-gateway/accounts/${encodeURIComponent(account.id)}`, { method: 'DELETE' }));
      await notifyGatewayChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const accounts = status.accounts ?? [];
  const working = accounts.some((a) => a.state === 'ok');

  const stateBadge = (account: GatewayAccount) => {
    const map = {
      ok: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300',
      signedOut: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300',
      off: 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300',
      resting: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
    } as const;
    return (
      <Badge variant="secondary" className={map[account.state]}>
        {t(`agents.gateway.state.${account.state}`)}
      </Badge>
    );
  };

  return (
    <div className="space-y-6" data-naru="gateway-settings">
      <div className="flex items-center gap-3">
        <Ghost className="h-6 w-6 text-violet-600 dark:text-violet-400" />
        <div className="min-w-0 flex-1">
          <h3 className="text-lg font-medium text-foreground">{name}</h3>
          <p className="text-sm text-muted-foreground">{t('agents.gateway.description', { name })}</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={busy !== null}>
          <RefreshCw className={cn('mr-2 h-4 w-4', busy === 'refresh' && 'animate-spin')} />
          {t('agents.gateway.refresh')}
        </Button>
      </div>

      <div className="rounded-lg border border-violet-200 bg-violet-50 p-4 dark:border-violet-800 dark:bg-violet-900/20">
        <div className="flex items-center gap-3">
          <div className="flex-1">
            <div className="font-medium text-violet-900 dark:text-violet-100">{t('agents.connectionStatus')}</div>
            <div className="text-sm text-violet-700 dark:text-violet-300">
              {!status.reachable
                ? t('agents.gateway.unreachable')
                : working
                  ? t('agents.gateway.ready', { version: status.version ?? '' })
                  : t('agents.gateway.noWorkingAccount')}
            </div>
          </div>
          {status.reachable && working ? (
            <Badge variant="secondary" className="bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300">
              {t('agents.authStatus.connected')}
            </Badge>
          ) : (
            <Badge variant="secondary" className="bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300">
              {t('agents.authStatus.disconnected')}
            </Badge>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/30 dark:text-red-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-green-300 bg-green-50 p-3 text-sm text-green-800 dark:border-green-800 dark:bg-green-900/30 dark:text-green-200">
          {notice}
        </div>
      )}

      <SettingsSection title={t('agents.gateway.accounts.title')} description={t('agents.gateway.accounts.description')}>
        {accounts.length === 0 ? (
          <SettingsCard className="p-4 text-sm text-muted-foreground">
            {status.accountsError ? t('agents.gateway.accounts.unreadable', { error: status.accountsError }) : t('agents.gateway.accounts.none')}
          </SettingsCard>
        ) : (
          <div className="space-y-2">
            {accounts.map((account) => (
              <SettingsCard key={account.id} className="p-4">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-foreground">{account.email ?? account.id}</span>
                      {account.plan && <Badge variant="outline">{account.plan}</Badge>}
                      {stateBadge(account)}
                    </div>
                    {account.used !== null && account.limit !== null && account.state !== 'signedOut' && (
                      <>
                        <UsageBar used={account.used} limit={account.limit} />
                        <div className="mt-1.5 text-xs text-muted-foreground">
                          {t('agents.gateway.accounts.credits', {
                            used: numberFormat.format(account.used),
                            limit: numberFormat.format(account.limit),
                          })}
                          {account.resetsAt ? ` · ${t('agents.gateway.accounts.resets', { date: dateFormat.format(new Date(account.resetsAt * 1000)) })}` : ''}
                        </div>
                      </>
                    )}
                    {account.used !== null && account.limit === null && account.state !== 'signedOut' && (
                      <div className="mt-1.5 text-xs text-muted-foreground">
                        {t('agents.gateway.accounts.creditsUsedThisMonth', {
                          used: numberFormat.format(account.used),
                        })}
                        {account.resetsAt ? ` · ${t('agents.gateway.accounts.resets', { date: dateFormat.format(new Date(account.resetsAt * 1000)) })}` : ''}
                      </div>
                    )}
                    {account.state === 'signedOut' && (
                      <p className="mt-1.5 text-xs text-red-700 dark:text-red-300">{t('agents.gateway.accounts.signedOutHint')}</p>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void removeAccount(account)}
                    disabled={busy !== null || accounts.length <= 1}
                    title={accounts.length <= 1 ? t('agents.gateway.accounts.lastOne') : t('agents.gateway.accounts.remove')}
                    aria-label={t('agents.gateway.accounts.remove')}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </SettingsCard>
            ))}
          </div>
        )}
      </SettingsSection>

      <SettingsSection title={t('agents.gateway.login.title')} description={t('agents.gateway.login.description', { name })}>
        <SettingsCard className="space-y-3 p-4">
          {flow ? (
            flow.status === 'selecting_profile' && (flow.profiles ?? []).length > 0 ? (
              <div className="space-y-3" data-naru="gateway-login-profiles">
                <p className="text-sm text-foreground">{t('agents.gateway.login.selectProfile')}</p>
                <div className="flex flex-wrap gap-2">
                  {(flow.profiles ?? []).map((profile) => (
                    <Button
                      key={profile.arn}
                      size="sm"
                      variant="default"
                      disabled={busy !== null}
                      onClick={() => void selectProfile(profile.arn)}
                    >
                      {profile.profileName}
                    </Button>
                  ))}
                  <Button variant="outline" size="sm" onClick={() => void cancelLogin()} disabled={busy !== null}>
                    <X className="mr-2 h-4 w-4" />
                    {t('agents.gateway.login.cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3" data-naru="gateway-login-code">
                <p className="text-sm text-foreground">{t('agents.gateway.login.approve')}</p>
                {flow.userCode && (
                  <div className="select-all rounded-md border border-border bg-muted/40 px-4 py-3 text-center font-mono text-2xl font-semibold tracking-[0.3em] text-foreground">
                    {flow.userCode}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  {(flow.verificationUriComplete || flow.verificationUri) && (
                    <a
                      href={flow.verificationUriComplete || flow.verificationUri || '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-8 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                    >
                      <ExternalLink className="mr-2 h-4 w-4" />
                      {t('agents.gateway.login.openPage')}
                    </a>
                  )}
                  <Button variant="outline" size="sm" onClick={() => void cancelLogin()}>
                    <X className="mr-2 h-4 w-4" />
                    {t('agents.gateway.login.cancel')}
                  </Button>
                  <span className="text-xs text-muted-foreground">{t('agents.gateway.login.waiting')}</span>
                </div>
              </div>
            )
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {(status.methods ?? []).map((method) => (
                  <Button
                    key={method}
                    size="sm"
                    variant={method === 'google' ? 'default' : 'outline'}
                    onClick={() => {
                      if (method === 'idc') {
                        setError(null);
                        setIdcOpen((prev) => !prev);
                      } else {
                        setIdcOpen(false);
                        void startLogin(method);
                      }
                    }}
                    disabled={busy !== null || !status.reachable}
                  >
                    <LogIn className="mr-2 h-4 w-4" />
                    {t(`agents.gateway.login.method.${method}`, { defaultValue: method })}
                  </Button>
                ))}
              </div>
              {idcOpen && (
                <form
                  data-naru="gateway-idc-form"
                  className="space-y-3 rounded-lg border border-border bg-muted/30 p-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void startLogin('idc', { startUrl: idcStartUrl.trim(), region: idcRegion.trim() });
                  }}
                >
                  <div className="grid gap-3 sm:grid-cols-[1fr_11rem]">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-foreground">{t('agents.gateway.login.idcStartUrl')}</span>
                      <Input
                        type="url"
                        required
                        value={idcStartUrl}
                        onChange={(event) => setIdcStartUrl(event.target.value)}
                        placeholder={t('agents.gateway.login.idcStartUrlPlaceholder')}
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-foreground">{t('agents.gateway.login.idcRegion')}</span>
                      <Input
                        type="text"
                        required
                        list="naru-gateway-idc-regions"
                        value={idcRegion}
                        onChange={(event) => setIdcRegion(event.target.value)}
                        placeholder={t('agents.gateway.login.idcRegionHint')}
                      />
                      <datalist id="naru-gateway-idc-regions">
                        {COMMON_AWS_REGIONS.map((region) => (
                          <option key={region} value={region} />
                        ))}
                      </datalist>
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="submit" size="sm" disabled={busy !== null || !idcStartUrl.trim() || !idcRegion.trim()}>
                      <LogIn className="mr-2 h-4 w-4" />
                      {t('agents.gateway.login.idcSubmit')}
                    </Button>
                    <Button type="button" variant="outline" size="sm" onClick={() => setIdcOpen(false)} disabled={busy !== null}>
                      {t('agents.gateway.login.cancel')}
                    </Button>
                  </div>
                </form>
              )}
            </>
          )}
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-amber-500" />
            {t('agents.gateway.login.socialWarning', { name })}
          </p>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('agents.gateway.models.title')} description={t('agents.gateway.models.description')}>
        <SettingsCard className="p-4">
          {(status.models ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('agents.gateway.models.none')}</p>
          ) : (
            <ul className="space-y-1.5">
              {(status.models ?? []).map((model) => (
                <li key={model.value} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <span className="font-medium text-foreground">{model.label}</span>
                  {model.description && <span className="text-xs text-muted-foreground">{model.description}</span>}
                </li>
              ))}
            </ul>
          )}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
