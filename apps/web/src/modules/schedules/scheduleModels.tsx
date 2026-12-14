// naru (2026-12-10, specs/everyday-flow.md §5.4.1): the AI and model a schedule runs on — picked on the
// schedule screen or the composer's "send later", or preset in Settings › Schedules (1st and 2nd model).
import { useCallback, useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { LLMProvider, ProviderModelsDefinition, ScheduleModelChoice, ScheduleModelSettings } from '@/shared/types';
import { cn } from '@/shared/utils';

/** The AIs a schedule can run on, in the order the pickers list them (as Settings › Models). */
export const SCHEDULE_PROVIDERS: { id: LLMProvider; name: string }[] = [
  { id: 'claude', name: 'Claude' },
  { id: 'codex', name: 'Codex' },
  { id: 'cursor', name: 'Cursor' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'gemini', name: 'Gemini' },
];

export type ModelCatalogs = Partial<Record<LLMProvider, ProviderModelsDefinition>>;

type ProviderModelsApiResponse = { success?: boolean; data?: { models?: ProviderModelsDefinition } };

/**
 * Every AI's model list on this computer; an AI that cannot answer simply offers no models. With
 * `enabled` false nothing is fetched yet (a dialog that is closed).
 */
export function useProviderCatalogs(enabled = true): ModelCatalogs {
  const [catalogs, setCatalogs] = useState<ModelCatalogs>({});
  // Fetched each time it becomes enabled (a dialog opening); the lists are small and cached by the server.
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    void Promise.all(SCHEDULE_PROVIDERS.map(async ({ id }) => {
      try {
        const response = await api.providers.models(id);
        const body = (await response.json()) as ProviderModelsApiResponse;
        const models = body.success ? body.data?.models : undefined;
        if (live && models && models.OPTIONS.length > 0) setCatalogs((previous) => ({ ...previous, [id]: models }));
      } catch {
        // no row for this AI
      }
    }));
    return () => {
      live = false;
    };
  }, [enabled]);
  return catalogs;
}

const SEPARATOR = '::';
export const encodeChoice = (choice: ScheduleModelChoice | null): string => (choice ? `${choice.provider}${SEPARATOR}${choice.model}` : '');
export function decodeChoice(value: string): ScheduleModelChoice | null {
  const at = value.indexOf(SEPARATOR);
  if (at <= 0) return null;
  return { provider: value.slice(0, at) as LLMProvider, model: value.slice(at + SEPARATOR.length) };
}

/** “Claude Sonnet”, “Gemini 4 Neon”: the AI's name unless the model's own name starts with it (as the server says it). */
export function choiceLabel(choice: ScheduleModelChoice, catalogs: ModelCatalogs): string {
  const family = SCHEDULE_PROVIDERS.find((entry) => entry.id === choice.provider)?.name ?? choice.provider;
  const option = catalogs[choice.provider]?.OPTIONS.find((candidate) => candidate.value === choice.model);
  const name = option?.label?.trim() || choice.model;
  return name.toLowerCase().startsWith(family.toLowerCase()) ? name : `${family} ${name}`;
}

/** The model a schedule's options name (a run-only model or a new conversation's own), else null. */
export function scheduleModelOf(options: Record<string, unknown> | undefined, provider: string | null | undefined): ScheduleModelChoice | null {
  const model = typeof options?.model === 'string' ? options.model.trim() : '';
  if (!model || !provider) return null;
  return { provider: provider as LLMProvider, model };
}

type ScheduleModelSelectProps = {
  id?: string;
  value: ScheduleModelChoice | null;
  onChange: (choice: ScheduleModelChoice | null) => void;
  catalogs: ModelCatalogs;
  /** The first choice, meaning “none picked” (e.g. “Schedule default”). */
  emptyLabel: string;
  /** Only these AIs (a schedule being edited stays with its conversation's AI). */
  providers?: LLMProvider[];
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
};

/** One select, models grouped by AI. A picked model no longer listed still shows as picked. */
export function ScheduleModelSelect({ id, value, onChange, catalogs, emptyLabel, providers, ariaLabel, disabled, className }: ScheduleModelSelectProps) {
  const listed = SCHEDULE_PROVIDERS.filter((entry) => (!providers || providers.includes(entry.id)) && catalogs[entry.id]);
  const current = encodeChoice(value);
  const known = !value || listed.some((entry) => catalogs[entry.id]?.OPTIONS.some((option) => encodeChoice({ provider: entry.id, model: option.value }) === current));
  return (
    <select
      id={id}
      value={current}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(event) => onChange(decodeChoice(event.target.value))}
      className={cn('touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60', className)}
      data-naru="schedule-model-select"
    >
      <option value="">{emptyLabel}</option>
      {!known && value && <option value={current}>{choiceLabel(value, catalogs)}</option>}
      {listed.map((entry) => (
        <optgroup key={entry.id} label={entry.name}>
          {(catalogs[entry.id]?.OPTIONS ?? []).map((option) => (
            // With the AI's name: a closed select shows only the option, not its group.
            <option key={option.value} value={encodeChoice({ provider: entry.id, model: option.value })}>
              {choiceLabel({ provider: entry.id, model: option.value }, catalogs)}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

type SettingsApiResponse = { success?: boolean; data?: ScheduleModelSettings };
const EMPTY: ScheduleModelSettings = { primary: null, fallback: null };

/** Settings › Schedules, read once per screen; `save` writes both slots and answers with what was stored. */
export function useScheduleModelSettings() {
  const [settings, setSettings] = useState<ScheduleModelSettings | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    void api.scheduledMessages.settings()
      .then((response) => response.json() as Promise<SettingsApiResponse>)
      .then((body) => {
        if (live) setSettings(body.success && body.data ? body.data : EMPTY);
      })
      .catch(() => {
        if (live) setSettings(EMPTY);
      });
    return () => {
      live = false;
    };
  }, []);

  const save = useCallback(async (next: ScheduleModelSettings) => {
    const previous = settings;
    setSettings(next);
    setFailed(false);
    try {
      const response = await api.scheduledMessages.saveSettings(next);
      const body = (await response.json()) as SettingsApiResponse;
      if (!response.ok || !body.data) throw new Error('save failed');
      setSettings(body.data);
    } catch {
      setSettings(previous);
      setFailed(true);
    }
  }, [settings]);

  return { settings, save, failed };
}
