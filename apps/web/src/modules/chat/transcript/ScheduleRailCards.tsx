// naru: the session's schedules as cards in the right-hand panel beside the
// chat, so a long list no longer stacks over the transcript above the input.
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Clock, Repeat } from 'lucide-react';

import type { ScheduledMessage } from '@/shared/types';
import { cn } from '@/shared/utils';
import {
  formatRepeatLabel,
  formatScheduleReason,
  formatScheduleWhen,
  scheduleBody,
  scheduleTitle,
} from '@/modules/schedules/scheduleFormat';
import { ScheduleCreatorMark } from '@/modules/schedules/SchedulesPanel';

/** Waiting ones soonest first, then the ones that did not go. */
export function orderScheduleCards(rows: ScheduledMessage[]): ScheduledMessage[] {
  const rank = (row: ScheduledMessage) => (row.status === 'pending' ? 0 : 1);
  return [...rows].sort((a, b) => rank(a) - rank(b) || a.scheduledFor.localeCompare(b.scheduledFor));
}

/** True when a card needs a look: not sent, failed, or its last slot was skipped. */
export function scheduleNeedsLook(row: ScheduledMessage): boolean {
  return row.status === 'failed' || row.status === 'missed' || Boolean(row.missedAt) || Boolean(row.failureReason);
}

export function ScheduleStatusIcon({ row, className }: { row: ScheduledMessage; className?: string }) {
  const repeating = Boolean(row.repeat || row.repeatEveryMinutes);
  if (row.status === 'failed') return <AlertTriangle className={cn('h-3.5 w-3.5 flex-shrink-0 text-red-500', className)} />;
  if (row.status === 'missed') return <AlertTriangle className={cn('h-3.5 w-3.5 flex-shrink-0 text-amber-500', className)} />;
  if (repeating) return <Repeat className={cn('h-3.5 w-3.5 flex-shrink-0 text-muted-foreground', className)} />;
  return <Clock className={cn('h-3.5 w-3.5 flex-shrink-0 text-muted-foreground', className)} />;
}

type ScheduleRailCardProps = {
  row: ScheduledMessage;
  now: Date;
  open: boolean;
  onToggle: () => void;
  onCancel: (id: string) => void;
};

/**
 * Two lines: when it goes (and how it repeats), then its short name. A skip
 * or a send that did not go adds an amber line. Opening it shows the request
 * Claude will get and the cancel button.
 */
export const ScheduleRailCard = memo(({ row, now, open, onToggle, onCancel }: ScheduleRailCardProps) => {
  const { t, i18n } = useTranslation('chat');
  const rule = formatRepeatLabel(row, t);
  const isFailed = row.status === 'failed';
  const isMissed = row.status === 'missed';
  const when = formatScheduleWhen(isMissed ? (row.missedAt ?? row.scheduledFor) : row.scheduledFor, now, i18n.language, t);
  const whenLine = isMissed
    ? t('schedule.missedLine', { when, defaultValue: 'Not sent {{when}} · the computer was off' })
    : isFailed
      ? t('schedule.failed', { reason: row.failureReason ?? '' })
      : rule
        ? t('schedule.repeatingRule', { rule, when, defaultValue: '{{rule}} — next {{when}}' })
        : when;
  const warnings: string[] = [];
  if (!isFailed && !isMissed && row.missedAt) {
    warnings.push(t('schedule.missedLast', {
      when: formatScheduleWhen(row.missedAt, now, i18n.language, t),
      defaultValue: 'Missed {{when}} — the computer was off',
    }));
  }
  if (!isFailed && row.failureReason) {
    warnings.push(formatScheduleReason(row.failureReason, i18n.language, t));
  }
  const cancelLabel = isFailed || isMissed
    ? t('schedule.dismissMissed', { defaultValue: 'Dismiss' })
    : rule ? t('schedule.stopRepeating') : t('schedule.cancel');
  const title = scheduleTitle(row);

  return (
    <div
      data-naru="schedule-rail-card"
      data-status={row.status}
      role="button"
      tabIndex={0}
      aria-expanded={open}
      onClick={onToggle}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onToggle();
        }
      }}
      className={cn(
        'cursor-pointer rounded-md border bg-card px-2.5 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        isFailed
          ? 'border-red-500/40'
          : open ? 'border-primary/50' : 'border-border/60 hover:border-primary/40',
        isMissed && !open && 'opacity-70',
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <ScheduleStatusIcon row={row} />
        <span className="min-w-0 flex-1 truncate text-[11px] tabular-nums text-muted-foreground" title={whenLine}>{whenLine}</span>
        <ScheduleCreatorMark message={row} />
      </div>
      <div className="mt-0.5 truncate pl-5 font-medium text-foreground" title={title} data-naru="schedule-rail-title">
        {title}
      </div>
      {warnings.map((warning) => (
        <div key={warning} className="mt-0.5 truncate pl-5 text-[11px] text-amber-600 dark:text-amber-400" title={warning}>
          {warning}
        </div>
      ))}

      {open && (
        <div className="mt-2 flex flex-col gap-1.5 border-t border-dashed border-border/70 pl-5 pt-2">
          <p className="line-clamp-6 whitespace-pre-wrap break-words text-[11px] text-muted-foreground" title={row.content}>
            {scheduleBody(row)}
          </p>
          <div className="flex gap-1.5 pt-0.5">
            <button
              type="button"
              data-naru="schedule-rail-cancel"
              onClick={(event) => { event.stopPropagation(); onCancel(row.id); }}
              className="rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-red-600 hover:bg-muted dark:text-red-400"
            >
              {cancelLabel}
            </button>
          </div>
        </div>
      )}
    </div>
  );
});
ScheduleRailCard.displayName = 'ScheduleRailCard';
