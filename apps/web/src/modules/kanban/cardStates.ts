import { CheckCircle2, CircleDot, Eye, Hourglass, MessageCircle, PauseCircle, type LucideIcon } from 'lucide-react';

import type { BoardState } from '@/modules/kanban/types';

/**
 * naru: how a session's board state looks in the sidebar mark and on the first
 * screen. The kanban tab that used to own these was removed on 2026-11-02
 * (specs/flow.md §8.7).
 */
export const COLUMN_ICONS: Record<BoardState, { icon: LucideIcon; tone: string }> = {
  approval_wait: { icon: PauseCircle, tone: 'text-amber-600 dark:text-amber-400' },
  review: { icon: Eye, tone: 'text-purple-600 dark:text-purple-400' },
  limit_wait: { icon: Hourglass, tone: 'text-orange-600 dark:text-orange-400' },
  running: { icon: CircleDot, tone: 'text-blue-600 dark:text-blue-400' },
  idle: { icon: MessageCircle, tone: 'text-muted-foreground' },
  done: { icon: CheckCircle2, tone: 'text-emerald-600 dark:text-emerald-400' },
};

export const COLUMN_LABELS: Record<BoardState, string> = {
  approval_wait: 'Waiting on you',
  review: 'To review',
  limit_wait: 'Limit wait',
  running: 'Running',
  idle: 'Next step',
  done: 'Done',
};

/**
 * The states that are live events: a turn running, waiting on a question or
 * approval, or on the usage limit. The kanban's own states ("to review",
 * "done", "next step") are not shown any more — the flow view replaces them.
 */
export const LIVE_STATES: ReadonlySet<BoardState> = new Set<BoardState>(['approval_wait', 'limit_wait', 'running']);
