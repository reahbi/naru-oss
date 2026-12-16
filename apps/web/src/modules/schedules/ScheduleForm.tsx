// naru (schedule screen, 2026-11-09): make or change a schedule without asking Claude.
// Cron is deliberately absent: the choices are 한 번 · 매일 · 평일 · 매주.
import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react';

import { api } from '@/shared/api';
import { useWorkspaceCommands } from '@/shared/context/WorkspaceCommandsContext';
import type { LLMProvider, Project, ScheduledMessage, ScheduleModelChoice, ScheduleRepeatRule } from '@/shared/types';
import { Button, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';
import {
  formatScheduleWhen,
  previewCronOccurrences,
  previewNextOccurrence,
  readRepeatTime,
  scheduleTitle,
  WEEKDAY_DEFAULTS,
} from '@/modules/schedules/scheduleFormat';
import { announceSchedulesChanged } from '@/modules/schedules/schedulesStore';
import { ScheduleModelSelect, scheduleModelOf, useProviderCatalogs } from '@/modules/schedules/scheduleModels';

type WhenKind = 'once' | 'daily' | 'weekdays' | 'weekly' | 'interval' | 'cron';

type QuickTemplate = {
  id: string;
  labelKey: string;
  nameKey: string;
  contentKey: string;
  kind: WhenKind;
  time: string;
  weekdays?: number[];
  freshSession: boolean;
  worktreeEnabled: boolean;
};

const QUICK_TEMPLATES: QuickTemplate[] = [
  {
    id: 'morning-brief',
    labelKey: 'tplMorningBrief',
    nameKey: 'tplMorningBriefName',
    contentKey: 'tplMorningBriefContent',
    kind: 'daily',
    time: '08:00',
    freshSession: true,
    worktreeEnabled: false,
  },
  {
    id: 'weekday-summary',
    labelKey: 'tplWeekdaySummary',
    nameKey: 'tplWeekdaySummaryName',
    contentKey: 'tplWeekdaySummaryContent',
    kind: 'weekdays',
    time: '08:30',
    freshSession: true,
    worktreeEnabled: false,
  },
  {
    id: 'mwf-review',
    labelKey: 'tplMwfReview',
    nameKey: 'tplMwfReviewName',
    contentKey: 'tplMwfReviewContent',
    kind: 'weekly',
    time: '09:30',
    weekdays: [1, 3, 5],
    freshSession: true,
    worktreeEnabled: false,
  },
  {
    id: 'isolated-check',
    labelKey: 'tplIsolatedCheck',
    nameKey: 'tplIsolatedCheckName',
    contentKey: 'tplIsolatedCheckContent',
    kind: 'weekdays',
    time: '18:00',
    freshSession: true,
    worktreeEnabled: true,
  },
];

type ScheduleFormProps = {
  /** The schedule to change; absent for a new one. */
  editing: ScheduledMessage | null;
  onDone: () => void;
};

const LOCAL_COMPUTER = 'local';
const SELECT_CLASS = 'h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring';
const FIELD_LABEL_CLASS = 'mb-1 block text-xs font-medium text-muted-foreground';

function toLocalInputValue(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function initialKind(editing: ScheduledMessage | null): WhenKind {
  if (!editing) return 'daily';
  if (editing.repeat) return editing.repeat.kind;
  return editing.repeatEveryMinutes ? 'interval' : 'once';
}

function initialName(editing: ScheduledMessage | null): string {
  if (!editing) return '';
  const given = editing.options?.naruTitle;
  return typeof given === 'string' ? given : scheduleTitle(editing);
}

/** Rendered in place of the list inside SchedulesPanel. */
export default function ScheduleForm({ editing, onDone }: ScheduleFormProps) {
  const { t, i18n } = useTranslation('chat');
  const [projects, setProjects] = useState<Project[]>([]);
  // A new schedule starts on the project open now, not on whichever is first in the list.
  const openProject = useWorkspaceCommands()?.selectedProject ?? null;
  const [computer, setComputer] = useState(openProject?.computerId ?? LOCAL_COMPUTER);
  const [projectPath, setProjectPath] = useState(openProject?.fullPath ?? '');
  const [name, setName] = useState(() => initialName(editing));
  const [content, setContent] = useState(editing?.content ?? '');
  const [kind, setKind] = useState<WhenKind>(() => initialKind(editing));
  const [time, setTime] = useState(editing?.repeat && editing.repeat.kind !== 'cron' ? editing.repeat.time : '08:00');
  const [weekdays, setWeekdays] = useState<number[]>(() => {
    if (editing?.repeat?.kind === 'weekly') {
      return Array.isArray(editing.repeat.weekdays) && editing.repeat.weekdays.length > 0
        ? editing.repeat.weekdays
        : [editing.repeat.weekday];
    }
    return [1];
  });
  const [cronExpression, setCronExpression] = useState(
    editing?.repeat?.kind === 'cron' ? editing.repeat.expression : '30 9 * * 1,3,5',
  );
  const [advancedOpen, setAdvancedOpen] = useState(editing?.repeat?.kind === 'cron');
  const [freshSession, setFreshSession] = useState(editing?.sessionMode === 'fresh');
  const [worktreeEnabled, setWorktreeEnabled] = useState(Boolean(editing?.worktreeEnabled));
  const [onceAt, setOnceAt] = useState(() => toLocalInputValue(
    editing && !editing.repeat && !editing.repeatEveryMinutes ? new Date(editing.scheduledFor) : new Date(Date.now() + 3_600_000),
  ));
  const [minutes, setMinutes] = useState(String(editing?.repeatEveryMinutes ?? 30));
  const [maxRuns, setMaxRuns] = useState(editing?.maxRuns ? String(editing.maxRuns) : '');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // naru (2026-12-10, §5.4.1): the model it runs on. A new one may pick any AI (Settings › Schedules when
  // none); one being changed stays with its conversation's AI, and is sent only when changed here.
  const catalogs = useProviderCatalogs();
  const [modelChoice, setModelChoice] = useState<ScheduleModelChoice | null>(() => (editing ? scheduleModelOf(editing.options, editing.provider) : null));
  const [modelTouched, setModelTouched] = useState(false);

  useEffect(() => {
    if (editing) return undefined;
    let live = true;
    void api.projects()
      .then((response) => response.json())
      .then((payload: unknown) => {
        const list = (Array.isArray(payload) ? payload : (payload as { data?: unknown })?.data) as Project[] | undefined;
        if (live && Array.isArray(list)) setProjects(list);
      })
      .catch((error: unknown) => console.error('Failed to load projects for a schedule:', error));
    return () => {
      live = false;
    };
  }, [editing]);

  const computers = useMemo(() => {
    const seen = new Map<string, string>([[LOCAL_COMPUTER, t('schedule.form.thisComputer', { defaultValue: 'This computer' })]]);
    projects.forEach((project) => {
      if (project.computerId) seen.set(project.computerId, project.computerName ?? project.computerId);
    });
    return [...seen];
  }, [projects, t]);
  const choices = useMemo(
    () => projects.filter((project) => (project.computerId ?? LOCAL_COMPUTER) === computer),
    [computer, projects],
  );
  const effectivePath = choices.some((project) => project.fullPath === projectPath) ? projectPath : choices[0]?.fullPath ?? '';

  const kinds: WhenKind[] = ['once', 'daily', 'weekdays', 'weekly', ...(editing?.repeatEveryMinutes ? ['interval' as const] : [])];
  const repeating = kind !== 'once';
  const sortedWeekdays = useMemo(() => [...new Set(weekdays)].sort((a, b) => a - b), [weekdays]);
  const rule: ScheduleRepeatRule | null = kind === 'cron'
    ? { kind: 'cron', expression: cronExpression.trim() }
    : kind === 'weekly'
      ? { kind: 'weekly', time, weekday: sortedWeekdays[0] ?? 1, weekdays: sortedWeekdays }
      : kind === 'daily' || kind === 'weekdays' ? { kind, time } : null;
  const cronPreviews = useMemo(
    () => (kind === 'cron' ? previewCronOccurrences(cronExpression, new Date(), 3) : []),
    [kind, cronExpression],
  );
  const validTime = kind === 'cron'
    ? cronPreviews.length > 0
    : !rule || readRepeatTime(time) !== null;
  const next = rule && validTime ? previewNextOccurrence(rule, new Date()) : null;
  const minutesValue = Number(minutes);
  const validMinutes = kind !== 'interval' || (Number.isInteger(minutesValue) && minutesValue >= 5);
  const canSave = content.trim().length > 0 && validTime && validMinutes && (Boolean(editing) || Boolean(effectivePath));

  const toggleWeekday = (day: number) => {
    setWeekdays((prev) => {
      if (prev.includes(day)) {
        return prev.length > 1 ? prev.filter((d) => d !== day) : prev;
      }
      return [...prev, day].sort((a, b) => a - b);
    });
  };

  const applyTemplate = (tpl: QuickTemplate) => {
    setName(label(tpl.nameKey, tpl.id));
    setContent(label(tpl.contentKey, ''));
    setKind(tpl.kind);
    setTime(tpl.time);
    if (tpl.weekdays) setWeekdays(tpl.weekdays);
    setFreshSession(tpl.freshSession);
    setWorktreeEnabled(tpl.worktreeEnabled);
  };

  const timing = () => {
    const limit = repeating && maxRuns ? Number(maxRuns) : null;
    const modeFields = {
      sessionMode: (freshSession ? 'fresh' : 'same') as 'same' | 'fresh',
      worktreeEnabled,
    };
    if (rule) return { repeat: rule, maxRuns: limit, ...modeFields };
    if (kind === 'interval') {
      return {
        repeatEveryMinutes: minutesValue,
        scheduledFor: new Date(Date.now() + minutesValue * 60_000).toISOString(),
        maxRuns: limit,
        ...modeFields,
      };
    }
    return { scheduledFor: new Date(onceAt).toISOString(), maxRuns: null, ...modeFields };
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSave || saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const title = name.trim();
      let response: Response;
      if (editing) {
        const options = { ...editing.options };
        if (title) options.naruTitle = title;
        else delete options.naruTitle;
        response = await api.scheduledMessages.update(editing.id, { content, options, ...timing(), ...(modelTouched ? { modelChoice } : {}) });
      } else {
        response = await api.scheduledMessages.createInNewChat({
          projectPath: effectivePath,
          content,
          ...(title ? { title } : {}),
          ...(modelChoice ? { modelChoice } : {}),
          ...timing(),
        });
      }
      if (!response.ok) {
        setFailed(true);
        return;
      }
      announceSchedulesChanged();
      onDone();
    } catch (error) {
      console.error('Failed to save a schedule:', error);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const label = (key: string, defaultValue: string) => t(`schedule.form.${key}`, { defaultValue });
  const kindLabels: Record<WhenKind, string> = {
    once: label('once', 'Once'),
    daily: label('daily', 'Daily'),
    weekdays: label('weekdays', 'Weekdays'),
    weekly: label('weekly', 'Weekly'),
    interval: label('interval', 'Interval'),
    cron: label('cron', 'Custom (cron)'),
  };

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => void save(event)} data-naru="schedule-form">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {!editing && (
          <div data-naru="schedule-templates">
            <span className={FIELD_LABEL_CLASS}>
              <span className="inline-flex items-center gap-1">
                <Sparkles className="h-3 w-3" aria-hidden />
                {label('templates', 'Quick templates')}
              </span>
            </span>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => applyTemplate(tpl)}
                  className="rounded-md border border-border bg-muted/40 px-2.5 py-1 text-xs text-foreground transition-colors hover:bg-accent"
                >
                  {label(tpl.labelKey, tpl.id)}
                </button>
              ))}
            </div>
          </div>
        )}
        <div>
          <label className={FIELD_LABEL_CLASS} htmlFor="schedule-name">{label('name', 'Name')}</label>
          <Input id="schedule-name" value={name} maxLength={60} placeholder={label('namePlaceholder', 'Morning news digest')} onChange={(event) => setName(event.target.value)} />
        </div>
        <div>
          <label className={FIELD_LABEL_CLASS} htmlFor="schedule-content">{label('content', 'What to do')}</label>
          <textarea
            id="schedule-content"
            value={content}
            rows={3}
            placeholder={label('contentPlaceholder', '')}
            onChange={(event) => setContent(event.target.value)}
            className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
        <div>
          <label className={FIELD_LABEL_CLASS} htmlFor="schedule-model">{label('model', 'Model')}</label>
          <ScheduleModelSelect
            id="schedule-model"
            value={modelChoice}
            onChange={(choice) => {
              setModelChoice(choice);
              setModelTouched(true);
            }}
            catalogs={catalogs}
            emptyLabel={editing ? label('modelConversation', 'The conversation\'s own model') : label('modelDefault', 'Schedule default')}
            providers={editing?.provider ? [editing.provider as LLMProvider] : undefined}
            className="h-9 w-full rounded-md bg-background px-2.5 py-0"
          />
          <p className="mt-1 text-[11px] text-muted-foreground">{editing ? label('modelEditHint', '') : label('modelHint', '')}</p>
        </div>
        {!editing && (
          <div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={FIELD_LABEL_CLASS} htmlFor="schedule-project">{label('project', 'Project')}</label>
                <select id="schedule-project" className={SELECT_CLASS} value={effectivePath} onChange={(event) => setProjectPath(event.target.value)}>
                  {choices.length === 0 && <option value="">{label('noProjects', 'No projects available.')}</option>}
                  {choices.map((project) => <option key={project.fullPath} value={project.fullPath}>{project.displayName}</option>)}
                </select>
              </div>
              <div>
                <label className={FIELD_LABEL_CLASS} htmlFor="schedule-computer">{label('computer', 'Computer')}</label>
                <select id="schedule-computer" className={SELECT_CLASS} value={computer} onChange={(event) => setComputer(event.target.value)}>
                  {computers.map(([id, computerName]) => <option key={id} value={id}>{computerName}</option>)}
                </select>
              </div>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">{label('newChatHint', '')}</p>
          </div>
        )}
        <div>
          <span className={FIELD_LABEL_CLASS}>{label('when', 'When')}</span>
          <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={label('when', 'When')}>
            {kinds.map((candidate) => (
              <button
                key={candidate}
                type="button"
                role="radio"
                aria-checked={kind === candidate}
                data-naru={`schedule-when-${candidate}`}
                onClick={() => setKind(candidate)}
                className={cn(
                  'rounded-md border px-3 py-1.5 text-sm transition-colors',
                  kind === candidate ? 'border-transparent bg-primary font-medium text-primary-foreground' : 'border-border bg-background text-foreground hover:bg-accent',
                )}
              >
                {kindLabels[candidate]}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {kind === 'once' && (
            <div className="col-span-2">
              <label className={FIELD_LABEL_CLASS} htmlFor="schedule-once">{label('date', 'Date and time')}</label>
              <Input id="schedule-once" type="datetime-local" value={onceAt} onChange={(event) => setOnceAt(event.target.value)} />
            </div>
          )}
          {kind === 'weekly' && (
            <div className="col-span-2">
              <span className={FIELD_LABEL_CLASS}>{label('weekday', 'Days')}</span>
              <div className="flex flex-wrap gap-1" role="group" aria-label={label('weekday', 'Days')}>
                {WEEKDAY_DEFAULTS.map((day, index) => {
                  const active = sortedWeekdays.includes(index);
                  return (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={active}
                      data-naru={`schedule-weekday-${index}`}
                      onClick={() => toggleWeekday(index)}
                      className={cn(
                        'h-8 min-w-[2.25rem] rounded-md border px-2 text-xs font-medium transition-colors',
                        active
                          ? 'border-transparent bg-primary text-primary-foreground'
                          : 'border-border bg-background text-foreground hover:bg-accent',
                      )}
                    >
                      {t(`schedule.weekday.${index}`, { defaultValue: day })}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {rule && kind !== 'cron' && (
            <div>
              <label className={FIELD_LABEL_CLASS} htmlFor="schedule-time">{label('time', 'Time')}</label>
              <Input id="schedule-time" type="time" value={time} onChange={(event) => setTime(event.target.value)} />
            </div>
          )}
          {kind === 'interval' && (
            <div>
              <label className={FIELD_LABEL_CLASS} htmlFor="schedule-minutes">{label('minutes', 'Every (minutes)')}</label>
              <Input id="schedule-minutes" type="number" min={5} value={minutes} onChange={(event) => setMinutes(event.target.value)} />
            </div>
          )}
          {repeating && (
            <div>
              <label className={FIELD_LABEL_CLASS} htmlFor="schedule-max-runs">{label('maxRuns', 'Max runs')}</label>
              <Input id="schedule-max-runs" type="number" min={1} value={maxRuns} placeholder={label('unlimited', 'No limit')} onChange={(event) => setMaxRuns(event.target.value)} />
            </div>
          )}
        </div>
        <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-2.5">
          <label className="flex cursor-pointer items-start gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={freshSession}
              onChange={(event) => setFreshSession(event.target.checked)}
              className="mt-0.5 rounded border-input"
              data-naru="schedule-fresh-toggle"
            />
            <span>
              <span className="font-medium">{label('freshSession', 'Start a fresh chat each run')}</span>
              <span className="block text-[11px] text-muted-foreground">{label('freshSessionHint', 'Archives the previous run automatically so the sidebar stays clean.')}</span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={worktreeEnabled}
              onChange={(event) => setWorktreeEnabled(event.target.checked)}
              className="mt-0.5 rounded border-input"
              data-naru="schedule-worktree-toggle"
            />
            <span>
              <span className="font-medium">{label('worktree', 'Run in an isolated git worktree')}</span>
              <span className="block text-[11px] text-muted-foreground">{label('worktreeHint', 'Keeps your main workspace clean and saves changes on a branch.')}</span>
            </span>
          </label>
        </div>
        <div className="rounded-lg border border-border/60">
          <button
            type="button"
            onClick={() => setAdvancedOpen((prev) => !prev)}
            className="flex w-full items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-muted-foreground hover:text-foreground"
            data-naru="schedule-advanced-toggle"
          >
            {advancedOpen ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
            {label('advancedCron', 'Advanced · Custom schedule (cron)')}
          </button>
          {advancedOpen && (
            <div className="space-y-2 border-t border-border/60 px-2.5 py-2.5">
              <div className="flex items-center gap-2">
                <Input
                  id="schedule-cron"
                  value={cronExpression}
                  onChange={(event) => {
                    setCronExpression(event.target.value);
                    setKind('cron');
                  }}
                  placeholder="30 9 * * 1,3,5"
                  className="font-mono text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant={kind === 'cron' ? 'default' : 'outline'}
                  onClick={() => setKind('cron')}
                >
                  {label('useCron', 'Use')}
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">{label('cronHelp', '5 fields in local time: min hour day month weekday')}</p>
              {kind === 'cron' && (
                cronPreviews.length > 0 ? (
                  <ul className="space-y-0.5 text-[11px] text-muted-foreground" data-naru="schedule-cron-preview">
                    {cronPreviews.map((dt) => (
                      <li key={dt.toISOString()}>• {formatScheduleWhen(dt, new Date(), i18n.language, t)}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[11px] text-red-600 dark:text-red-400">{label('cronInvalid', 'Check the 5-field cron expression.')}</p>
                )
              )}
            </div>
          )}
        </div>
        {next && kind !== 'cron' && (
          <p className="text-xs text-muted-foreground" data-naru="schedule-next">
            {t('schedule.form.next', { when: formatScheduleWhen(next, new Date(), i18n.language, t), defaultValue: 'First: {{when}}' })}
          </p>
        )}
        {failed && <p className="text-xs text-red-600 dark:text-red-400" role="alert">{label('saveFailed', 'Could not save.')}</p>}
      </div>
      <div className="flex justify-end gap-2 border-t border-border/60 px-4 py-3">
        <Button type="button" variant="outline" size="sm" onClick={onDone}>{label('cancel', 'Cancel')}</Button>
        <Button type="submit" size="sm" disabled={!canSave || saving} data-naru="schedule-save">
          {editing ? label('save', 'Save') : label('create', 'Create schedule')}
        </Button>
      </div>
    </form>
  );
}
