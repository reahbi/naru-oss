import type { TFunction } from 'i18next';

import type { PlanUsage, PlanUsageWindow } from '@/modules/chat/hooks/usePlanUsage';

export type UsageTone = { text: string; bar: string; chip: string; ring: string };

export const USAGE_TONES: Record<'ok' | 'low' | 'out', UsageTone> = {
  ok: {
    text: 'text-foreground',
    bar: 'bg-primary',
    chip: 'bg-primary/10 text-primary',
    ring: 'text-primary',
  },
  low: {
    text: 'text-amber-600 dark:text-amber-400',
    bar: 'bg-amber-500',
    chip: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
    ring: 'text-amber-500',
  },
  out: {
    text: 'text-red-600 dark:text-red-400',
    bar: 'bg-red-500',
    chip: 'bg-red-500/15 text-red-600 dark:text-red-400',
    ring: 'text-red-500',
  },
};

export const RING_R = 11.5;
export const RING_C = 2 * Math.PI * RING_R;

export const toneFor = (leftPct: number): UsageTone =>
  (leftPct <= 10 ? USAGE_TONES.out : leftPct <= 25 ? USAGE_TONES.low : USAGE_TONES.ok);

/** Percent left; a window whose reset time has passed is full again until it is used. */
export function leftOf(
  window: PlanUsageWindow,
  now: number,
): { left: number; resetsAt: number | null; wasReset: boolean } {
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
  if (Number.isFinite(resetsAt) && resetsAt <= now) {
    return { left: 100, resetsAt: null, wasReset: true };
  }
  return {
    left: Math.max(0, Math.round(100 - window.usedPct)),
    resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
    wasReset: false,
  };
}

export type UsageRowItem = {
  key: string;
  label: string;
  short: string;
  window: PlanUsageWindow;
};

export type AccountWindowSummary = {
  key: '5h' | '7d';
  short: string;
  left: number;
  tone: UsageTone;
  resetText: string;
};

export function buildAccountWindowSummaries(
  usage: PlanUsage | null | undefined,
  now: number,
  t: TFunction<'chat'>,
  locale: string | undefined,
): AccountWindowSummary[] {
  if (!usage) return [];
  const entries: Array<{ key: '5h' | '7d'; short: string; window: PlanUsageWindow | null }> = [
    { key: '5h', short: t('planUsage.short5h'), window: usage.fiveHour },
    { key: '7d', short: t('planUsage.short7d'), window: usage.weekly },
  ];
  return entries
    .filter((entry): entry is { key: '5h' | '7d'; short: string; window: PlanUsageWindow } => Boolean(entry.window))
    .map((entry) => {
      const { left } = leftOf(entry.window, now);
      return {
        key: entry.key,
        short: entry.short,
        left,
        tone: toneFor(left),
        resetText: formatResetText(entry.window, now, t, locale),
      };
    });
}

/** Whether a plan has any window to report; without one the composer keeps its plain token count. */
export function hasPlanUsageRows(usage: PlanUsage | null | undefined): usage is PlanUsage {
  return Boolean(usage && (usage.fiveHour || usage.weekly || usage.models.length > 0));
}

export function buildUsageRows(usage: PlanUsage, t: TFunction<'chat'>): {
  primaryRows: UsageRowItem[];
  modelRows: UsageRowItem[];
  chipRows: UsageRowItem[];
} {
  const primaryRows: UsageRowItem[] = [
    usage.fiveHour && {
      key: '5h',
      label: t('planUsage.fiveHour'),
      short: t('planUsage.short5h'),
      window: usage.fiveHour,
    },
    usage.weekly && {
      key: '7d',
      label: t('planUsage.weekly'),
      short: t('planUsage.short7d'),
      window: usage.weekly,
    },
  ].filter((row): row is UsageRowItem => Boolean(row));

  const isDailyModelWindow = usage.modelWindow === 'daily';
  const modelRows: UsageRowItem[] = usage.models.map((model) => ({
    key: `model:${model.name}`,
    label: isDailyModelWindow
      ? t('planUsage.modelDaily', { name: model.name, defaultValue: '{{name}} daily' })
      : t('planUsage.modelWeekly', { name: model.name }),
    short: isDailyModelWindow ? model.name.replace(/^gemini-/, '') : model.name,
    window: model,
  }));

  const chipRows = primaryRows.length > 0 ? primaryRows : modelRows;
  return { primaryRows, modelRows, chipRows };
}

export function lowestRemainingPct(usage: PlanUsage, now: number, t: TFunction<'chat'>): number | null {
  const { chipRows } = buildUsageRows(usage, t);
  if (chipRows.length === 0) return null;
  return Math.min(...chipRows.map((row) => leftOf(row.window, now).left));
}

export function formatResetText(
  window: PlanUsageWindow,
  now: number,
  t: TFunction<'chat'>,
  locale: string | undefined,
): string {
  const { resetsAt, wasReset } = leftOf(window, now);
  if (wasReset) {
    return t('planUsage.wasReset');
  }
  if (!resetsAt) {
    return '';
  }
  const minutes = Math.max(1, Math.round((resetsAt - now) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  const duration = days > 0
    ? t('planUsage.duration.dh', { d: days, h: hours })
    : hours > 0
      ? t('planUsage.duration.hm', { h: hours, m: mins })
      : t('planUsage.duration.m', { m: mins });
  const at = new Date(resetsAt).toLocaleString(
    locale,
    days > 0
      ? { month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' }
      : { hour: '2-digit', minute: '2-digit' },
  );
  return t('planUsage.resetsIn', { duration, at });
}

export function formatUpdatedAgo(fetchedAt: string | null | undefined, now: number, t: TFunction<'chat'>): string {
  if (!fetchedAt) return t('planUsage.justNow');
  const parsed = Date.parse(fetchedAt);
  if (!Number.isFinite(parsed)) return t('planUsage.justNow');
  const updatedMinutes = Math.max(0, Math.round((now - parsed) / 60_000));
  if (updatedMinutes < 1) return t('planUsage.justNow');
  if (updatedMinutes < 60) return t('planUsage.minutesAgo', { count: updatedMinutes });
  return t('planUsage.hoursAgo', { count: Math.round(updatedMinutes / 60) });
}
