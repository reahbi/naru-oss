// naru (M11 W6, docs/specs/everyday-flow.md §5.4): "예약 n" at the top of the sidebar
// and "예약 n" in the chat header; both open the one panel of every schedule.
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarClock } from 'lucide-react';

import { cn } from '@/shared/utils';
import { countPendingSchedules, groupSchedules } from '@/modules/schedules/scheduleFormat';
import SchedulesPanel from '@/modules/schedules/SchedulesPanel';
import { useSchedules } from '@/modules/schedules/useSchedules';

type SchedulesButtonProps = {
  /** Count only this session's (chat header chip); the sidebar counts every session. */
  sessionId?: string | null;
  className?: string;
};

/**
 * Hidden while there is nothing to show: no pending schedule (or, for the
 * sidebar, no missed one either). A missed one adds an amber dot, so a
 * schedule that did not go is seen without opening the panel.
 */
export default function SchedulesButton({ sessionId, className }: SchedulesButtonProps) {
  const { t } = useTranslation('chat');
  const { rows } = useSchedules();
  const [open, setOpen] = useState(false);
  const scoped = sessionId !== undefined;

  const { count, missedCount } = useMemo(() => {
    const groups = groupSchedules(rows, new Date());
    return {
      count: countPendingSchedules(rows, scoped ? sessionId : undefined),
      missedCount: groups.missed.filter((row) => !scoped || row.sessionId === sessionId).length,
    };
  }, [rows, scoped, sessionId]);

  if (scoped && !sessionId) return null;
  // The sidebar's button stays, since it is the way to make the first schedule.
  if (scoped && count === 0 && !open) return null;

  const label = count === 0
    ? t('schedule.chipEmpty', { defaultValue: 'Scheduled' })
    : t('schedule.chip', { count, defaultValue: 'Scheduled {{count}}' });
  const title = missedCount > 0
    ? t('schedule.chipTitleMissed', { count, missed: missedCount, defaultValue: '{{count}} waiting · {{missed}} not sent' })
    : t('schedule.chipTitle', { count, defaultValue: '{{count}} waiting to be sent' });

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={title}
        aria-label={title}
        data-naru={scoped ? 'session-schedules-chip' : 'sidebar-schedules'}
        data-count={count}
        className={cn(
          'relative inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-accent/80 hover:text-foreground',
          scoped && 'h-6 border border-border/60 bg-muted/40 px-1.5 text-[11px]',
          className,
        )}
      >
        <CalendarClock className={scoped ? 'h-3 w-3' : 'h-3.5 w-3.5'} aria-hidden />
        <span className="tabular-nums">{label}</span>
        {missedCount > 0 && (
          <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden data-naru="schedules-missed-dot" />
        )}
      </button>
      <SchedulesPanel open={open} onOpenChange={setOpen} />
    </>
  );
}
