import { ArrowUpCircle, AlertTriangle, Download } from 'lucide-react';
import type { TFunction } from 'i18next';

import type { ReleaseInfo } from '@/shared/types';
import { needsUpdate, useNaruUpdateStatus } from '@/shared/hooks/useNaruUpdateStatus';
import { usePaletteOps } from '@/modules/command-palette';

type SidebarFooterProps = {
  updateAvailable: boolean;
  restartRequired: boolean;
  releaseInfo: ReleaseInfo | null;
  latestVersion: string | null;
  onShowVersionModal: () => void;
  t: TFunction;
};

/**
 * Rendered by SidebarContent at the bottom of the panel for update status.
 * naru: the stock Report Issue / Join Community / Settings links and the
 * version line are gone so the session list gets the height (settings open
 * from the workspace header; the attribution stays in Settings > About).
 */
export default function SidebarFooter({
  updateAvailable,
  restartRequired,
  releaseInfo,
  latestVersion,
  onShowVersionModal,
  t,
}: SidebarFooterProps) {
  // naru: computers with a newer naru to install (Settings > Update). Shown only then.
  const { status: naruStatus } = useNaruUpdateStatus(10 * 60_000);
  const naruPending = naruStatus?.computers.filter(needsUpdate).length ?? 0;
  const paletteOps = usePaletteOps();

  return (
    <div className="flex-shrink-0" style={{ paddingBottom: 'env(safe-area-inset-bottom, 0)' }}>
      {naruPending > 0 && (
        <>
          <div className="nav-divider" />
          <div className="px-2 py-1.5 max-md:px-3 max-md:py-2">
            <button
              type="button"
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-blue-50/80 dark:hover:bg-blue-900/15 max-md:h-11 max-md:rounded-xl max-md:border max-md:border-blue-200/60 max-md:bg-blue-50/80 max-md:dark:border-blue-700/40 max-md:dark:bg-blue-900/15"
              onClick={() => paletteOps.openSettings('update')}
              data-naru="naru-update-banner"
            >
              <Download className="h-4 w-4 flex-shrink-0 text-blue-500 dark:text-blue-400" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-normal text-blue-600 dark:text-blue-300">{t('naruUpdate.title', { defaultValue: 'naru update' })}</span>
                <span className="text-[11px] text-blue-500/70 dark:text-blue-400/60">
                  {t('naruUpdate.computers', { count: naruPending, defaultValue: '{{count}} computer(s) to update' })}
                </span>
              </span>
            </button>
          </div>
        </>
      )}
      {/* Restart-required banner: the running server version differs from the
          installed/frontend version (updated but not restarted). */}
      {restartRequired && (
        <>
          <div className="nav-divider" />
          <div className="px-2 py-1.5 md:px-2 md:py-1.5">
            <div className="flex items-center gap-2.5 rounded-lg border border-amber-300/60 bg-amber-50/80 px-2.5 py-2 dark:border-amber-700/40 dark:bg-amber-900/15">
              <AlertTriangle className="h-4 w-4 flex-shrink-0 text-amber-500 dark:text-amber-400" />
              <span className="min-w-0 flex-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                {t('version.restartRequired')}
              </span>
            </div>
          </div>
        </>
      )}

      {/* Update banner */}
      {updateAvailable && (
        <>
          <div className="nav-divider" />
          {/* Desktop update */}
          <div className="hidden px-2 py-1.5 md:block">
            <button
              className="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-blue-50/80 dark:hover:bg-blue-900/15"
              onClick={onShowVersionModal}
            >
              <div className="relative flex-shrink-0">
                <ArrowUpCircle className="h-4 w-4 text-blue-500 dark:text-blue-400" />
                <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" />
              </div>
              <div className="min-w-0 flex-1">
                <span className="block truncate text-sm font-normal text-blue-600 dark:text-blue-300">
                  {releaseInfo?.title || `v${latestVersion}`}
                </span>
                <span className="text-[10px] text-blue-500/70 dark:text-blue-400/60">
                  {t('version.updateAvailable')}
                </span>
              </div>
            </button>
          </div>

          {/* Mobile update */}
          <div className="px-3 py-2 md:hidden">
            <button
              className="flex h-11 w-full items-center gap-3 rounded-xl border border-blue-200/60 bg-blue-50/80 px-3.5 transition-all active:scale-[0.98] dark:border-blue-700/40 dark:bg-blue-900/15"
              onClick={onShowVersionModal}
            >
              <div className="relative flex-shrink-0">
                <ArrowUpCircle className="h-4 w-4 text-blue-500 dark:text-blue-400" />
                <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" />
              </div>
              <div className="min-w-0 flex-1 text-left">
                <span className="block truncate text-sm font-normal text-blue-600 dark:text-blue-300">
                  {releaseInfo?.title || `v${latestVersion}`}
                </span>
                <span className="text-xs text-blue-500/70 dark:text-blue-400/60">
                  {t('version.updateAvailable')}
                </span>
              </div>
            </button>
          </div>
        </>
      )}
    </div>
  );
}
