import { useTranslation } from 'react-i18next';
import { AlertTriangle, Clock, Repeat, X } from 'lucide-react';

import type { ScheduledMessage } from '@/shared/types';
import { cn } from '@/shared/utils';
import { formatRepeatLabel, formatScheduleReason, formatScheduleWhen, scheduleCreator, scheduleTitle, sessionListRows } from '@/modules/schedules/scheduleFormat';
import { ScheduleCreatorMark } from '@/modules/schedules/SchedulesPanel';

type ScheduledMessageListProps = {
  scheduledMessages: ScheduledMessage[];
  onCancel: (id: string) => void;
  /** Injected by tests; the clock the "내일 오전 8:00" words are relative to. */
  now?: Date;
};

/**
 * Rendered by ChatComposer above the input, so a message waiting to be sent is
 * visible in the session it will be sent to — and can be called off.
 *
 * Failed ones are shown too: a message that did not go is exactly the thing a
 * user needs to know about, and the server records why. Dismissing one goes
 * through the same cancel endpoint, so it stays gone across reloads.
 *
 * naru (M11 W6): missed ones from the last week are listed dimmed ("못 보냄 ·
 * 컴퓨터가 꺼져 있었어요"), and the ones Claude set carry a small "Claude".
 */
export function ScheduledMessageList({ scheduledMessages, onCancel, now: nowProp }: ScheduledMessageListProps) {
  const { t, i18n } = useTranslation('chat');
  const now = nowProp ?? new Date();
  const visible = sessionListRows(scheduledMessages, now);

  if (visible.length === 0) {
    return null;
  }

  return (
    <div className="mx-auto mb-2 flex max-h-44 max-w-[var(--naru-chat-width)] flex-col gap-1.5 overflow-y-auto" data-naru="session-schedules">
      {visible.map((message) => {
        const isFailed = message.status === 'failed';
        const isMissed = message.status === 'missed';
        const rule = formatRepeatLabel(message, t);
        const isRepeating = Boolean(rule);
        const when = formatScheduleWhen(isMissed ? (message.missedAt ?? message.scheduledFor) : message.scheduledFor, now, i18n.language, t);
        const cancelLabel = isFailed
          ? t('schedule.dismiss')
          : isMissed
            ? t('schedule.dismissMissed', { defaultValue: 'Dismiss' })
            : isRepeating ? t('schedule.stopRepeating') : t('schedule.cancel');

        return (
          <div
            key={message.id}
            data-naru="session-schedule-row"
            data-status={message.status}
            data-creator={scheduleCreator(message)}
            className={cn(
              'flex items-start gap-2 rounded-xl border px-3 py-2 text-xs',
              isFailed
                ? 'border-red-500/30 bg-red-500/10'
                : 'border-border/60 bg-muted/40',
              isMissed && 'opacity-60',
            )}
          >
            {isFailed ? (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
            ) : isMissed ? (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
            ) : isRepeating ? (
              <Repeat className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0 flex-1">
              <p className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="min-w-0 truncate">
                  {isFailed
                    ? t('schedule.failed', { reason: message.failureReason ?? '' })
                    : isMissed
                      ? t('schedule.missedLine', { when, defaultValue: 'Not sent {{when}} · the computer was off' })
                      : isRepeating
                        ? t('schedule.repeatingRule', { rule, when, defaultValue: '{{rule}} — next {{when}}' })
                        : t('schedule.pending', { when })}
                </span>
                {scheduleCreator(message) === 'claude' && <ScheduleCreatorMark message={message} />}
              </p>
              {isRepeating && !isFailed && !isMissed && message.missedAt && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400">
                  {t('schedule.missedLast', {
                    when: formatScheduleWhen(message.missedAt, now, i18n.language, t),
                    defaultValue: 'Missed {{when}} — the computer was off',
                  })}
                </p>
              )}
              {isRepeating && !isFailed && message.failureReason && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400">
                  {formatScheduleReason(message.failureReason, i18n.language, t)}
                </p>
              )}
              <p className="mt-0.5 truncate text-foreground" title={message.content}>{scheduleTitle(message)}</p>
            </div>
            <button
              type="button"
              onClick={() => onCancel(message.id)}
              title={cancelLabel}
              aria-label={cancelLabel}
              className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
