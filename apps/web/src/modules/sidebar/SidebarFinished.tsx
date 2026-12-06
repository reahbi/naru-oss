import { useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { Check, CheckCheck, ChevronDown, ChevronRight, CircleCheck, CircleSlash, CircleX } from 'lucide-react';

import type { Project, SessionWithProvider } from '@/shared/types';
import { useShortcutLabel } from '@/shared/shortcuts';
import { LLMProviderLogo } from '@/shared/ui';
import { cn } from '@/shared/utils';
import ComputerChip from '@/modules/hub/ComputerChip';
import type { FinishedSession } from '@/modules/sidebar/hooks/useComputerStatus';
import { toFinishedItem, type FinishedItem } from '@/modules/sidebar/utils/finishedItems';
import { formatCompactAge } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import { readFinishedOpen, writeFinishedOpen } from '@/modules/sidebar/utils/sidebarStoredPreferences';
import SessionFlowLineText, { hasSessionFlowLine } from '@/modules/sidebar/SessionFlowLineText';

type SidebarFinishedProps = {
  projects: Project[];
  finished: FinishedSession[];
  currentTime: Date;
  selectedSessionId: string | null;
  onSessionSelect: (session: SessionWithProvider, projectId: string) => void;
  onMarkRead: (sessionId: string) => void;
  t: TFunction;
};

const OUTCOME_ICON = {
  done: <CircleCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />,
  failed: <CircleX className="h-3.5 w-3.5 shrink-0 text-red-500" aria-hidden />,
  aborted: <CircleSlash className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />,
} as const;

/**
 * naru: sessions whose turn ended and which you have not opened since, under
 * "Working now" (newest first, every computer through the hub). Opening one
 * marks it read; so does finishing while you are looking at it.
 */
export default function SidebarFinished({ projects, finished, currentTime, selectedSessionId, onSessionSelect, onMarkRead, t }: SidebarFinishedProps) {
  const [open, setOpen] = useState(() => readFinishedOpen());
  const jumpKeys = useShortcutLabel('nextFinished');

  const items = useMemo<FinishedItem[]>(() => finished.map((row) => toFinishedItem(row, projects)), [finished, projects]);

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

  const toggle = () => {
    setOpen((previous) => {
      writeFinishedOpen(!previous);
      return !previous;
    });
  };

  return (
    <section className="mb-1" data-naru="finished">
      <div className="group/finished flex items-center">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          title={jumpKeys ? t('finished.jumpHint', { defaultValue: 'Open the next one: {{keys}}', keys: jumpKeys }) : undefined}
          className="flex min-w-0 flex-1 items-center gap-1 px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
        >
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          <span className="truncate">{t('finished.title', { defaultValue: 'Finished' })}</span>
          <span className="ml-auto rounded-full bg-primary/10 px-1.5 font-normal normal-case text-primary">{items.length}</span>
        </button>
        {open && (
          <button
            type="button"
            onClick={() => items.forEach(({ row }) => onMarkRead(row.sessionId))}
            className="mr-1 flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            title={t('finished.markAllRead', { defaultValue: 'Mark all as read' })}
            aria-label={t('finished.markAllRead', { defaultValue: 'Mark all as read' })}
            data-naru="finished-read-all"
          >
            <CheckCheck className="h-3 w-3" />
          </button>
        )}
      </div>
      {open && items.map(({ row, project, session }) => {
        const title = row.title || String(session.summary || session.title || session.name || t('workingNow.untitled', { defaultValue: 'New session' }));
        const age = formatCompactAge(row.finishedAt, currentTime);
        const projectName = project?.displayName ?? row.projectPath?.split(/[\\/]/).pop() ?? '';
        // naru (M11, everyday-flow §5.2): the same "where has it got to" line as in the
        // project list, under the title; project, computer and age then sit beside the title.
        const hasLine = hasSessionFlowLine(session.flow, currentTime, t);
        const meta = (
          <>
            <span className={cn('truncate', hasLine && 'max-w-[40%] shrink-0')}>{projectName}</span>
            <ComputerChip name={row.computerName} />
            {age && <time className="ml-auto shrink-0 tabular-nums" dateTime={row.finishedAt}>{age}</time>}
          </>
        );
        return (
          <div
            key={`${row.computerId ?? 'local'}:${row.sessionId}`}
            data-naru-session={row.sessionId}
            className={cn(
              'group/row mx-1 flex w-[calc(100%-0.5rem)] items-center gap-1 rounded-lg hover:bg-accent/60',
              selectedSessionId === row.sessionId && 'bg-accent',
            )}
          >
            <button
              type="button"
              onClick={() => {
                onMarkRead(row.sessionId);
                onSessionSelect(session, project?.projectId ?? '');
              }}
              className={cn('flex min-w-0 flex-1 gap-2 py-1.5 pl-2.5 text-left', hasLine ? 'items-start' : 'items-center')}
              title={row.summary ?? undefined}
            >
              <span className={cn('flex shrink-0 items-center gap-1.5', hasLine && 'mt-px')}>
                {OUTCOME_ICON[row.outcome]}
                <LLMProviderLogo provider={session.__provider} className="h-3.5 w-3.5 shrink-0" />
              </span>
              <span className="min-w-0 flex-1">
                {hasLine ? (
                  <>
                    <span className="flex min-w-0 items-baseline gap-1 text-[11px] text-muted-foreground">
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{title}</span>
                      {meta}
                    </span>
                    <SessionFlowLineText flow={session.flow} workTree={session.workTree} currentTime={currentTime} t={t} />
                  </>
                ) : (
                  <>
                    <span className="block truncate text-xs font-medium text-foreground">{title}</span>
                    <span className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">{meta}</span>
                  </>
                )}
              </span>
              {row.state === 'review' && (
                <span className="shrink-0 rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] text-violet-700 dark:text-violet-300">
                  {t('finished.toReview', { defaultValue: 'To review' })}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => onMarkRead(row.sessionId)}
              className="mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-background hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100 max-md:opacity-60"
              title={t('finished.markRead', { defaultValue: 'Mark as read' })}
              aria-label={t('finished.markRead', { defaultValue: 'Mark as read' })}
            >
              <Check className="h-3 w-3" />
            </button>
          </div>
        );
      })}
    </section>
  );
}
