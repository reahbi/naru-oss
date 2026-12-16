import { CheckCircle2, CircleDot, Clock, Hammer, Hourglass, Lightbulb, MessageCircle, PauseCircle, Rocket, Search, Eye, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import type { FlowStatus } from '@/modules/flow/api';
import type { RowKind } from '@/modules/flow/layout';

/**
 * naru (M10, specs/flow.md §8.8): one set of status colours for the map, the
 * strip and the panel — waiting on you orange, running blue, limit amber,
 * waiting for the next step grey.
 */
export const STATUS_STYLE: Record<FlowStatus, { icon: LucideIcon; text: string; border: string; stroke: string; soft: string; label: string }> = {
  mine: { icon: Eye, text: 'text-orange-600 dark:text-orange-400', border: 'border-orange-400/80 dark:border-orange-500/70', stroke: 'rgb(var(--sumuk-orange-600, 234 88 12))', soft: 'bg-orange-500/10', label: 'Your turn' },
  running: { icon: CircleDot, text: 'text-blue-600 dark:text-blue-400', border: 'border-blue-400/80 dark:border-blue-500/70', stroke: 'rgb(var(--sumuk-blue-600, 37 99 235))', soft: 'bg-blue-500/10', label: 'Running' },
  limit: { icon: Hourglass, text: 'text-amber-600 dark:text-amber-400', border: 'border-amber-400/80 dark:border-amber-500/70', stroke: 'rgb(var(--sumuk-amber-600, 217 119 6))', soft: 'bg-amber-500/10', label: 'Limit wait' },
  scheduled: { icon: Clock, text: 'text-violet-600 dark:text-violet-400', border: 'border-violet-400/70 dark:border-violet-500/60', stroke: 'rgb(var(--sumuk-plum-600, 124 58 237))', soft: 'bg-violet-500/10', label: 'Scheduled' },
  idle: { icon: MessageCircle, text: 'text-muted-foreground', border: 'border-border', stroke: 'rgb(var(--sumuk-ink-400, 168 162 158))', soft: 'bg-muted', label: 'Waiting' },
};

export const WAITING_ICON: LucideIcon = PauseCircle;

/**
 * 2026-11-10 (flow river map): the small mark in front of a row instead of a badge, so the
 * title starts at the same place on every row. Colours come from the palette the 수묵
 * look remaps: orange = 치자 (waits on you), blue = 쪽빛 (moving), violet = 먹보라 (scheduled).
 */
export function StatusMark({ kind, className }: { kind: RowKind; className?: string }) {
  const box = cn('relative inline-flex h-4 w-4 shrink-0 items-center justify-center', className);
  if (kind === 'mine') {
    return <span aria-hidden className={box}><span className="absolute inset-0 rounded-full border-[1.5px] border-orange-500/55" /><span className="h-2 w-2 rounded-full bg-orange-500" /></span>;
  }
  if (kind === 'decide') return <span aria-hidden className={box}><span className="h-[9px] w-[9px] rotate-45 bg-orange-500" /></span>;
  if (kind === 'running') {
    return <span aria-hidden className={box}><span className="absolute inset-0 rounded-full border border-blue-500/45" /><span className="h-2 w-2 rounded-full bg-blue-500" /></span>;
  }
  if (kind === 'limit') return <Hourglass aria-hidden className={cn('h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400', className)} />;
  if (kind === 'scheduled') return <Clock aria-hidden className={cn('h-4 w-4 shrink-0 text-violet-600 dark:text-violet-400', className)} />;
  return <span aria-hidden className={box}><span className="h-[9px] w-[9px] rounded-full border-[1.5px] border-muted-foreground/70" /></span>;
}

export function StatusBadge({ status, className }: { status: FlowStatus; className?: string }) {
  const { t } = useTranslation();
  const style = STATUS_STYLE[status];
  const Icon = style.icon;
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-px text-[11px] font-medium leading-4', style.soft, style.text, className)}>
      <Icon className="h-3 w-3" />
      {t(`flow.status.${status}`, { defaultValue: style.label })}
    </span>
  );
}

const KIND_ICONS: Record<string, LucideIcon> = {
  design: Lightbulb,
  build: Hammer,
  verify: CheckCircle2,
  research: Search,
  answer: MessageCircle,
  deploy: Rocket,
};

export function KindIcon({ kind, className }: { kind: string | null; className?: string }) {
  const Icon = (kind && KIND_ICONS[kind]) || CircleDot;
  return <Icon className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground', className)} aria-hidden />;
}

export const clockTime = (iso: string) => {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

/** "3분 전" style, in the UI language. */
export function useAgo(): (iso: string) => string {
  const { t } = useTranslation();
  return (iso: string) => {
    const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
    if (minutes < 1) return t('flow.ago.now', { defaultValue: 'now' });
    if (minutes < 60) return t('flow.ago.minutes', { count: minutes, defaultValue: '{{count}}m ago' });
    const hours = Math.round(minutes / 60);
    if (hours < 48) return t('flow.ago.hours', { count: hours, defaultValue: '{{count}}h ago' });
    return t('flow.ago.days', { count: Math.round(hours / 24), defaultValue: '{{count}}d ago' });
  };
}
