import { ArrowRight, Check, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import ComputerChip from '@/modules/hub/ComputerChip';
import type { FlowDaySession, TopicsDigest } from '@/modules/flow/api';
import type { RowFocus } from '@/modules/flow/FlowMap';
import { ROW_ORDER, rowKind, type RowKind } from '@/modules/flow/layout';
import { ROW_TONE, rowLine } from '@/modules/flow/rows';
import { StatusMark, clockTime, useAgo } from '@/modules/flow/status';

/**
 * naru (2026-11-03; requirement: all three views must work well): the flow view's list
 * modes beside the project map — by status (what needs me now), by time (the day
 * as it went) and by topic (what the work was about, across projects). Rows are
 * the same in all three; the right panel shows the picked session as on the map.
 *
 * 2026-11-10 (flow river map): rows read like the map's — no boxes, the title in
 * body size, the question a session waits on in 치자 — and "정할 것" is its own
 * group in the status mode.
 */

export type FlowListMode = 'status' | 'time' | 'topic';

type Section = { key: string; title: string; hint?: string; sessions: FlowDaySession[] };

const KIND_TITLES: Record<RowKind, string> = { mine: 'Your turn', decide: 'To decide', running: 'Running', limit: 'Limit wait', scheduled: 'Scheduled', idle: 'Waiting' };

function byRecent(a: FlowDaySession, b: FlowDaySession) {
  return b.lastEndedAt.localeCompare(a.lastEndedAt);
}

const byUrgency = (a: FlowDaySession, b: FlowDaySession) => ROW_ORDER[rowKind(a)] - ROW_ORDER[rowKind(b)] || byRecent(a, b);

/** Sections for one mode. Exported for tests. */
export function buildSections(mode: FlowListMode, sessions: FlowDaySession[], topics: TopicsDigest | null, labels: {
  status: (kind: RowKind) => string;
  hour: (iso: string) => string;
  newSessions: string;
}): Section[] {
  if (mode === 'status') {
    return (Object.keys(ROW_ORDER) as RowKind[])
      .sort((a, b) => ROW_ORDER[a] - ROW_ORDER[b])
      .map((kind) => ({ key: kind, title: labels.status(kind), sessions: sessions.filter((item) => rowKind(item) === kind).sort(byRecent) }))
      .filter((section) => section.sessions.length > 0);
  }
  if (mode === 'time') {
    const sections: Section[] = [];
    for (const session of [...sessions].sort(byRecent)) {
      const hour = labels.hour(session.lastEndedAt);
      const last = sections[sections.length - 1];
      if (last && last.title === hour) last.sessions.push(session);
      else sections.push({ key: `h:${hour}`, title: hour, sessions: [session] });
    }
    return sections;
  }
  const byId = new Map(sessions.map((item) => [item.sessionId, item]));
  const placed = new Set<string>();
  const sections: Section[] = (topics?.topics ?? []).map((topic, index) => {
    const rows = topic.sessionIds.map((id) => byId.get(id)).filter((item): item is FlowDaySession => Boolean(item));
    rows.forEach((item) => placed.add(item.sessionId));
    return { key: `t:${index}:${topic.name}`, title: topic.name, hint: topic.line, sessions: rows.sort(byUrgency) };
  }).filter((section) => section.sessions.length > 0);
  // Sessions the last grouping did not see yet (it regroups at most every 10 minutes).
  const fresh = sessions.filter((item) => !placed.has(item.sessionId)).sort(byRecent);
  if (fresh.length) sections.push({ key: 'new', title: labels.newSessions, sessions: fresh });
  return sections;
}

function Row({ session, selected, dim, onSelect, onOpen, onDone }: {
  session: FlowDaySession;
  selected: boolean;
  dim: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const ago = useAgo();
  const kind = rowKind(session);
  const line = rowLine(session, kind);
  const asks = kind === 'mine' || kind === 'decide';
  const tag = kind === 'idle' ? null : t(`flow.row.${kind}`, { defaultValue: KIND_TITLES[kind] });
  return (
    <div
      role="button"
      tabIndex={0}
      data-naru="flow-row"
      data-kind={kind}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onKeyDown={(event) => { if (event.key === 'Enter') onSelect(); }}
      className={cn(
        'group relative flex cursor-pointer items-start gap-3 rounded-md px-3 py-2.5 outline-none transition-[background-color,opacity] focus-visible:ring-2 focus-visible:ring-ring',
        selected ? 'bg-accent shadow-[inset_3px_0_0_hsl(var(--foreground)/0.8)]' : 'hover:bg-accent/45',
        (dim || session.done) && 'opacity-50',
      )}
    >
      <StatusMark kind={kind} className="mt-1" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-[16px] font-semibold leading-6 text-foreground">{session.title || session.sessionId.slice(0, 8)}</span>
          <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">{clockTime(session.lastEndedAt)} · {ago(session.lastEndedAt)}</span>
        </div>
        {(line || tag) && (
          <div className="mt-0.5 flex min-w-0 items-start gap-2">
            {tag && <span className={cn('shrink-0 text-[13px] font-bold leading-[22px]', ROW_TONE[kind])}>{tag}</span>}
            <span className={cn('line-clamp-2 min-w-0 flex-1 break-words text-[14.5px] leading-[22px]', asks ? 'text-orange-900 dark:text-orange-100' : 'text-foreground/70')}>{line}</span>
          </div>
        )}
        <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[12.5px] text-muted-foreground">
          {session.computerName && <ComputerChip name={session.computerName} />}
          <span className="truncate font-heading text-[13.5px] text-foreground/75">{session.projectName}</span>
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1.5">
        {asks && (
          <Button
            size="sm"
            variant="outline"
            data-naru="flow-answer"
            onClick={(event) => { event.stopPropagation(); onOpen(); }}
            className="h-7 gap-1 border-orange-300 bg-orange-50 px-2.5 text-[13px] font-semibold text-orange-800 hover:bg-orange-100 hover:text-orange-900 dark:border-orange-400/40 dark:bg-orange-500/10 dark:text-orange-200 dark:hover:bg-orange-500/20 [&_svg]:size-3.5"
          >
            {t('flow.row.answer', { defaultValue: 'Answer' })}<ArrowRight />
          </Button>
        )}
        <button
          type="button"
          data-naru="flow-done"
          title={session.done ? t('flow.done.undoHint', { defaultValue: 'Show it again' }) : t('flow.done.hint', { defaultValue: 'Mark done and hide' })}
          onClick={(event) => { event.stopPropagation(); onDone(); }}
          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[12.5px] text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus:opacity-100 group-hover:opacity-100"
        >
          {session.done ? <RotateCcw className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
          {session.done ? t('flow.done.undo', { defaultValue: 'Show again' }) : t('flow.done.button', { defaultValue: 'Done' })}
        </button>
      </div>
    </div>
  );
}

export default function FlowList({ mode, sessions, topics, topicsBuilding, selectedSessionId, focus = null, onSelect, onOpenSession, onDone }: {
  mode: FlowListMode;
  sessions: FlowDaySession[];
  topics: TopicsDigest | null;
  topicsBuilding: boolean;
  selectedSessionId: string | null;
  focus?: RowFocus;
  onSelect: (session: FlowDaySession) => void;
  onOpenSession: (session: FlowDaySession) => void;
  onDone: (session: FlowDaySession) => void;
}) {
  const { t, i18n } = useTranslation();
  const sections = buildSections(mode, sessions, topics, {
    status: (kind) => t(`flow.list.kind.${kind}`, { defaultValue: KIND_TITLES[kind] }),
    hour: (iso) => new Intl.DateTimeFormat(i18n.language, { hour: 'numeric' }).format(new Date(iso)),
    newSessions: t('flow.list.newSessions', { defaultValue: 'Not grouped yet' }),
  });
  return (
    <div className="h-full overflow-y-auto break-keep pb-10 pl-6 pr-5 pt-5 [overflow-wrap:anywhere]" data-naru="flow-list" data-mode={mode}>
      <div className="max-w-[860px]">
        {mode === 'topic' && !topics && (
          <div className="mb-3 rounded-md bg-muted/60 px-3 py-2 text-[14px] text-muted-foreground">
            {topicsBuilding ? t('flow.list.topicsBuilding', { defaultValue: 'Grouping the day by topic…' }) : t('flow.list.topicsNone', { defaultValue: 'No topics yet.' })}
          </div>
        )}
        {sections.map((section) => (
          <section key={section.key} className="mb-6" data-naru="flow-section">
            <div className="mb-1.5 flex items-baseline gap-2 border-b border-border/70 px-1 pb-1.5">
              <h3 className="shrink-0 whitespace-nowrap font-heading text-[17px] font-semibold text-foreground">{section.title}</h3>
              <span className="shrink-0 text-[13px] text-muted-foreground">{section.sessions.length}</span>
              {section.hint && <span className="min-w-0 truncate text-[13.5px] text-muted-foreground">· {section.hint}</span>}
            </div>
            <div className="space-y-0.5">
              {section.sessions.map((session) => (
                <Row
                  key={session.sessionId}
                  session={session}
                  selected={session.sessionId === selectedSessionId}
                  dim={Boolean(focus) && rowKind(session) !== focus}
                  onSelect={() => onSelect(session)}
                  onOpen={() => onOpenSession(session)}
                  onDone={() => onDone(session)}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
