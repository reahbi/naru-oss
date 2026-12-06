import type { TFunction } from 'i18next';

/**
 * naru (M11, docs/specs/everyday-flow.md §5.2): the `flow` field the server puts
 * on every session-list row (server/modules/flow/session-flow.ts). Absent from
 * computers on older code — then no line is drawn.
 */
export type SessionFlowLineKind = 'mine' | 'running' | 'scheduled' | 'decide' | 'status' | 'preview';

export type SessionFlow = {
  status?: string;
  waiting?: string | null;
  /** The whole Korean line (the phone shows it as is). */
  line?: string | null;
  lineKind?: SessionFlowLineKind | null;
  /** The part after the prefix, so the screen can say the prefix in its own language. */
  lineText?: string | null;
  scheduledAt?: string | null;
  repeat?: { kind: 'daily' | 'weekdays'; time: string } | null;
  at?: string | null;
};

export type SessionFlowLine = { text: string; tone: 'muted' | 'decide' | 'mine' };

const pad2 = (value: number) => String(value).padStart(2, '0');
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** "08:00" today, "내일 08:00", "11/6 08:00" later, "매일 08:00" / "평일 08:00" for a clock repeat. */
export function scheduleWhenLabel(flow: SessionFlow, now: Date, t: TFunction): string | null {
  if (flow.repeat?.time) {
    return flow.repeat.kind === 'weekdays'
      ? t('sessionFlow.weekdays', { time: flow.repeat.time, defaultValue: 'Weekdays {{time}}' })
      : t('sessionFlow.daily', { time: flow.repeat.time, defaultValue: 'Daily {{time}}' });
  }
  if (!flow.scheduledAt) return null;
  const date = new Date(flow.scheduledAt);
  if (Number.isNaN(date.getTime())) return null;
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const days = Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
  if (days <= 0) return time;
  if (days === 1) return t('sessionFlow.tomorrow', { time, defaultValue: 'Tomorrow {{time}}' });
  return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}

/** The muted line under a session title, or null when the server sent none. */
export function sessionFlowLine(flow: SessionFlow | null | undefined, now: Date, t: TFunction): SessionFlowLine | null {
  if (!flow || typeof flow !== 'object') return null;
  const text = typeof flow.lineText === 'string' ? flow.lineText.trim() : '';
  switch (flow.lineKind) {
    case 'mine':
      return text ? { text, tone: 'mine' } : null;
    case 'running':
      return {
        text: text
          ? t('sessionFlow.running', { text, defaultValue: 'Working: {{text}}' })
          : t('sessionFlow.runningBare', { defaultValue: 'Working' }),
        tone: 'muted',
      };
    case 'scheduled': {
      const when = scheduleWhenLabel(flow, now, t);
      return when ? { text: t('sessionFlow.scheduled', { when, defaultValue: 'Scheduled · {{when}}' }), tone: 'muted' } : null;
    }
    case 'decide':
      return text ? { text: t('sessionFlow.decide', { text, defaultValue: 'To decide: {{text}}' }), tone: 'decide' } : null;
    case 'status':
    case 'preview':
      return text ? { text, tone: 'muted' } : null;
    default: {
      // A newer server's kind this screen does not know: its Korean line as is.
      const line = typeof flow.line === 'string' ? flow.line.trim() : '';
      return line ? { text: line, tone: 'muted' } : null;
    }
  }
}
