import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Check, Copy, ExternalLink, Loader2, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { authenticatedFetch } from '@/shared/api';
import { Button, buttonVariants } from '@/shared/ui';
import { cn, copyTextToClipboard } from '@/shared/utils';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsSection from '@/modules/settings/SettingsSection';

export type DeviceConnectStep = 'install-tailscale' | 'login-tailscale' | 'open-this-computer' | 'restart-needed' | 'ready' | 'funnel-on';
export type DeviceConnectStatus = {
  nextStep: DeviceConnectStep;
  tailscale: { installed: boolean; backendState: string | null; detail: string | null };
  dnsName: string | null;
  loginName: string | null;
  httpsEnabled: boolean;
  serving: boolean;
  serveRootElsewhere: string | null;
  funnel: boolean;
  envFile: { tsHost: string | null; ownerLogins: string[] };
  hasAccount: boolean;
  canRestart: boolean;
  address: string | null;
  problems: string[];
};

type OpenAnswer = { state?: string; approveUrl?: string | null; code?: string; detail?: string };

/** What the screen shows now: the server's next step, or what the button just started. */
type View =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'status'; status: DeviceConnectStatus }
  | { kind: 'approve'; status: DeviceConnectStatus; url: string }
  | { kind: 'restarting' };

export const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';
/** Problems that keep the button from going ahead, in the order the server checks them. */
const BLOCKING = ['platform-mode', 'no-account', 'not-loopback', 'serve-root-taken', 'ts-host-mismatch'];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * naru (naru-kit §6.5 ⑧): "다른 기기 연결" — one plain sentence about where this
 * computer stands with Tailscale and one button for the next step, so nobody
 * has to type `tailscale serve` or edit .env. The server does the work
 * (/api/device-connect).
 */
export default function DeviceConnectSection({
  restartPollMs = 2000,
  bare = false,
  onStatus,
}: {
  restartPollMs?: number;
  /** Just the card, without the section title (the computer button's "Add a computer" window). */
  bare?: boolean;
  /** Each status read, so a parent can tell when this computer is ready. */
  onStatus?: (status: DeviceConnectStatus) => void;
}) {
  const { t } = useTranslation('settings');
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ message: string; detail?: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const alive = useRef(true);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  const load = useCallback(async () => {
    const response = await authenticatedFetch('/api/device-connect/status').catch(() => null);
    if (!alive.current) return;
    if (!response?.ok) {
      setView({ kind: 'error' });
      return;
    }
    const status = (await response.json()) as DeviceConnectStatus;
    setView({ kind: 'status', status });
    onStatusRef.current?.(status);
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  /**
   * After "restarting": poll until the new server answers (up to ~2 min). An answer counts once the
   * old server was seen gone, or once it says ready — the old one may still answer for a moment.
   */
  const waitForRestart = useCallback(async () => {
    let sawDown = false;
    let last: DeviceConnectStatus | null = null;
    await sleep(restartPollMs);
    for (let tries = 0; tries < 60 && alive.current; tries += 1) {
      const response = await authenticatedFetch('/api/device-connect/status').catch(() => null);
      if (response?.ok) {
        last = (await response.json()) as DeviceConnectStatus;
        if (sawDown || last.nextStep === 'ready') break;
      } else {
        sawDown = true;
      }
      await sleep(restartPollMs);
    }
    if (alive.current) setView(last ? { kind: 'status', status: last } : { kind: 'error' });
    if (alive.current && last) onStatusRef.current?.(last);
  }, [restartPollMs]);

  const open = async (status: DeviceConnectStatus) => {
    setBusy(true);
    setFailure(null);
    const response = await authenticatedFetch('/api/device-connect/open-this-computer', { method: 'POST', body: '{}' }).catch(() => null);
    const answer = response ? ((await response.json().catch(() => ({}))) as OpenAnswer) : {};
    setBusy(false);
    if (!alive.current) return;
    if (response?.ok && answer.state === 'approve' && answer.approveUrl) {
      setView({ kind: 'approve', status, url: answer.approveUrl });
      return;
    }
    if (response?.ok && answer.state === 'restarting') {
      setView({ kind: 'restarting' });
      void waitForRestart();
      return;
    }
    if (response?.ok) {
      await load();
      return;
    }
    const code = answer.code ?? 'failed';
    setFailure({ message: t(`naru.connect.openErrors.${code}`, { defaultValue: t('naru.connect.openErrors.failed') }), detail: answer.detail });
    await load();
  };

  const copy = async (address: string) => {
    if (await copyTextToClipboard(address)) {
      setCopied(true);
      setTimeout(() => alive.current && setCopied(false), 2000);
    }
  };

  const recheck = (
    <Button size="sm" variant="outline" onClick={() => void load()} disabled={busy}>
      <RefreshCw />
      {t('naru.connect.recheck')}
    </Button>
  );

  let tone: 'muted' | 'ok' | 'warn' | 'danger' = 'muted';
  let headline: string;
  let hint: string | null = null;
  let actions: ReactNode = null;
  let extra: ReactNode = null;

  if (view.kind === 'loading') {
    headline = t('naru.connect.checking');
  } else if (view.kind === 'error') {
    tone = 'warn';
    headline = t('naru.connect.statusFailed');
    actions = recheck;
  } else if (view.kind === 'restarting') {
    headline = t('naru.connect.restarting');
    hint = t('naru.connect.restartingHint');
  } else if (view.kind === 'approve') {
    tone = 'warn';
    headline = t('naru.connect.approve');
    hint = t('naru.connect.approveHint');
    actions = (
      <>
        <a className={buttonVariants({ size: 'sm' })} href={view.url} target="_blank" rel="noopener noreferrer">
          <ExternalLink />
          {t('naru.connect.approveButton')}
        </a>
        <Button size="sm" variant="outline" onClick={() => void open(view.status)} disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Check />}
          {t('naru.connect.approveDone')}
        </Button>
      </>
    );
  } else {
    const { status } = view;
    switch (status.nextStep) {
      case 'install-tailscale':
        headline = t('naru.connect.install');
        hint = t('naru.connect.installHint');
        actions = (
          <>
            <a className={buttonVariants({ size: 'sm' })} href={TAILSCALE_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
              <ExternalLink />
              {t('naru.connect.installButton')}
            </a>
            {recheck}
          </>
        );
        break;
      case 'login-tailscale':
        tone = 'warn';
        headline = status.tailscale.backendState === null
          ? t('naru.connect.loginAppClosed')
          : status.tailscale.backendState === 'Stopped'
            ? t('naru.connect.loginStopped')
            : t('naru.connect.login');
        hint = t('naru.connect.loginHint');
        actions = recheck;
        break;
      case 'funnel-on':
        tone = 'danger';
        headline = t('naru.connect.funnel');
        hint = t('naru.connect.funnelHint');
        actions = recheck;
        break;
      case 'open-this-computer': {
        headline = t('naru.connect.open');
        const blocking = BLOCKING.find((problem) => status.problems.includes(problem));
        hint = blocking
          ? t(`naru.connect.problems.${blocking}`, { target: status.serveRootElsewhere ?? '', file: status.envFile.tsHost ?? '', dns: status.dnsName ?? '' })
          : t('naru.connect.openHint', { login: status.loginName ?? '' }) + (status.httpsEnabled ? '' : ` ${t('naru.connect.openHttpsHint')}`);
        if (blocking) tone = 'warn';
        actions = (
          <>
            <Button size="sm" onClick={() => void open(status)} disabled={busy || Boolean(blocking)} data-naru="device-connect-open">
              {busy ? <Loader2 className="animate-spin" /> : <ShieldCheck />}
              {busy ? t('naru.connect.opening') : t('naru.connect.openButton')}
            </Button>
            {blocking && recheck}
          </>
        );
        break;
      }
      case 'restart-needed':
        tone = 'warn';
        headline = t('naru.connect.restartNeeded');
        hint = status.canRestart ? t('naru.connect.restartNeededHint') : t('naru.connect.restartManualHint');
        actions = status.canRestart ? (
          <Button size="sm" onClick={() => void open(status)} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            {t('naru.connect.restartButton')}
          </Button>
        ) : recheck;
        break;
      case 'ready':
      default:
        tone = 'ok';
        headline = t('naru.connect.ready');
        hint = t('naru.connect.readyHint');
        if (status.address) {
          const address = status.address;
          extra = (
            <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
              <code className="min-w-0 flex-1 break-all text-sm text-foreground" data-naru="device-connect-address">{address}</code>
              <Button size="sm" variant="ghost" className="h-8 shrink-0 px-2" onClick={() => void copy(address)} aria-label={t('naru.connect.copy')}>
                {copied ? <Check /> : <Copy />}
                {copied ? t('naru.connect.copied') : t('naru.connect.copy')}
              </Button>
            </div>
          );
        }
        break;
    }
  }

  const spinning = view.kind === 'restarting' || view.kind === 'loading';
  const Icon = spinning ? Loader2 : tone === 'warn' || tone === 'danger' ? AlertTriangle : Smartphone;

  const card = (
      <SettingsCard>
        <div className="flex gap-3 px-4 py-4" data-naru="device-connect" data-step={view.kind === 'status' ? view.status.nextStep : view.kind}>
          <span
            className={cn(
              'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
              tone === 'ok' && 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
              tone === 'warn' && 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
              tone === 'danger' && 'bg-destructive/10 text-destructive',
              tone === 'muted' && 'bg-muted/60 text-muted-foreground',
            )}
            aria-hidden
          >
            <Icon className={cn('h-4 w-4', spinning && 'animate-spin')} />
          </span>
          <div className="min-w-0 flex-1 space-y-3">
            <div>
              <p className={cn('text-sm font-medium', tone === 'danger' ? 'text-destructive' : 'text-foreground')}>{headline}</p>
              {hint && <p className="mt-1 text-sm text-muted-foreground">{hint}</p>}
            </div>
            {extra}
            {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
            {failure && (
              <div className="text-sm text-destructive" role="alert">
                <p>{failure.message}</p>
                {failure.detail && <p className="mt-0.5 break-all text-xs text-muted-foreground">{failure.detail}</p>}
              </div>
            )}
          </div>
        </div>
      </SettingsCard>
  );
  if (bare) return card;
  return (
    <SettingsSection title={t('naru.connect.title')} description={t('naru.connect.description')}>
      {card}
    </SettingsSection>
  );
}
