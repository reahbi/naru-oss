import { useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { CheckCheck, ChevronDown, ChevronRight, CircleCheck, CircleSlash, CircleX, Eye, Flag } from 'lucide-react';

import type { Project, SessionWithProvider } from '@/shared/types';
import { useShortcutLabel } from '@/shared/shortcuts';
import { LLMProviderLogo } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { useWatchingSessions } from '@/shared/context/SessionProtectionContext';
import ComputerChip from '@/modules/hub/ComputerChip';
import type { FinishedSession } from '@/modules/sidebar/hooks/useComputerStatus';
import { recentDoneItems } from '@/modules/sidebar/utils/projectRail';
import { formatCompactAge } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import { readFinishedOpen, writeFinishedOpen } from '@/modules/sidebar/utils/sidebarStoredPreferences';

type SidebarRecentDoneProps = {
  projects: Project[];
  finished: FinishedSession[];
  /** Sessions working or waiting on the user: they are under "Working now". */
  busySessionIds: ReadonlySet<string>;
  currentTime: Date;
  selectedSessionId: string | null;
  onSessionSelect: (session: SessionWithProvider, projectId: string) => void;
  onMarkRead: (sessionId: string) => void;
  t: TFunction;
};

const OUTCOME_ICON = {
  done: CircleCheck,
  failed: CircleX,
  aborted: CircleSlash,
} as const;

/**
 * naru (2026-11-27, project rail): "Recently finished" under "Working now" —
 * the last five sessions whose turn ended today, read or not. Unread ones are
 * bold; opening one leaves it here, faded, so it can be found again after
 * doing something else. Replaces "Finished" (unread only) next to the rail.
 */
export default function SidebarRecentDone({
  projects,
  finished,
  busySessionIds,
  currentTime,
  selectedSessionId,
  onSessionSelect,
  onMarkRead,
  t,
}: SidebarRecentDoneProps) {
  const [open, setOpen] = useState(() => readFinishedOpen());
  const jumpKeys = useShortcutLabel('nextFinished');
  // naru (2026-12-16): finished, but a watch is still armed (the artifact comment watch, a Monitor).
  const watchingSessions = useWatchingSessions();

  // Recomputed with the sidebar's clock (once a minute) so the day window moves.
  const items = useMemo(
    () => recentDoneItems({ projects, finishedUnread: finished, busyIds: busySessionIds, now: currentTime }),
    [busySessionIds, currentTime, finished, projects],
  );
  const unread = items.filter((item) => item.unread);

  // The session on screen finished (or was opened) while the tab is visible: that is read.
  useEffect(() => {
    if (!selectedSessionId || !finished.some((row) => row.sessionId === selectedSessionId)) return undefined;
    const markIfVisible = () => {
      if (document.visibilityState === 'visible') onMarkRead(selectedSessionId);
    };
    markIfVisible();
    document.addEventListener('visibilitychange', markIfVisible);
    return () => document.removeEventListener('visibilitychange', markIfVisible);
  }, [finished, onMarkRead, selectedSessionId]);

  if (items.length === 0) {
    return null;
  }

  return (
    <section className="mb-1" data-naru="recent-done">
      <div className="flex items-center">
        <button
          type="button"
          onClick={() => {
            const next = !open;
            setOpen(next);
            writeFinishedOpen(next);
          }}
          aria-expanded={open}
          title={jumpKeys ? t('finished.jumpHint', { defaultValue: 'Open the next one: {{keys}}', keys: jumpKeys }) : undefined}
          className="flex min-w-0 flex-1 items-center gap-1.5 px-2 pb-1 pt-1 font-heading text-[11px] font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
        >
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          <CircleCheck className="h-3 w-3" />
          <span className="truncate">{t('recentDone.title', { defaultValue: 'Recently finished' })}</span>
          {unread.length > 0 && (
            <span className="ml-auto rounded-full bg-primary/10 px-1.5 font-normal normal-case text-primary">
              {t('recentDone.new', { count: unread.length, defaultValue: '{{count}} new' })}
            </span>
          )}
        </button>
        {open && unread.length > 0 && (
          <button
            type="button"
            onClick={() => unread.forEach((item) => onMarkRead(item.sessionId))}
            className="mr-1 flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            title={t('finished.markAllRead', { defaultValue: 'Mark all as read' })}
            aria-label={t('finished.markAllRead', { defaultValue: 'Mark all as read' })}
            data-naru="recent-done-read-all"
          >
            <CheckCheck className="h-3 w-3" />
          </button>
        )}
      </div>
      {open && items.map((item) => {
        const { session, project } = item;
        const title = String(session.summary || session.title || session.name || item.row?.title || t('workingNow.untitled', { defaultValue: 'New session' }));
        const projectName = project?.displayName ?? item.row?.projectPath?.split(/[\\/]/).pop() ?? '';
        const decide = (session.flow as { lineKind?: string } | undefined)?.lineKind === 'decide';
        const Icon = decide ? Flag : OUTCOME_ICON[item.outcome];
        const age = formatCompactAge(item.finishedAt, currentTime);
        const tooltip = item.row?.summary
          ?? (session.flow as { line?: string | null } | undefined)?.line
          ?? title;
        return (
          <button
            key={`${project?.computerId ?? 'local'}:${item.sessionId}`}
            type="button"
            data-naru-session={item.sessionId}
            data-naru-recent-unread={item.unread ? 'true' : undefined}
            onClick={() => {
              if (item.unread) onMarkRead(item.sessionId);
              onSessionSelect(session, project?.projectId ?? '');
            }}
            title={tooltip ?? undefined}
            className={cn(
              'mx-1 flex w-[calc(100%-0.5rem)] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-accent/60',
              selectedSessionId === item.sessionId && 'bg-accent',
              !item.unread && selectedSessionId !== item.sessionId && 'opacity-60 hover:opacity-100',
            )}
          >
            <span className="flex shrink-0 items-center gap-1.5">
              <Icon
                className={cn(
                  'h-3.5 w-3.5 shrink-0',
                  decide
                    ? 'text-orange-600 dark:text-orange-400'
                    : item.outcome === 'failed'
                      ? 'text-red-500'
                      : item.unread && item.outcome === 'done'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-muted-foreground',
                )}
                aria-hidden
              />
              <LLMProviderLogo provider={session.__provider} className="h-3.5 w-3.5 shrink-0" />
            </span>
            <span className={cn('min-w-0 flex-1 truncate text-xs text-foreground', item.unread && 'font-semibold')}>{title}</span>
            <span className="flex min-w-0 max-w-[45%] shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
              <span className="truncate">{projectName}</span>
              {watchingSessions.has(item.sessionId) && (
                <span
                  className="flex shrink-0 items-center"
                  data-naru="recent-done-watching"
                  title={t('recentDone.watching', { defaultValue: 'Still watching' })}
                  aria-label={t('recentDone.watching', { defaultValue: 'Still watching' })}
                >
                  <Eye className="h-3 w-3 text-muted-foreground/70" aria-hidden />
                </span>
              )}
              <ComputerChip name={item.computerName} />
              {age && <time className="shrink-0 tabular-nums" dateTime={item.finishedAt}>{age}</time>}
            </span>
          </button>
        );
      })}
    </section>
  );
}
