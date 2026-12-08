import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, ExternalLink, Github, KeyRound, Loader2, LogOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiErrorMessage } from '@/shared/api';
import type { GithubAccountInfo, GithubConnectionStatus } from '@/shared/types';
import { Button, Input } from '@/shared/ui';

type DeviceSessionView = {
  loginId: string;
  userCode: string;
  verificationUri: string;
};

type GithubAccountConnectCardProps = {
  status: GithubConnectionStatus | null;
  loading: boolean;
  compact?: boolean;
  onRefresh: () => Promise<void> | void;
  onConnected?: (account: GithubAccountInfo) => void;
};

/**
 * Reusable per-computer GitHub connection card used in both Onboarding Step 2
 * and ProjectCreationWizard. Supports gh Device Flow with automatic polling,
 * plus PAT token fallback when gh is not installed.
 */
export default function GithubAccountConnectCard({
  status,
  loading,
  compact = false,
  onRefresh,
  onConnected,
}: GithubAccountConnectCardProps) {
  const { t } = useTranslation('common');
  const [starting, setStarting] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installStep, setInstallStep] = useState<string | null>(null);
  const [device, setDevice] = useState<DeviceSessionView | null>(null);
  const [copied, setCopied] = useState(false);
  const [ghMissingHint, setGhMissingHint] = useState<string | null>(null);
  const [showTokenInput, setShowTokenInput] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [connectingToken, setConnectingToken] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const installPollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeLoginIdRef = useRef<string | null>(null);

  const clearPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (installPollTimerRef.current) {
      clearTimeout(installPollTimerRef.current);
      installPollTimerRef.current = null;
    }
    activeLoginIdRef.current = null;
  }, []);

  useEffect(() => () => {
    const loginId = activeLoginIdRef.current;
    clearPolling();
    if (loginId) {
      void api.github.cancelDeviceLogin(loginId).catch(() => undefined);
    }
  }, [clearPolling]);

  const pollDeviceStatus = useCallback(async (loginId: string) => {
    if (activeLoginIdRef.current !== loginId) return;
    try {
      const response = await api.github.deviceLoginStatus(loginId);
      const data = (await response.json()) as {
        status?: string;
        account?: GithubAccountInfo | null;
        error?: string | null;
      };
      if (activeLoginIdRef.current !== loginId) return;

      if (data.status === 'completed') {
        clearPolling();
        setDevice(null);
        setError(null);
        await onRefresh();
        if (data.account) {
          onConnected?.(data.account);
        }
        return;
      }

      if (data.status === 'failed' || data.status === 'expired' || data.status === 'cancelled') {
        clearPolling();
        setDevice(null);
        if (data.status !== 'cancelled') {
          setError(data.error || t('projectWizard.errors.failedToCreate'));
        }
        return;
      }

      pollTimerRef.current = setTimeout(() => {
        void pollDeviceStatus(loginId);
      }, 2500);
    } catch {
      if (activeLoginIdRef.current !== loginId) return;
      pollTimerRef.current = setTimeout(() => {
        void pollDeviceStatus(loginId);
      }, 3000);
    }
  }, [clearPolling, onConnected, onRefresh, t]);

  const handleStartDeviceLogin = async () => {
    setStarting(true);
    setError(null);
    setGhMissingHint(null);
    try {
      const response = await api.github.startDeviceLogin();
      const data = (await response.json()) as {
        supported?: boolean;
        reason?: string;
        installHint?: string;
        loginId?: string;
        userCode?: string;
        verificationUri?: string;
        error?: unknown;
      };

      if (!response.ok) {
        setError(readApiErrorMessage(data) || t('projectWizard.errors.failedToCreate'));
        return;
      }

      if (data.supported === false) {
        setGhMissingHint(data.installHint || status?.installHint || 'brew install gh');
        setShowTokenInput(true);
        return;
      }

      if (!data.loginId || !data.userCode || !data.verificationUri) {
        setError(t('projectWizard.errors.failedToCreate'));
        return;
      }

      setDevice({
        loginId: data.loginId,
        userCode: data.userCode,
        verificationUri: data.verificationUri,
      });
      activeLoginIdRef.current = data.loginId;
      pollTimerRef.current = setTimeout(() => {
        void pollDeviceStatus(data.loginId!);
      }, 2500);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : t('projectWizard.errors.failedToCreate'));
    } finally {
      setStarting(false);
    }
  };

  /** One-shot setup: installs missing git/gh tools and immediately continues into GitHub device login. */
  const handleInstallAndConnect = async () => {
    if (installing || starting) return;
    setInstalling(true);
    setInstallStep(t('projectWizard.githubConnect.installingTools'));
    setError(null);
    setGhMissingHint(null);

    const missing: Array<'git' | 'gh'> = [];
    if (status && !status.gitInstalled) missing.push('git');
    if (!status || !status.ghInstalled) missing.push('gh');

    try {
      const response = await api.github.installTools(missing.length > 0 ? missing : ['git', 'gh']);
      const data = (await response.json()) as {
        jobId?: string;
        status?: string;
        step?: string;
        error?: string | null;
        manualHint?: string | null;
      };

      if (!response.ok) {
        setInstalling(false);
        setInstallStep(null);
        setError(readApiErrorMessage(data) || t('projectWizard.errors.failedToCreate'));
        return;
      }

      if (data.status === 'completed') {
        setInstalling(false);
        setInstallStep(null);
        await onRefresh();
        await handleStartDeviceLogin();
        return;
      }

      if (data.status === 'failed' || !data.jobId) {
        setInstalling(false);
        setInstallStep(null);
        if (data.manualHint) setGhMissingHint(data.manualHint);
        setShowTokenInput(true);
        if (data.error) setError(data.error);
        return;
      }

      const jobId = data.jobId;
      const pollInstall = async () => {
        try {
          const statusRes = await api.github.installToolsStatus(jobId);
          const next = (await statusRes.json()) as {
            status?: string;
            step?: string;
            error?: string | null;
            manualHint?: string | null;
          };
          if (next.step) setInstallStep(next.step);

          if (next.status === 'completed') {
            setInstalling(false);
            setInstallStep(null);
            await onRefresh();
            await handleStartDeviceLogin();
            return;
          }
          if (next.status === 'failed') {
            setInstalling(false);
            setInstallStep(null);
            if (next.manualHint) setGhMissingHint(next.manualHint);
            setShowTokenInput(true);
            setError(next.error || t('projectWizard.errors.failedToCreate'));
            return;
          }
          installPollTimerRef.current = setTimeout(() => void pollInstall(), 2000);
        } catch {
          installPollTimerRef.current = setTimeout(() => void pollInstall(), 2500);
        }
      };

      installPollTimerRef.current = setTimeout(() => void pollInstall(), 1500);
    } catch (caughtError) {
      setInstalling(false);
      setInstallStep(null);
      setError(caughtError instanceof Error ? caughtError.message : t('projectWizard.errors.failedToCreate'));
    }
  };

  const handleCancelDeviceLogin = async () => {
    const loginId = device?.loginId;
    clearPolling();
    setDevice(null);
    if (loginId) {
      await api.github.cancelDeviceLogin(loginId).catch(() => undefined);
    }
  };

  const handleCopyCode = async () => {
    if (!device) return;
    try {
      await navigator.clipboard.writeText(device.userCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleConnectToken = async () => {
    if (!tokenInput.trim()) return;
    setConnectingToken(true);
    setError(null);
    try {
      const response = await api.github.connectToken(tokenInput.trim());
      const data = (await response.json()) as { account?: GithubAccountInfo; error?: unknown };
      if (!response.ok) {
        setError(readApiErrorMessage(data) || t('projectWizard.errors.failedToCreate'));
        return;
      }
      setTokenInput('');
      setShowTokenInput(false);
      setGhMissingHint(null);
      await onRefresh();
      if (data.account) {
        onConnected?.(data.account);
      }
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : t('projectWizard.errors.failedToCreate'));
    } finally {
      setConnectingToken(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setError(null);
    try {
      await api.github.logout();
      await onRefresh();
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : t('projectWizard.errors.failedToCreate'));
    } finally {
      setDisconnecting(false);
    }
  };

  if (loading && !status) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>{t('projectWizard.githubConnect.checking')}</span>
      </div>
    );
  }

  if (status?.connected && status.account) {
    const badgeLabel = status.authSource === 'gh'
      ? t('projectWizard.githubConnect.connectedWithGh')
      : t('projectWizard.githubConnect.connectedWithToken');
    return (
      <div
        className={`flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 ${compact ? 'px-3.5 py-2.5' : 'px-4 py-3'}`}
        data-naru="github-connected-card"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
            <Github className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-foreground">
                @{status.account.login}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                <Check className="h-3 w-3" />
                {badgeLabel}
              </span>
            </div>
            {!compact && status.account.email && (
              <p className="truncate text-xs text-muted-foreground">{status.account.email}</p>
            )}
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleDisconnect}
          disabled={disconnecting}
          className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
        >
          {disconnecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogOut className="mr-1 h-3.5 w-3.5" />}
          {t('projectWizard.githubConnect.disconnectButton')}
        </Button>
      </div>
    );
  }

  const missingToolLabels: string[] = [];
  if (status && !status.gitInstalled) missingToolLabels.push('Git');
  if (status && !status.ghInstalled) missingToolLabels.push('GitHub CLI');
  const needsToolInstall = missingToolLabels.length > 0;

  return (
    <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-4" data-naru="github-connect-card">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-foreground/10 text-foreground">
            <Github className="h-4 w-4" />
          </div>
          <div>
            <div className="text-sm font-semibold text-foreground">{t('projectWizard.githubConnect.title')}</div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {needsToolInstall
                ? t('projectWizard.githubConnect.toolsMissingDesc', { tools: missingToolLabels.join(' · ') })
                : t('projectWizard.githubConnect.notConnectedDesc')}
            </p>
          </div>
        </div>
        {!device && (
          <Button
            type="button"
            size="sm"
            onClick={needsToolInstall ? handleInstallAndConnect : handleStartDeviceLogin}
            disabled={starting || installing}
            className="shrink-0"
            data-naru={needsToolInstall ? 'github-install-and-connect' : 'github-connect-button'}
          >
            {installing ? (
              <>
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                {t('projectWizard.githubConnect.installingTools')}
              </>
            ) : starting ? (
              <>
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                {t('projectWizard.githubConnect.connectingButton')}
              </>
            ) : needsToolInstall ? (
              <>
                <Download className="mr-1.5 h-3.5 w-3.5" />
                {t('projectWizard.githubConnect.installAndConnectButton')}
              </>
            ) : (
              <>
                <Github className="mr-1.5 h-3.5 w-3.5" />
                {t('projectWizard.githubConnect.connectButton')}
              </>
            )}
          </Button>
        )}
      </div>

      {installing && installStep && (
        <div className="flex items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-foreground">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
          <span>{installStep}</span>
        </div>
      )}

      {device && (
        <div className="space-y-3 rounded-lg border border-primary/30 bg-background p-3.5" data-naru="github-device-code">
          <p className="text-xs text-muted-foreground">{t('projectWizard.githubConnect.codePrompt')}</p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <code className="rounded-lg bg-muted px-3 py-1.5 font-mono text-lg font-bold tracking-widest text-foreground">
              {device.userCode}
            </code>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={handleCopyCode}>
                {copied ? <Check className="mr-1 h-3.5 w-3.5" /> : <Copy className="mr-1 h-3.5 w-3.5" />}
                {copied ? t('projectWizard.githubConnect.copiedCode') : t('projectWizard.githubConnect.copyCode')}
              </Button>
              <a
                href={device.verificationUri}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:brightness-110"
              >
                {t('projectWizard.githubConnect.openGithub')}
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t('projectWizard.githubConnect.waitingApproval')}
            </span>
            <button
              type="button"
              onClick={handleCancelDeviceLogin}
              className="text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              {t('buttons.cancel')}
            </button>
          </div>
        </div>
      )}

      {ghMissingHint && (
        <div className="space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200">
          <p>{t('projectWizard.githubConnect.ghMissingHint')}</p>
          <code className="block rounded bg-background/80 px-2.5 py-1.5 font-mono text-xs text-foreground">
            {ghMissingHint}
          </code>
        </div>
      )}

      {!device && (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setShowTokenInput((prev) => !prev)}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <KeyRound className="h-3 w-3" />
            {t('projectWizard.githubConnect.tokenToggle')}
          </button>
          {showTokenInput && (
            <div className="flex items-center gap-2">
              <Input
                type="password"
                value={tokenInput}
                onChange={(event) => setTokenInput(event.target.value)}
                placeholder={t('projectWizard.githubConnect.tokenPlaceholder')}
                disabled={connectingToken}
                className="flex-1"
              />
              <Button
                type="button"
                size="sm"
                onClick={handleConnectToken}
                disabled={connectingToken || !tokenInput.trim()}
              >
                {connectingToken ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t('projectWizard.githubConnect.tokenConnectButton')}
              </Button>
            </div>
          )}
        </div>
      )}

      {error && (
        <p className="text-xs text-destructive" role="alert">{error}</p>
      )}
    </div>
  );
}
