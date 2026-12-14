// naru (일정 화면, 2026-11-09): make or change a schedule without asking Claude.
// Cron is deliberately absent: the choices are 한 번 · 매일 · 평일 · 매주.
import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import { useWorkspaceCommands } from '@/shared/context/WorkspaceCommandsContext';
import type { LLMProvider, Project, ScheduledMessage, ScheduleModelChoice, ScheduleRepeatRule } from '@/shared/types';
import { Button, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';
import {
  formatScheduleWhen,
  previewNextOccurrence,
  readRepeatTime,
  scheduleTitle,
  WEEKDAY_DEFAULTS,
} from '@/modules/schedules/scheduleFormat';
import { announceSchedulesChanged } from '@/modules/schedules/schedulesStore';
import { ScheduleModelSelect, scheduleModelOf, useProviderCatalogs } from '@/modules/schedules/scheduleModels';

type WhenKind = 'once' | 'daily' | 'weekdays' | 'weekly' | 'interval';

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
  const [time, setTime] = useState(editing?.repeat?.time ?? '08:00');
  const [weekday, setWeekday] = useState(editing?.repeat?.kind === 'weekly' ? editing.repeat.weekday : 1);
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
  const rule: ScheduleRepeatRule | null = kind === 'weekly'
    ? { kind, time, weekday }
    : kind === 'daily' || kind === 'weekdays' ? { kind, time } : null;
  const validTime = !rule || readRepeatTime(time) !== null;
  const next = rule && validTime ? previewNextOccurrence(rule, new Date()) : null;
  const minutesValue = Number(minutes);
  const validMinutes = kind !== 'interval' || (Number.isInteger(minutesValue) && minutesValue >= 5);
  const canSave = content.trim().length > 0 && validTime && validMinutes && (Boolean(editing) || Boolean(effectivePath));

  const timing = () => {
    const limit = repeating && maxRuns ? Number(maxRuns) : null;
    if (rule) return { repeat: rule, maxRuns: limit };
    if (kind === 'interval') {
      return {
        repeatEveryMinutes: minutesValue,
        scheduledFor: new Date(Date.now() + minutesValue * 60_000).toISOString(),
        maxRuns: limit,
      };
    }
    return { scheduledFor: new Date(onceAt).toISOString(), maxRuns: null };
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
  };

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => void save(event)} data-naru="schedule-form">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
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
            <div>
              <label className={FIELD_LABEL_CLASS} htmlFor="schedule-weekday">{label('weekday', 'Day')}</label>
              <select id="schedule-weekday" className={SELECT_CLASS} value={weekday} onChange={(event) => setWeekday(Number(event.target.value))}>
                {WEEKDAY_DEFAULTS.map((day, index) => (
                  <option key={day} value={index}>{t(`schedule.weekday.${index}`, { defaultValue: day })}</option>
                ))}
              </select>
            </div>
          )}
          {rule && (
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
        {next && (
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
