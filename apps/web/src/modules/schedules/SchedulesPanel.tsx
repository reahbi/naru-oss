// naru (M11 W6, docs/specs/everyday-flow.md §5.4): every schedule on every computer —
// "대기" and "못 보냄(최근 7일)" — opened from the sidebar's "예약 n" or the chat header chip.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Bot, Clock, GitBranch, History, Play, Plus, Repeat, User, X } from 'lucide-react';

import { api } from '@/shared/api';
import type { ScheduledMessage, ScheduledMessageRun } from '@/shared/types';
import { Button, Dialog, DialogContent, DialogTitle } from '@/shared/ui';
import { cn } from '@/shared/utils';
import ComputerChip from '@/modules/hub/ComputerChip';
import {
  formatRepeatLabel,
  formatScheduleWhen,
  groupSchedules,
  scheduleCreator,
  scheduleCreatorAiName,
  scheduleTitle,
} from '@/modules/schedules/scheduleFormat';
import { announceSchedulesChanged, refreshAllSchedules } from '@/modules/schedules/schedulesStore';
import ScheduleForm from '@/modules/schedules/ScheduleForm';
import { choiceLabel, scheduleModelOf, useProviderCatalogs, type ModelCatalogs } from '@/modules/schedules/scheduleModels';
import { useSchedules } from '@/modules/schedules/useSchedules';

type SchedulesPanelProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** "나" or the AI that set it ("Claude", "Codex", "Gemini"), as a small mark on the row. */
export function ScheduleCreatorMark({ message, className }: { message: Pick<ScheduledMessage, 'createdBy' | 'provider'>; className?: string }) {
  const { t } = useTranslation('chat');
  const creator = scheduleCreator(message);
  // codex-parity G14: `createdBy: 'claude'` means "an AI" — naru's schedule tool is the same for
  // all three; the AI is the one of the conversation the schedule goes to.
  const ai = scheduleCreatorAiName(message.provider);
  const label = creator === 'claude'
    ? ai
    : t('schedule.by.user', { defaultValue: 'Me' });
  const Icon = creator === 'claude' ? Bot : User;
  return (
    <span
      data-naru="schedule-creator"
      data-creator={creator}
      title={creator === 'claude'
        ? t('schedule.by.aiTitle', { ai, defaultValue: 'Set by {{ai}}' })
        : t('schedule.by.userTitle', { defaultValue: 'Set by you' })}
      className={cn(
        'inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-px text-[10px] leading-none',
        creator === 'claude' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
        className,
      )}
    >
      <Icon className="h-2.5 w-2.5" aria-hidden />
      {label}
    </span>
  );
}

function ScheduleRow({ message, now, onOpen, onOpenSessionId, onEdit, catalogs }: { message: ScheduledMessage; now: Date; onOpen: (message: ScheduledMessage) => void; onOpenSessionId: (sessionId: string) => void; onEdit: (message: ScheduledMessage) => void; catalogs: ModelCatalogs }) {
  const { t, i18n } = useTranslation('chat');
  // naru (2026-12-10, §5.4.1): the model it runs on, when one is set for it (else the conversation's).
  const model = scheduleModelOf(message.options, message.provider);
  const [busy, setBusy] = useState(false);
  const [runNowFeedback, setRunNowFeedback] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [runs, setRuns] = useState<ScheduledMessageRun[] | null>(null);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const isMissed = message.status === 'missed';
  const when = formatScheduleWhen(isMissed ? (message.missedAt ?? message.scheduledFor) : message.scheduledFor, now, i18n.language, t);
  const rule = formatRepeatLabel(message, t);
  // A repeat that missed its last slot stays pending (it moved on) but says so.
  const missedLast = !isMissed && message.missedAt
    ? formatScheduleWhen(message.missedAt, now, i18n.language, t)
    : null;
  const sessionTitle = message.sessionTitle || t('schedule.untitledSession', { defaultValue: 'Untitled session' });
  const cancelLabel = isMissed
    ? t('schedule.dismissMissed', { defaultValue: 'Dismiss' })
    : t('schedule.cancelShort', { defaultValue: 'Cancel' });

  const paused = Boolean(message.pausedAt);
  const canPause = message.status === 'pending' && Boolean(rule);
  const actionClass = 'shrink-0 rounded-md border border-border/60 px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50';

  const togglePause = async () => {
    setBusy(true);
    try {
      await api.scheduledMessages.setPaused(message.id, !paused);
    } catch (error) {
      console.error('Failed to pause a schedule:', error);
    }
    announceSchedulesChanged();
    setBusy(false);
  };

  const runNow = async () => {
    setBusy(true);
    setRunNowFeedback(null);
    try {
      const response = await api.scheduledMessages.runNow(message.id);
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string; code?: string } | null;
        setRunNowFeedback(
          body?.code === 'SCHEDULE_SESSION_BUSY'
            ? t('schedule.runNowBusy', { defaultValue: 'The chat is currently busy.' })
            : (body?.error || t('schedule.runNowFailed', { defaultValue: 'Could not run right now.' })),
        );
      } else {
        setRunNowFeedback(t('schedule.runNowStarted', { defaultValue: 'Started now.' }));
        if (historyOpen) void loadRuns();
      }
    } catch (error) {
      console.error('Failed to run schedule now:', error);
      setRunNowFeedback(t('schedule.runNowFailed', { defaultValue: 'Could not run right now.' }));
    }
    announceSchedulesChanged();
    setBusy(false);
  };

  const loadRuns = async () => {
    setLoadingRuns(true);
    try {
      const response = await api.scheduledMessages.runs(message.id, 15);
      if (response.ok) {
        const body = await response.json() as { data?: ScheduledMessageRun[] };
        setRuns(Array.isArray(body?.data) ? body.data : []);
      }
    } catch (error) {
      console.error('Failed to load schedule runs:', error);
    } finally {
      setLoadingRuns(false);
    }
  };

  const toggleHistory = () => {
    const next = !historyOpen;
    setHistoryOpen(next);
    if (next && runs === null) {
      void loadRuns();
    }
  };

  const cancel = async () => {
    setBusy(true);
    try {
      // On the hub this reaches the computer that owns the row (hub.aggregate remembers it).
      await api.scheduledMessages.cancel(message.id);
    } catch (error) {
      console.error('Failed to cancel scheduled message:', error);
    }
    announceSchedulesChanged();
    setBusy(false);
  };

  return (
    <li
      data-naru="schedule-row"
      data-schedule-id={message.id}
      data-status={message.status}
      data-paused={paused || undefined}
      className={cn('rounded-lg px-2 py-2 hover:bg-accent/40', (isMissed || paused) && 'opacity-75')}
    >
      <div className="flex items-start gap-2">
        {isMissed
          ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden />
          : rule
            ? <Repeat className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            : <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <p className="min-w-0 truncate text-sm font-medium text-foreground" title={message.content} data-naru="schedule-title">{scheduleTitle(message)}</p>
            <ScheduleCreatorMark message={message} className="ml-auto" />
          </div>
          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span className="shrink-0 tabular-nums" data-naru="schedule-when">{when}</span>
            {rule && <span className="truncate" data-naru="schedule-rule">· {rule}</span>}
            {model && <span className="truncate" data-naru="schedule-model">· {choiceLabel(model, catalogs)}</span>}
            {message.sessionMode === 'fresh' && <span className="shrink-0 rounded bg-muted px-1 py-px text-[10px]">{t('schedule.freshBadge', { defaultValue: 'Fresh chat' })}</span>}
            {message.worktreeEnabled && (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1 py-px text-[10px]">
                <GitBranch className="h-2.5 w-2.5" aria-hidden />
                {t('schedule.worktreeBadge', { defaultValue: 'Worktree' })}
              </span>
            )}
            {message.maxRuns ? <span className="shrink-0 tabular-nums">· {t('schedule.runsLeft', { done: message.runCount ?? 0, max: message.maxRuns, defaultValue: '{{done}}/{{max}} runs' })}</span> : null}
            {paused && <span className="shrink-0 font-medium text-amber-700 dark:text-amber-400" data-naru="schedule-paused">· {t('schedule.paused', { defaultValue: 'Paused' })}</span>}
          </div>
          {isMissed && (
            <p className="text-[11px] text-amber-700 dark:text-amber-400">
              {t('schedule.missedReason', { defaultValue: 'The computer was off' })}
            </p>
          )}
          {missedLast && (
            <p className="text-[11px] text-amber-700 dark:text-amber-400">
              {t('schedule.missedLast', { when: missedLast, defaultValue: 'Missed {{when}} — the computer was off' })}
            </p>
          )}
          {runNowFeedback && (
            <p className="mt-0.5 text-[11px] text-primary" data-naru="schedule-run-now-feedback">{runNowFeedback}</p>
          )}
          <button
            type="button"
            onClick={() => onOpen(message)}
            className="mt-0.5 flex max-w-full items-center gap-1 text-left text-[11px] text-muted-foreground hover:text-foreground hover:underline"
            data-naru="schedule-open-session"
          >
            <ComputerChip name={message.computerName} />
            <span className="truncate">{sessionTitle}</span>
            {message.projectName && <span className="shrink-0 truncate opacity-70">· {message.projectName}</span>}
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {message.status === 'pending' && (
            <button
              type="button"
              onClick={() => void runNow()}
              disabled={busy}
              className={cn(actionClass, 'inline-flex items-center gap-1')}
              data-naru="schedule-run-now"
              title={t('schedule.runNow', { defaultValue: 'Run now' })}
            >
              <Play className="h-2.5 w-2.5" aria-hidden />
              {t('schedule.runNow', { defaultValue: 'Run now' })}
            </button>
          )}
          <button
            type="button"
            onClick={toggleHistory}
            className={cn(actionClass, 'inline-flex items-center gap-1', historyOpen && 'bg-muted text-foreground')}
            data-naru="schedule-history-toggle"
            title={t('schedule.history', { defaultValue: 'History' })}
          >
            <History className="h-2.5 w-2.5" aria-hidden />
          </button>
          {canPause && (
            <button type="button" onClick={() => void togglePause()} disabled={busy} className={actionClass} data-naru="schedule-pause">
              {paused ? t('schedule.resume', { defaultValue: 'Resume' }) : t('schedule.pause', { defaultValue: 'Pause' })}
            </button>
          )}
          {message.status === 'pending' && (
            <button type="button" onClick={() => onEdit(message)} disabled={busy} className={actionClass} data-naru="schedule-edit">
              {t('schedule.edit', { defaultValue: 'Edit' })}
            </button>
          )}
          <button
            type="button"
            onClick={() => void cancel()}
            disabled={busy}
            className={actionClass}
            data-naru="schedule-cancel"
          >
            {busy ? <X className="h-3 w-3 animate-pulse" aria-hidden /> : cancelLabel}
          </button>
        </div>
      </div>
      {historyOpen && (
        <div className="ml-5 mt-2 rounded-md border border-border/60 bg-background/70 p-2 text-xs" data-naru="schedule-history-list">
          {loadingRuns ? (
            <p className="text-[11px] text-muted-foreground">{t('schedule.loading', { defaultValue: 'Loading…' })}</p>
          ) : !runs || runs.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">{t('schedule.historyEmpty', { defaultValue: 'No past runs yet.' })}</p>
          ) : (
            <ul className="space-y-1.5">
              {runs.map((run) => (
                <li key={run.id} className="flex items-center gap-2 text-[11px]">
                  <span
                    className={cn(
                      'shrink-0 rounded px-1.5 py-0.5 font-medium',
                      run.status === 'succeeded' && 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
                      run.status === 'failed' && 'bg-red-500/15 text-red-700 dark:text-red-300',
                      run.status === 'running' && 'bg-primary/15 text-primary',
                      run.status === 'missed' && 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
                    )}
                  >
                    {t(`schedule.runStatus.${run.status}`, { defaultValue: run.status })}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {formatScheduleWhen(run.started_at, now, i18n.language, t)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    {run.summary || run.error || ''}
                  </span>
                  {run.worktree_branch && (
                    <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                      {run.worktree_branch}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenSessionId(run.session_id)}
                    className="shrink-0 text-primary hover:underline"
                  >
                    {t('schedule.openRunSession', { defaultValue: 'Open' })}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

export default function SchedulesPanel({ open, onOpenChange }: SchedulesPanelProps) {
  const { t } = useTranslation('chat');
  const navigate = useNavigate();
  const { rows, loaded } = useSchedules();
  const [now, setNow] = useState(() => new Date());
  // null = the list; 'new' or a row = the form, in the same dialog.
  const [form, setForm] = useState<'new' | ScheduledMessage | null>(null);

  // Opening it is a moment the user wants it right: re-read then, not at the next poll.
  useEffect(() => {
    if (!open) {
      setForm(null);
      return;
    }
    setNow(new Date());
    void refreshAllSchedules();
  }, [open]);

  const { pending, missed } = useMemo(() => groupSchedules(rows, now), [rows, now]);
  const catalogs = useProviderCatalogs(open);

  const openSessionId = (sessionId: string) => {
    onOpenChange(false);
    navigate(`/session/${sessionId}`);
  };
  const openSession = (message: ScheduledMessage) => openSessionId(message.sessionId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80vh] flex-col p-0" aria-describedby="schedules-panel-description" data-naru="schedules-panel">
        <div className="flex items-center gap-2 border-b border-border/60 px-4 py-3">
          <DialogTitle className="not-sr-only text-base font-semibold text-foreground">
            {form === 'new'
              ? t('schedule.form.newTitle', { defaultValue: 'New schedule' })
              : form
                ? t('schedule.form.editTitle', { defaultValue: 'Edit schedule' })
                : t('schedule.panelTitle', { defaultValue: 'Scheduled' })}
          </DialogTitle>
          <p id="schedules-panel-description" className="sr-only">
            {t('schedule.panelDescription', { defaultValue: 'Messages waiting to be sent on every computer.' })}
          </p>
          {!form && (
            <Button type="button" size="sm" className="ml-auto h-7 gap-1 px-2 text-xs" onClick={() => setForm('new')} data-naru="schedule-new">
              <Plus className="h-3.5 w-3.5" aria-hidden />
              {t('schedule.new', { defaultValue: 'New schedule' })}
            </Button>
          )}
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className={cn('rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground', form && 'ml-auto')}
            aria-label={t('schedule.close', { defaultValue: 'Close' })}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {form ? <ScheduleForm editing={form === 'new' ? null : form} onDone={() => setForm(null)} /> : <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          <section data-naru="schedules-pending">
            <h3 className="px-2 pb-1 pt-1 text-[11px] font-semibold text-muted-foreground">
              {t('schedule.groupPending', { count: pending.length, defaultValue: 'Waiting · {{count}}' })}
            </h3>
            {pending.length === 0 ? (
              <p className="px-2 pb-2 text-xs text-muted-foreground">
                {loaded
                  ? t('schedule.emptyPending', { defaultValue: 'Nothing is scheduled.' })
                  : t('schedule.loading', { defaultValue: 'Loading…' })}
              </p>
            ) : (
              <ul>{pending.map((message) => <ScheduleRow key={`${message.computerId ?? 'local'}:${message.id}`} message={message} now={now} onOpen={openSession} onOpenSessionId={openSessionId} onEdit={setForm} catalogs={catalogs} />)}</ul>
            )}
          </section>
          {missed.length > 0 && (
            <section data-naru="schedules-missed" className="mt-2 border-t border-border/60 pt-2">
              <h3 className="px-2 pb-1 pt-1 text-[11px] font-semibold text-muted-foreground">
                {t('schedule.groupMissed', { count: missed.length, defaultValue: 'Not sent (last 7 days) · {{count}}' })}
              </h3>
              <ul>{missed.map((message) => <ScheduleRow key={`${message.computerId ?? 'local'}:${message.id}`} message={message} now={now} onOpen={openSession} onOpenSessionId={openSessionId} onEdit={setForm} catalogs={catalogs} />)}</ul>
            </section>
          )}
        </div>}
      </DialogContent>
    </Dialog>
  );
}
