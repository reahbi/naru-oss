import { useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { Activity, ChevronDown, ChevronRight } from 'lucide-react';

import type { Project, SessionWithProvider } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';
import { cn } from '@/shared/utils';
import ComputerChip from '@/modules/hub/ComputerChip';
import type { ComputerStatus } from '@/modules/sidebar/hooks/useComputerStatus';
import { getSessionProvider } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import { readWorkingNowOpen, writeWorkingNowOpen } from '@/modules/sidebar/utils/sidebarStoredPreferences';
import SessionFlowLineText, { hasSessionFlowLine } from '@/modules/sidebar/SessionFlowLineText';

type SidebarWorkingNowProps = {
  projects: Project[];
  activeSessions: ReadonlySet<string>;
  backgroundSessionIds?: ReadonlySet<string>;
  status: ComputerStatus;
  selectedSessionId: string | null;
  /** The clock the flow line's schedule times are read against. */
  currentTime: Date;
  onSessionSelect: (session: SessionWithProvider, projectId: string) => void;
  /**
   * naru (2026-11-27, project rail): one line per session — title, project and
   * computer — with the "where has it got to" line only in the tooltip, so the
   * pinned area stays short and never repeats what you just typed.
   */
  compact?: boolean;
  t: TFunction;
};

type WorkingItem = { session: SessionWithProvider; project: Project; awaitingApproval: boolean; backgroundOnly: boolean };

/**
 * naru (M3, docs/specs/multi-machine.md §4): the stock "Running now" list
 * raised to a fixed group at the top of the projects view, plus sessions
 * waiting for an approval or an answer. Hidden when nothing is going on.
 * The heading is a one-line section label (like the project sections) so the
 * list keeps the height.
 */
export default function SidebarWorkingNow({ projects, activeSessions, backgroundSessionIds, status, selectedSessionId, currentTime, onSessionSelect, compact = false, t }: SidebarWorkingNowProps) {
  const [open, setOpen] = useState(() => readWorkingNowOpen());
  const items = useMemo<WorkingItem[]>(() => {
    const awaiting = new Set(status.sessionsAwaitingApproval);
    const background = new Set([
      ...(backgroundSessionIds ?? []),
      ...(status.sessionsBackground ?? []),
    ]);
    const wanted = new Set([...activeSessions, ...status.sessionsRunning, ...awaiting]);
    if (wanted.size === 0) return [];
    const found: WorkingItem[] = [];
    for (const project of projects) {
      for (const session of project.sessions ?? []) {
        const id = String(session.id);
        if (wanted.has(id)) {
          const isInFlightTurn = activeSessions.has(id) && !(backgroundSessionIds?.has(id) ?? false);
          found.push({
            session: { ...session, __provider: getSessionProvider(session) } as SessionWithProvider,
            project,
            awaitingApproval: awaiting.has(id),
            backgroundOnly: !awaiting.has(id) && !isInFlightTurn && background.has(id),
          });
        }
      }
    }
    // Waiting on the user first, then the rest as they come.
    return found.sort((a, b) => Number(b.awaitingApproval) - Number(a.awaitingApproval));
  }, [activeSessions, backgroundSessionIds, projects, status.sessionsAwaitingApproval, status.sessionsBackground, status.sessionsRunning]);

  if (items.length === 0) {
    return null;
  }

  return (
    <section className="mb-1" data-naru="working-now">
      {/* Foldable like "Finished": the count stays visible when it is closed, so
          the list can be put away without losing the fact that work is running. */}
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          writeWorkingNowOpen(next);
        }}
        aria-expanded={open}
        data-naru="working-now-toggle"
        className="flex w-full items-center gap-1.5 px-2 pb-1 pt-1 font-heading text-[11px] font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <Activity className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
        <span className="truncate">{t('workingNow.title', { defaultValue: 'Working now' })}</span>
        <span className="ml-auto rounded-full bg-emerald-500/10 px-1.5 font-normal normal-case text-emerald-700 dark:text-emerald-300">{items.length}</span>
      </button>
      {open && items.map(({ session, project, awaitingApproval, backgroundOnly }) => {
        const title = String(session.summary || session.title || session.name || t('workingNow.untitled', { defaultValue: 'New session' }));
        const backgroundLabel = t('tooltips.backgroundWorkIndicator', { defaultValue: 'Background work running' });
        if (compact) {
          const line = (session.flow as { line?: string | null } | undefined)?.line;
          const compactTitle = backgroundOnly
            ? (line ? `${backgroundLabel} — ${line}` : `${title} · ${backgroundLabel}`)
            : (line ?? title);
          return (
            <button
              key={`${project.projectId}:${session.id}`}
              type="button"
              data-naru-session={String(session.id)}
              onClick={() => onSessionSelect(session, project.projectId)}
              title={compactTitle}
              className={cn(
                'mx-1 flex w-[calc(100%-0.5rem)] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-accent/60',
                selectedSessionId === String(session.id) && 'bg-accent',
              )}
            >
              <span className="flex shrink-0 items-center gap-1.5">
                <span className="flex w-3.5 shrink-0 items-center justify-center" aria-hidden>
                  <span
                    className={cn(
                      'h-2 w-2 rounded-full',
                      awaitingApproval
                        ? 'bg-amber-500'
                        : backgroundOnly
                          ? 'animate-pulse bg-purple-500 dark:bg-purple-400'
                          : 'naru-running-dot animate-pulse bg-emerald-500',
                    )}
                  />
                </span>
                <LLMProviderLogo provider={session.__provider} className="h-3.5 w-3.5 shrink-0" />
              </span>
              <span className="min-w-0 flex-1 truncate text-xs text-foreground">{title}</span>
              {awaitingApproval && (
                <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                  {t('workingNow.needsYou', { defaultValue: 'Needs you' })}
                </span>
              )}
              <span className="flex min-w-0 max-w-[45%] shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                <span className="truncate">{project.displayName}</span>
                <ComputerChip name={project.computerName} />
              </span>
            </button>
          );
        }
        // naru (M11, everyday-flow §5.2): the same "where has it got to" line as in the
        // project list, under the title; the project name then moves up beside the title.
        const hasLine = hasSessionFlowLine(session.flow, currentTime, t);
        return (
          <button
            key={`${project.projectId}:${session.id}`}
            type="button"
            data-naru-session={String(session.id)}
            onClick={() => onSessionSelect(session, project.projectId)}
            title={backgroundOnly ? backgroundLabel : undefined}
            className={cn(
              'mx-1 flex w-[calc(100%-0.5rem)] items-start gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-accent/60',
              selectedSessionId === String(session.id) && 'bg-accent',
            )}
          >
            <span className="mt-0.5 flex shrink-0 items-center gap-1.5">
              <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center" aria-hidden>
                <span
                  className={cn(
                    'h-2 w-2 rounded-full',
                    awaitingApproval
                      ? 'bg-amber-500'
                      : backgroundOnly
                        ? 'animate-pulse bg-purple-500 dark:bg-purple-400'
                        : 'naru-running-dot animate-pulse bg-emerald-500',
                  )}
                />
              </span>
              <LLMProviderLogo provider={session.__provider} className="h-3.5 w-3.5 shrink-0" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-baseline gap-1.5">
                <span className="min-w-0 flex-1 truncate text-xs text-foreground">{title}</span>
                {hasLine && <span className="max-w-[45%] shrink-0 truncate text-[11px] text-muted-foreground">{project.displayName}</span>}
                {/* naru (project rail): another computer's work says which computer. */}
                {hasLine && <ComputerChip name={project.computerName} />}
              </span>
              {hasLine
                ? <SessionFlowLineText flow={session.flow} workTree={session.workTree} currentTime={currentTime} t={t} />
                : (
                  <span className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
                    <span className="truncate">{project.displayName}</span>
                    <ComputerChip name={project.computerName} />
                  </span>
                )}
            </span>
            {awaitingApproval && (
              <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                {t('workingNow.needsYou', { defaultValue: 'Needs you' })}
              </span>
            )}
          </button>
        );
      })}
    </section>
  );
}
