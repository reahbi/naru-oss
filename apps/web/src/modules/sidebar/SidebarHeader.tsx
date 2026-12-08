import { FolderPlus, Plus, RefreshCw, Search, X, PanelLeftClose } from 'lucide-react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { Button, Input, NaruLogo } from '@/shared/ui';
import { useScenes, useThemeArt } from '@/shared/context/UiStyleContext';
import { NARU_WORDMARK_FONT_FAMILY } from '@/shared/constants';
import type { SidebarSearchMode } from '@/shared/types';
import { useShortcutLabel } from '@/shared/shortcuts';
import { cn } from '@/shared/utils';
import SidebarModeTabs from '@/modules/sidebar/SidebarModeTabs';
import SchedulesButton from '@/modules/schedules/SchedulesButton';
import ComputerSwitcher from '@/modules/sidebar/ComputerSwitcher';


type SidebarHeaderProps = {
  isPWA: boolean;
  isMobile: boolean;
  isLoading: boolean;
  projectsCount: number;
  runningSessionsCount: number;
  archivedSessionsCount: number;
  isArchivedSessionsLoading: boolean;
  searchFilter: string;
  onSearchFilterChange: (value: string) => void;
  onClearSearchFilter: () => void;
  searchMode: SidebarSearchMode;
  onSearchModeChange: (mode: SidebarSearchMode) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  onCreateProject: () => void;
  onCollapseSidebar: () => void;
  onGoHome?: () => void;
  t: TFunction;
};

/**
 * Module-level, not a nested render function, so the wordmark is not remounted on every SidebarHeader render.
 * naru: the wordmark is a button back to the first screen, which otherwise shows only before anything is picked.
 */
function LogoBlock({ t, onGoHome }: { t: TFunction; onGoHome?: () => void }) {
  // The brush wordmark scene (docs/specs/theming.md §2.6): "나루" (ko) / "Naru" (en+) in brush lettering and the character beside it.
  const { i18n } = useTranslation();
  const isSumuk = useScenes().wordmark === 'brush';
  const character = useThemeArt().character;
  const ko = (i18n?.resolvedLanguage ?? i18n?.language ?? 'en').startsWith('ko');
  const homeLabel = t('tooltips.goHome', { defaultValue: 'Back to the first screen' });
  return (
    <h1 className="min-w-0">
      <button
        type="button"
        onClick={onGoHome}
        title={homeLabel}
        aria-label={`${t('app.title')} · ${homeLabel}`}
        data-naru={isSumuk ? 'sumuk-wordmark' : 'wordmark'}
        data-naru-action="go-home"
        className={cn(
          'flex min-w-0 max-w-full rounded-md text-left transition-opacity hover:opacity-70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          isSumuk ? 'items-end gap-1.5' : 'items-center gap-2.5',
        )}
      >
        {isSumuk ? (
          <>
            <span className={cn('font-brush text-foreground', ko ? 'text-[34px] leading-[30px]' : 'text-[29px] leading-[28px] tracking-tight')}>
              {ko ? '나루' : 'Naru'}
            </span>
            {/* The mark is ink on transparent, so it takes the text colour by day and by night; a colour character is shown as drawn. */}
            {character === 'colour'
              ? <span aria-hidden className="naru-brand-picture block h-[32px] w-[40px] flex-shrink-0" data-naru="sumuk-mark" data-mode="colour" />
              : <span aria-hidden className="naru-brand-mark block h-[32px] w-[40px] flex-shrink-0 bg-foreground" data-naru="sumuk-mark" />}
          </>
        ) : (
          <>
            <NaruLogo className="h-7 w-7 flex-shrink-0 rounded-md shadow-sm" />
            <span
              className="truncate text-sm font-bold tracking-tight text-foreground"
              style={{ fontFamily: NARU_WORDMARK_FONT_FAMILY }}
            >
              {t('app.title')}
            </span>
          </>
        )}
      </button>
    </h1>
  );
}

/** Rendered by SidebarContent at the top of the panel for the search box, search-mode tabs, refresh and new-project actions. */
export default function SidebarHeader({
  isPWA,
  isMobile,
  isLoading,
  projectsCount,
  runningSessionsCount,
  archivedSessionsCount,
  isArchivedSessionsLoading,
  searchFilter,
  onSearchFilterChange,
  onClearSearchFilter,
  searchMode,
  onSearchModeChange,
  onRefresh,
  isRefreshing,
  onCreateProject,
  onCollapseSidebar,
  onGoHome,
  t,
}: SidebarHeaderProps) {
  const paletteKeys = useShortcutLabel('commandPalette');
  const showSearchTools = (projectsCount > 0 || runningSessionsCount > 0 || archivedSessionsCount > 0 || isArchivedSessionsLoading) && !isLoading;
  const searchPlaceholder = searchMode === 'conversations'
    ? t('search.conversationsPlaceholder')
    : searchMode === 'archived'
      ? t('search.archivedPlaceholder', 'Search archived sessions...')
      : searchMode === 'running'
        ? t('search.runningPlaceholder', 'Search running sessions...')
        : t('projects.searchPlaceholder');

  return (
    <div className="flex-shrink-0">
      {/* Desktop header */}
      <div
        className="hidden px-3 pb-2 pt-3 md:block"
        style={{}}
      >
        <div className="flex items-center justify-between gap-2">
          <LogoBlock t={t} onGoHome={onGoHome} />

          <div className="flex flex-shrink-0 items-center gap-0.5">
            {/* naru (2026-11-27): in the desktop app, the computer button (the way between computers). */}
            <ComputerSwitcher t={t} compact />
            {/* naru (M11 W6): "예약 n" — every schedule on every computer. */}
            <SchedulesButton />
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 rounded-lg p-0 text-muted-foreground hover:bg-accent/80 hover:text-foreground"
              onClick={onRefresh}
              disabled={isRefreshing}
              title={t('tooltips.refresh')}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  isRefreshing ? 'animate-spin' : ''
                }`}
              />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 rounded-lg p-0 text-muted-foreground hover:bg-accent/80 hover:text-foreground"
              onClick={onCreateProject}
              title={t('tooltips.createProject')}
            >
              <Plus className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 rounded-lg p-0 text-muted-foreground hover:bg-accent/80 hover:text-foreground"
              onClick={onCollapseSidebar}
              title={t('tooltips.hideSidebar')}
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Search bar */}
        {showSearchTools && (
          <div className="mt-2.5 space-y-2">
            {/* Search mode toggle */}
            <SidebarModeTabs
              searchMode={searchMode}
              onSearchModeChange={onSearchModeChange}
              runningSessionsCount={runningSessionsCount}
              t={t}
            />
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/50" />
              <Input
                type="text"
                placeholder={searchPlaceholder}
                value={searchFilter}
                onChange={(event) => onSearchFilterChange(event.target.value)}
                className="nav-search-input h-9 rounded-xl border-0 pl-9 pr-14 text-sm transition-all duration-200 placeholder:text-muted-foreground/40 focus-visible:ring-0 focus-visible:ring-offset-0"
              />
              {searchFilter ? (
                <button
                  onClick={onClearSearchFilter}
                  aria-label={t('tooltips.clearSearch')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-0.5 hover:bg-accent"
                >
                  <X className="h-3 w-3 text-muted-foreground" />
                </button>
              ) : paletteKeys && (
                <kbd
                  aria-hidden
                  title={t('tooltips.openCommandPalette')}
                  className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground md:inline-flex"
                >
                  {paletteKeys}
                </kbd>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Desktop divider */}
      <div className="nav-divider hidden md:block" />

      {/* Mobile header */}
      <div
        className="p-3 pb-2 md:hidden"
        style={isPWA && isMobile ? { paddingTop: '16px' } : {}}
      >
        <div className="flex items-center justify-between">
          <LogoBlock t={t} onGoHome={onGoHome} />

          <div className="flex flex-shrink-0 gap-1.5">
            <button
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted/50 transition-all active:scale-95"
              onClick={onRefresh}
              disabled={isRefreshing}
            >
              <RefreshCw className={`h-4 w-4 text-muted-foreground ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/90 text-primary-foreground transition-all active:scale-95"
              onClick={onCreateProject}
            >
              <FolderPlus className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Mobile search */}
        {showSearchTools && (
          <div className="mt-2.5 space-y-2">
            <SidebarModeTabs
              searchMode={searchMode}
              onSearchModeChange={onSearchModeChange}
              runningSessionsCount={runningSessionsCount}
              t={t}
            />
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/50" />
              <Input
                type="text"
                placeholder={searchPlaceholder}
                value={searchFilter}
                onChange={(event) => onSearchFilterChange(event.target.value)}
                className="nav-search-input h-10 rounded-xl border-0 pl-10 pr-9 text-sm transition-all duration-200 placeholder:text-muted-foreground/40 focus-visible:ring-0 focus-visible:ring-offset-0"
              />
              {searchFilter && (
                <button
                  onClick={onClearSearchFilter}
                  aria-label={t('tooltips.clearSearch')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 hover:bg-accent"
                >
                  <X className="h-3.5 w-3.5 text-muted-foreground" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Mobile divider */}
      <div className="nav-divider md:hidden" />
    </div>
  );
}
