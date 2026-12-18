import { useState } from 'react';
import { Loader2, Monitor, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { getLocaleMeta } from '@shared/locales';
import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { isUpdating, needsUpdate, useNaruUpdateStatus, type NaruComputerVersion } from '@/shared/hooks/useNaruUpdateStatus';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsSection from '@/modules/settings/SettingsSection';

const short = (commit: string | null | undefined) => (commit ? commit.slice(0, 7) : '—');
const day = (iso: string | undefined, locale: string) =>
  (iso ? new Date(iso).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

/** The badge next to a computer: what its naru is doing or needs. */
function UpdateBadge({ computer, releaseTarget }: { computer: NaruComputerVersion; releaseTarget?: string }) {
  const { t } = useTranslation('settings');
  const run = computer.version?.update;
  const [label, tone] = computer.pending
    ? [t('naru.update.checking'), 'checking']
    : !computer.reachable
      ? [t('naru.update.offline'), 'muted']
      : !computer.supported
        ? [t('naru.update.unsupported'), 'amber']
        : computer.version && !computer.version.commit
          ? [t('naru.update.gitError'), 'red']
        : isUpdating(computer)
          ? [t('naru.update.updating', { step: t(`naru.update.steps.${run?.step ?? 'start'}`, { defaultValue: run?.step ?? '' }) }), 'blue']
          : run?.state === 'failed' && (computer.behind || computer.version?.restartNeeded || run.errorCode === 'rolled-back')
            ? [t('naru.update.failed'), 'red']
            : computer.ahead
              ? (computer.version?.restartNeeded
                ? [`${t('naru.update.ahead', { count: computer.ahead })} · ${t('naru.update.restartNeeded')}`, 'amber']
                : [t('naru.update.ahead', { count: computer.ahead }), 'muted'])
              : (computer.behind ?? 0) > 0
                ? [releaseTarget ? t('naru.update.newRelease', { version: releaseTarget }) : t('naru.update.behind', { count: computer.behind ?? 0 }), 'amber']
                : computer.version?.restartNeeded
                  ? [t('naru.update.restartNeeded'), 'amber']
                  : [t('naru.update.upToDate'), 'green'];
  return (
    <span
      className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs', {
        'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300': tone === 'green',
        'bg-amber-500/15 text-amber-700 dark:text-amber-300': tone === 'amber',
        'bg-blue-500/10 text-blue-700 dark:text-blue-300': tone === 'blue',
        'bg-red-500/10 text-red-700 dark:text-red-300': tone === 'red',
        'bg-muted text-muted-foreground': tone === 'muted' || tone === 'checking',
      })}
      data-naru="update-badge"
    >
      {(tone === 'blue' || tone === 'checking') && <Loader2 className="h-3 w-3 animate-spin" />}
      {label}
    </span>
  );
}

/**
 * naru: Settings > Update. A release install shows its version (naru 0.4.2); a git install the commit it runs.
 * The hub (the computer that shows the others) compares them with origin/main
 * and updates any of them with one button: the computer fast-forwards, rebuilds
 * the screen, waits for running turns, and restarts.
 */
export default function UpdateSettingsTab() {
  const { t, i18n } = useTranslation('settings');
  const locale = getLocaleMeta(i18n.language).bcp47;
  const { status, error, checking, refreshingIds, check, refreshComputer, run } = useNaruUpdateStatus(15_000);
  const [runErrors, setRunErrors] = useState<Record<string, string>>({});

  const start = async (computerId: string) => {
    const message = await run(computerId);
    setRunErrors((previous) => ({ ...previous, [computerId]: message ?? '' }));
  };
  const pending = status?.computers.filter(needsUpdate) ?? [];
  const local = status?.computers.find((computer) => computer.isLocal)?.version;
  const channelNote = status?.channel === 'release'
    ? t('naru.update.channelRelease')
    : status?.channel === 'dev' && status.isHub
      ? t('naru.update.channelDev')
      : local?.migratable && status?.target?.version
        ? t('naru.update.channelMigrate')
        : null;
  // The hub last: updating it restarts the server this page talks to.
  const updateAll = async () => {
    for (const computer of [...pending.filter((item) => !item.isLocal), ...pending.filter((item) => item.isLocal)]) {
      await start(computer.id);
    }
  };

  return (
    <div className="space-y-8">
      <SettingsSection title={t('naru.update.title')} description={t('naru.update.description')}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 text-sm text-muted-foreground">
            {status?.target?.version ? (
              <span>
                {t('naru.update.latest')}{' '}
                <span className="font-medium text-foreground">{t('naru.update.releaseLabel', { version: status.target.version })}</span>{' '}
                <span className="whitespace-nowrap">· {day(status.target.date, locale)}</span>
              </span>
            ) : status?.target ? (
              <span>
                {t('naru.update.latest')}{' '}
                <code className="text-foreground">{short(status.target.commit)}</code>{' '}
                <span className="text-foreground">{status.target.subject}</span>{' '}
                <span className="whitespace-nowrap">· {day(status.target.date, locale)}</span>
              </span>
            ) : (
              <span>{error === 'old-server' ? t('naru.update.oldServer') : status ? t('naru.update.noTarget') : '…'}</span>
            )}
          </div>
          {(status?.checksOrigin ?? status?.isHub) && (
            <Button variant="outline" size="sm" onClick={() => void check()} disabled={checking} data-naru="update-check">
              <RefreshCw className={cn('h-4 w-4', checking && 'animate-spin')} />
              {t('naru.update.check')}
            </Button>
          )}
          <Button size="sm" onClick={() => void updateAll()} disabled={pending.length === 0} data-naru="update-all">
            {t('naru.update.updateAll', { count: pending.length })}
          </Button>
        </div>
        {status?.fetchError && <p className="text-xs text-destructive">{t('naru.update.fetchFailed', { error: status.fetchError })}</p>}
        {channelNote && <p className="text-xs text-muted-foreground" data-naru="update-channel">{channelNote}</p>}
        {status?.target?.notes && (
          <details className="text-xs text-muted-foreground" data-naru="update-notes">
            <summary className="cursor-pointer">{t('naru.update.notes')}</summary>
            <p className="mt-1 whitespace-pre-wrap">{status.target.notes}</p>
          </details>
        )}
        {status && !(status.checksOrigin ?? status.isHub) && <p className="text-xs text-muted-foreground">{t('naru.update.notHub')}</p>}

        <SettingsCard divided>
          {(status?.computers ?? []).map((computer) => {
            const version = computer.version;
            const run = version?.update;
            const lastLine = run?.log?.[run.log.length - 1];
            const failedRun = run?.state === 'failed' && (computer.behind || version?.restartNeeded || run.errorCode === 'rolled-back') ? run : null;
            const runError = runErrors[computer.id] || (failedRun && failedRun.errorCode ? t(`naru.update.errors.${failedRun.errorCode}`, { defaultValue: failedRun.error ?? '' }) : failedRun?.error ?? '');
            const runDetail = !runErrors[computer.id] && failedRun?.errorCode && failedRun.error ? failedRun.error : '';
            const percent = run?.progress?.total ? Math.floor((run.progress.done / run.progress.total) * 100) : null;
            const rowRefreshing = Boolean(computer.pending || refreshingIds[computer.id]);
            return (
              <div key={computer.id} className="flex items-start gap-3 px-4 py-3" data-naru="update-computer" data-naru-computer={computer.name}>
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
                  <Monitor className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="truncate text-sm font-medium text-foreground">{computer.name}</span>
                    {computer.isLocal && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{t('naru.update.thisComputer')}</span>}
                    <UpdateBadge computer={computer} releaseTarget={status?.target?.version} />
                  </div>
                  {version?.release ? (
                    <div className="mt-0.5 truncate text-xs text-muted-foreground">
                      {t('naru.update.releaseLabel', { version: version.release.running ?? version.release.version })} · {day(version.date, locale)}
                    </div>
                  ) : version ? (
                    <div className="mt-0.5 truncate text-xs text-muted-foreground" title={version.subject}>
                      <code>{short(version.commit)}</code> {version.subject} · {day(version.date, locale)}
                    </div>
                  ) : (
                    <div className="mt-0.5 truncate text-xs text-muted-foreground" data-naru="update-computer-note">
                      {computer.pending
                        ? t('naru.update.checkingHint')
                        : !computer.supported
                          ? t('naru.update.unsupportedHint')
                          : !computer.reachable && status?.follow
                            ? t('naru.update.offlineFollow')
                            : computer.error}
                    </div>
                  )}
                  {isUpdating(computer) && percent !== null && run?.step === 'download' && (
                    <div className="mt-1 text-xs text-muted-foreground" data-naru="update-progress">{t('naru.update.downloading', { percent })}</div>
                  )}
                  {isUpdating(computer) && lastLine && <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">{lastLine}</div>}
                  {runError && <div className="mt-1 break-words text-xs text-destructive" data-naru="update-error">{runError}</div>}
                  {runDetail && (
                    <details className="mt-0.5 text-[11px] text-muted-foreground">
                      <summary className="cursor-pointer">{t('naru.update.errorDetail')}</summary>
                      <p className="mt-0.5 break-words font-mono">{runDetail}</p>
                    </details>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {needsUpdate(computer) && (
                    <Button size="sm" variant="outline" className="shrink-0" onClick={() => void start(computer.id)} data-naru="update-run">
                      {t('naru.update.update')}
                    </Button>
                  )}
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-8 w-8 shrink-0 text-muted-foreground"
                    onClick={() => void refreshComputer(computer.id)}
                    disabled={rowRefreshing}
                    aria-label={t('naru.update.refreshComputer', { name: computer.name })}
                    title={t('naru.update.refreshOne')}
                    data-naru="update-refresh-one"
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', rowRefreshing && 'animate-spin')} />
                  </Button>
                </div>
              </div>
            );
          })}
          {!status && <div className="px-4 py-4 text-sm text-muted-foreground">…</div>}
        </SettingsCard>
        <p className="text-xs text-muted-foreground">{t(status?.channel === 'release' ? 'naru.update.howItWorksRelease' : 'naru.update.howItWorks')}</p>
      </SettingsSection>
    </div>
  );
}
