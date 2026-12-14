import { useMemo, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, Folder, RotateCcw, Trash2 } from 'lucide-react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { LLMProviderLogo } from '@/shared/ui';
import type { ArchivedSessionListItem } from '@/shared/types';
import { formatCompactAge } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import { archiveMonthLabel, groupArchivedSessionsByProject, type ArchivedSessionGroup } from '@/modules/sidebar/utils/archiveGroups';

/**
 * naru: the Archive tab's sessions, one folded group per project.
 *
 * The idle sweep moves every session that has been quiet for two days into the
 * archive, so it holds most of every project's history — over 1,700 sessions on
 * this install. As one list, newest first, an old session of one project sat
 * behind pages of everyone else's. Folded per project, the list is a short index
 * of projects; opening one shows its sessions newest first under month headings.
 * The project row's archive button opens the tab on that project alone.
 */

/** Rows shown when a group opens, and added by each "show more". */
const ROWS_PER_PAGE = 30;

type SidebarArchiveGroupsProps = {
  /** The archived sessions to show, already narrowed by the search box. */
  sessions: ArchivedSessionListItem[];
  /** Projects in the active sidebar list: their groups come first, other folders after. */
  activeProjectIds: ReadonlySet<string>;
  /** The group the project row's archive button opened, shown alone; null shows every group. */
  focusKey: string | null;
  onClearFocus: () => void;
  /** A search is typed: every matching group is open. */
  isFiltering: boolean;
  /** naru: hides the "no matching archived items" line under a focused project when content search below has results or is still running. */
  suppressEmptyFocusMessage?: boolean;
  currentTime: Date;
  onSessionClick: (session: ArchivedSessionListItem) => void;
  onRestoreSession: (sessionId: string) => void;
  onDeleteSession: (session: ArchivedSessionListItem) => void;
  t: TFunction;
};

export default function SidebarArchiveGroups({
  sessions,
  activeProjectIds,
  focusKey,
  onClearFocus,
  isFiltering,
  suppressEmptyFocusMessage = false,
  currentTime,
  onSessionClick,
  onRestoreSession,
  onDeleteSession,
  t,
}: SidebarArchiveGroupsProps) {
  const { i18n } = useTranslation();
  const groups = useMemo(() => groupArchivedSessionsByProject(sessions), [sessions]);
  const [openKeys, setOpenKeys] = useState<ReadonlySet<string>>(new Set());
  const [rowLimits, setRowLimits] = useState<ReadonlyMap<string, number>>(new Map());

  // A new search, or another project in focus, starts every group at one page again.
  const resetKey = `${isFiltering}:${focusKey ?? ''}`;
  const [previousResetKey, setPreviousResetKey] = useState(resetKey);
  if (previousResetKey !== resetKey) {
    setPreviousResetKey(resetKey);
    setRowLimits(new Map());
  }

  const focusedGroup = focusKey ? groups.find((group) => group.key === focusKey) ?? null : null;
  const projectGroups = groups.filter((group) => group.projectId && activeProjectIds.has(group.projectId));
  const folderGroups = groups.filter((group) => !(group.projectId && activeProjectIds.has(group.projectId)));

  const toggle = (key: string) => {
    setOpenKeys((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderGroup = (group: ArchivedSessionGroup, forcedOpen: boolean) => {
    const isOpen = forcedOpen || isFiltering || openKeys.has(group.key);
    const limit = rowLimits.get(group.key) ?? ROWS_PER_PAGE;
    const shown = group.sessions.slice(0, limit);
    const hidden = group.sessions.length - shown.length;
    let previousMonth = '';

    return (
      <section
        key={group.key}
        data-naru-archive-group={group.key}
        className="group/archive overflow-hidden rounded-xl border border-border/70 bg-card/45 shadow-[0_1px_0_hsl(var(--border)/0.2)] transition-colors hover:border-border"
      >
        <button
          type="button"
          className="flex w-full items-center gap-2.5 px-2.5 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          aria-expanded={isOpen}
          disabled={forcedOpen}
          onClick={() => toggle(group.key)}
        >
          <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/45 text-muted-foreground">
            <Folder className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <h3 className="truncate text-[13px] font-medium text-foreground">
                {group.projectDisplayName}
              </h3>
              {group.computerName && (
                <span className="flex-shrink-0 rounded bg-muted px-1 py-0.5 text-[9px] text-muted-foreground">
                  {group.computerName}
                </span>
              )}
              <span className="flex-shrink-0 rounded-md bg-muted/60 px-1.5 py-0.5 text-[9px] tabular-nums text-muted-foreground">
                {group.sessions.length}
              </span>
            </div>
            {group.projectPath && (
              <p className="mt-0.5 truncate text-[11px] text-muted-foreground/70" title={group.projectPath}>
                {group.projectPath}
              </p>
            )}
          </div>
          {!forcedOpen && (isOpen
            ? <ChevronDown className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
            : <ChevronRight className="h-4 w-4 flex-shrink-0 text-muted-foreground" />)}
        </button>
        {isOpen && (
          <div className="border-t border-border/45 bg-muted/[0.08]">
            {shown.map((session) => {
              const month = archiveMonthLabel(session.lastActivity, currentTime, i18n.language);
              const showMonth = month !== '' && month !== previousMonth;
              previousMonth = month || previousMonth;

              return (
                <div key={session.sessionId}>
                  {showMonth && (
                    <div className="border-b border-border/35 px-2.5 pb-1 pt-2 text-[11px] font-medium text-muted-foreground" data-naru-archive-month>
                      {month}
                    </div>
                  )}
                  <div className="group/session flex items-center gap-1 border-b border-border/35 px-2.5 py-2 hover:bg-accent/35">
                    <button
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => onSessionClick(session)}
                    >
                      <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md bg-background/70">
                        <LLMProviderLogo provider={session.provider} className="h-3.5 w-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs text-foreground">{session.sessionTitle}</p>
                        <div className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground/70">
                          <span className="uppercase tracking-wide">{session.provider}</span>
                          {session.lastActivity && (
                            <>
                              <span aria-hidden>·</span>
                              <span className="tabular-nums">{formatCompactAge(session.lastActivity, currentTime)}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                    <div className="flex flex-shrink-0 items-center gap-0.5">
                      <button
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-emerald-500/10 hover:text-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 dark:hover:text-emerald-300"
                        onClick={() => onRestoreSession(session.sessionId)}
                        title={t('archived.restore', 'Restore session')}
                        aria-label={`${t('archived.restore', 'Restore session')}: ${session.sessionTitle}`}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                      <button
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground/60 transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/40"
                        onClick={() => onDeleteSession(session)}
                        title={t('archived.deletePermanently', 'Delete permanently')}
                        aria-label={`${t('archived.deletePermanently', 'Delete permanently')}: ${session.sessionTitle}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {hidden > 0 && (
              <button
                type="button"
                className="w-full px-3 py-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => setRowLimits((previous) => new Map(previous).set(group.key, limit + ROWS_PER_PAGE))}
              >
                {t('archived.showMore', 'Show {{count}} more', { count: Math.min(ROWS_PER_PAGE, hidden) })}
              </button>
            )}
          </div>
        )}
      </section>
    );
  };

  const backButton = isFiltering ? (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-2 py-1.5">
      <span className="truncate text-[11px] text-muted-foreground">
        {t('archived.searchingInProject', 'Searching in this project only')}
      </span>
      <button
        type="button"
        className="flex flex-shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onClearFocus}
        data-naru-archive-all
      >
        <ArrowLeft className="h-3 w-3" />
        {t('archived.searchAllArchive', 'Search all archive')}
      </button>
    </div>
  ) : (
    <button
      type="button"
      className="flex h-7 items-center gap-1.5 rounded-lg px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={onClearFocus}
      data-naru-archive-all
    >
      <ArrowLeft className="h-3.5 w-3.5" />
      {t('archived.allProjects', 'All projects')}
    </button>
  );

  if (focusKey) {
    return (
      <>
        {backButton}
        {focusedGroup ? renderGroup(focusedGroup, true) : suppressEmptyFocusMessage ? null : (
          <p className="px-1 py-2 text-xs text-muted-foreground">
            {isFiltering
              ? t('archived.noMatchingSessions', 'No matching archived items')
              : t('archived.emptyTitle', 'No archived items')}
          </p>
        )}
      </>
    );
  }

  return (
    <>
      {projectGroups.map((group) => renderGroup(group, false))}
      {folderGroups.length > 0 && (
        <>
          {projectGroups.length > 0 && (
            <div className="px-1 pt-2 text-[11px] font-medium text-muted-foreground" data-naru-archive-folders>
              {t('archived.otherFolders', 'Other folders')}
            </div>
          )}
          {folderGroups.map((group) => renderGroup(group, false))}
        </>
      )}
    </>
  );
}
