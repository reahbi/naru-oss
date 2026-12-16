import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, GitMerge, RefreshCw, RotateCcw, Wand2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useThemeWords } from '@/shared/context/UiStyleContext';
import { safeHttpUrl } from '@/shared/safeUrl';
import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import ComputerChip from '@/modules/hub/ComputerChip';
import { useBoardCard } from '@/modules/kanban';
import { flowApi, type FlowDaySession, type FlowTurn } from '@/modules/flow/api';
import type { FlowSelection } from '@/modules/flow/FlowMap';
import { LOCAL_COMPUTER, ROW_ORDER, needsUser, projectKey, rowKind, type ComputerGroup, type FlowModel, type ProjectGroup } from '@/modules/flow/layout';
import { ROW_TONE, rowLine } from '@/modules/flow/rows';
import { KindIcon, StatusMark, clockTime, useAgo } from '@/modules/flow/status';
import { useComputerDigest, useFlowSession, useOverallDigest, useProjectDigest } from '@/modules/flow/useFlowData';
import YesterdayBriefing from '@/modules/flow/YesterdayBriefing';
import { OriginMarks } from '@/modules/flow/FlowMap';
import { useSessionOrigin, type SessionOrigin } from '@/modules/flow/origins';
import QuickAnswer from '@/modules/flow/QuickAnswer';
import { useWorktreeStatus } from '@/shared/hooks/useWorktreeStatus';

/**
 * naru (M10, docs/specs/flow.md §8.4): the right side — the level that was
 * picked, in detail. Until a summary or digest exists, the free previews
 * stand in, so the panel never waits on a model.
 *
 * 2026-11-10 (flow river map): lines on paper instead of cards. The whole day reads
 * top-down as what waits on you (with [답하기]), what is moving, then each
 * project's day in one line; every other level starts with "‹ 오늘 한눈에".
 */

type PanelProps = {
  model: FlowModel;
  date: string;
  /** The day shown is today (labels say "today"). */
  isToday: boolean;
  selection: FlowSelection;
  onSelect: (selection: FlowSelection) => void;
  onOpenSession: (sessionId: string) => void;
  /** "완료·숨기기" (and its undo). */
  onDone?: (sessionId: string, done: boolean) => void;
  /** M11 §5.7: a turn row opens the chat at that turn (falls back to opening the session). */
  onOpenTurn?: (sessionId: string, turn: FlowTurn) => void;
  /** M11 §5.7: the turn the chat's "흐름에서 보기" asked for, picked out once the session panel shows it. */
  focusTurn?: { sessionId: string; turnIndex: number | null; at: number } | null;
  /** 2026-12-02 "어제 정리": opens another day on the map. */
  onOpenDay?: (date: string) => void;
};

const byUrgency = (a: FlowDaySession, b: FlowDaySession) => ROW_ORDER[rowKind(a)] - ROW_ORDER[rowKind(b)] || b.lastEndedAt.localeCompare(a.lastEndedAt);

function SectionTitle({ children, className }: { children: React.ReactNode; className?: string }) {
  return <h3 className={cn('mb-1 mt-7 flex items-center gap-2 text-[14px] font-bold text-foreground/85 first:mt-0', className)}>{children}</h3>;
}

function Lead({ text, pending }: { text: string | null | undefined; pending?: boolean }) {
  const { t } = useTranslation();
  return (
    <p className="text-[15.5px] leading-[1.7] text-foreground/90" data-naru="flow-sentence">
      {text || <span className="text-muted-foreground">{pending ? t('flow.panel.building', { defaultValue: 'Writing the summary…' }) : t('flow.panel.noSummary', { defaultValue: 'No summary yet — the latest replies are shown.' })}</span>}
    </p>
  );
}

function Footer({ madeAt, building, onRebuild }: { madeAt: string | null; building: boolean; onRebuild: () => Promise<void> }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  return (
    <div className="mt-8 flex items-center justify-between border-t border-border/70 pt-3 text-[12.5px] text-muted-foreground">
      <span>{madeAt ? t('flow.panel.madeAt', { time: clockTime(madeAt), defaultValue: 'Made at {{time}}' }) : ''}{building ? ` · ${t('flow.panel.building', { defaultValue: 'Writing the summary…' })}` : ''}</span>
      <Button variant="ghost" size="sm" className="h-8" disabled={busy || building} onClick={() => { setBusy(true); void onRebuild().finally(() => setBusy(false)); }}>
        <RefreshCw className={cn((busy || building) && 'animate-spin')} />
        {t('flow.panel.rebuild', { defaultValue: 'Summarize again' })}
      </Button>
    </div>
  );
}

const selectionOf = (session: FlowDaySession): FlowSelection => {
  const computerId = session.computerId ?? LOCAL_COMPUTER;
  return { level: 'session', computerId, projectKey: projectKey(computerId, session.projectPath), sessionId: session.sessionId };
};

/** One thing that waits on the user: its question, where it is, and [답하기]. */
function WaitingItem({ session, showProject, onSelect, onOpenSession }: { session: FlowDaySession; showProject: boolean; onSelect: (selection: FlowSelection) => void; onOpenSession: (sessionId: string) => void }) {
  const { t } = useTranslation();
  const ago = useAgo();
  const kind = rowKind(session);
  const [answering, setAnswering] = useState(false);
  return (
    <div className="border-t border-border/70 py-3" data-naru="flow-waiting">
    <div className="flex items-start gap-3">
      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onSelect(selectionOf(session))}>
        <span className="line-clamp-3 text-[15px] leading-[1.6] text-foreground">
          {kind === 'mine' && <span className={cn('mr-1.5 font-bold', ROW_TONE.mine)}>{t('flow.row.mine', { defaultValue: 'Your turn' })}</span>}
          {rowLine(session, kind)}
        </span>
        <span className="mt-1 block truncate text-[12.5px] text-muted-foreground">
          {[showProject ? session.projectName : null, session.title, ago(session.lastEndedAt)].filter(Boolean).join(' · ')}
        </span>
      </button>
      <Button size="sm" variant={answering ? 'outline' : 'default'} aria-expanded={answering} className="h-8 shrink-0 gap-1 px-3 text-[13px] font-semibold [&_svg]:size-3.5" data-naru="flow-answer" onClick={() => setAnswering((value) => !value)}>
        {t('flow.row.answer', { defaultValue: 'Answer' })}{answering ? <ChevronDown /> : <ArrowRight />}
      </Button>
    </div>
    {answering && <QuickAnswer session={session} onOpenSession={onOpenSession} />}
    </div>
  );
}

/**
 * 2026-11-29: a session working in a git worktree shows how it stands against the original
 * and offers [원본에 합치기] — the same one-line request as the chat's button; Claude does
 * the merge by its worktree instructions.
 */
function WorktreeStrip({ sessionId, origin, running }: { sessionId: string; origin: SessionOrigin; running: boolean }) {
  const { t } = useTranslation();
  const { status, reload } = useWorktreeStatus(origin.worktree?.project.projectId ?? null, running);
  const [asked, setAsked] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  if (!origin.worktree) return null;
  const merged = Boolean(status?.merged);
  const changed = status?.changedFileCount ?? 0;
  const line = merged
    ? t('worktree.merged', { ns: 'chat', defaultValue: 'Merged into the original' })
    : status
      ? (changed > 0 ? t('worktree.changed', { ns: 'chat', count: changed, defaultValue: 'Working in a worktree · {{count}} files changed' }) : t('worktree.untouched', { ns: 'chat', defaultValue: 'Working in a worktree · nothing changed yet' }))
      : t('worktree.working', { ns: 'chat', defaultValue: 'Working in a worktree' });
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 rounded-md border border-border bg-card/60 px-3.5 py-2.5" data-naru="flow-worktree">
      <span className="min-w-0 flex-1 text-[13.5px] text-foreground/85"><span className="font-semibold">{origin.worktree.name}</span> · {line}</span>
      {merged ? (
        <Check aria-hidden className="h-4 w-4 text-emerald-600" />
      ) : asked === 'sent' ? (
        <span className="text-[13px] font-semibold text-emerald-700 dark:text-emerald-300">{t('flow.worktree.asked', { defaultValue: 'Asked to merge — Claude reports when it is done.' })}</span>
      ) : (
        <Button
          size="sm"
          className="h-8 gap-1.5 text-[13px] font-semibold"
          data-naru="flow-merge"
          disabled={running || changed === 0 || asked === 'sending'}
          title={running ? t('worktree.mergeAfterTurn', { ns: 'chat', defaultValue: 'You can press it when this turn ends' }) : undefined}
          onClick={() => {
            setAsked('sending');
            void flowApi.reply(sessionId, t('worktree.mergeRequest', { ns: 'chat', defaultValue: 'Merge this worktree into the original.' })).then((result) => {
              setAsked(result.ok ? 'sent' : 'failed');
              reload();
            });
          }}
        >
          <GitMerge />{t('worktree.merge', { ns: 'chat', defaultValue: 'Merge into the original' })}
        </Button>
      )}
      {asked === 'failed' && <span className="w-full text-[12.5px] text-destructive">{t('flow.quick.failed', { defaultValue: 'Could not send it. Try again, or answer in the chat.' })}</span>}
    </div>
  );
}

function WaitingList({ sessions, showProject, onSelect, onOpenSession }: { sessions: FlowDaySession[]; showProject: boolean; onSelect: (selection: FlowSelection) => void; onOpenSession: (sessionId: string) => void }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  if (!sessions.length) return null;
  const shown = all ? sessions : sessions.slice(0, 3);
  return (
    <>
      <SectionTitle className="text-orange-800 dark:text-orange-200"><StatusMark kind="decide" className="h-3.5 w-3.5" />{t('flow.panel.toDecideSection', { defaultValue: 'Waiting on you' })}<span className="font-semibold text-orange-700 dark:text-orange-300">{sessions.length}</span></SectionTitle>
      {shown.map((session) => <WaitingItem key={session.sessionId} session={session} showProject={showProject} onSelect={onSelect} onOpenSession={onOpenSession} />)}
      {sessions.length > 3 && (
        <button type="button" onClick={() => setAll((value) => !value)} className="flex w-full items-center gap-1.5 border-t border-border/70 py-2.5 text-left text-[13.5px] text-muted-foreground hover:text-foreground">
          <ChevronDown className={cn('h-4 w-4 transition-transform', all && 'rotate-180')} />
          {all ? t('flow.panel.less', { defaultValue: 'Show fewer' }) : t('flow.panel.more', { count: sessions.length - 3, defaultValue: '{{count}} more' })}
        </button>
      )}
    </>
  );
}

function MovingList({ sessions, onSelect }: { sessions: FlowDaySession[]; onSelect: (selection: FlowSelection) => void }) {
  const { t } = useTranslation();
  const words = useThemeWords();
  if (!sessions.length) return null;
  return (
    <>
      <SectionTitle>{words.word('flowOnRiver') ?? (words.voice === 'sumuk' ? t('flow.panel.onRiver', { defaultValue: 'On the water' }) : t('flow.panel.moving', { defaultValue: 'Moving now' }))}<span className="font-semibold text-muted-foreground">{sessions.length}</span></SectionTitle>
      {sessions.map((session) => {
        const kind = rowKind(session);
        return (
          <button key={session.sessionId} type="button" onClick={() => onSelect(selectionOf(session))} className="flex w-full items-center gap-3 border-t border-border/70 py-2.5 text-left hover:bg-accent/40">
            <StatusMark kind={kind} />
            <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-foreground">{session.title || session.sessionId.slice(0, 8)}</span>
            <span className={cn('shrink-0 text-[12.5px]', ROW_TONE[kind])}>{session.projectName} · {t(`flow.row.${kind}`, { defaultValue: kind })}</span>
          </button>
        );
      })}
    </>
  );
}

/** "‹ 오늘 한눈에 / 맥 · mainbridge" at the top of every level below the whole day. */
function PanelNav({ model, selection, isToday, onSelect }: Pick<PanelProps, 'model' | 'selection' | 'isToday' | 'onSelect'>) {
  const { t } = useTranslation();
  if (selection.level === 'all') return null;
  const computer = model.computers.find((item) => item.id === selection.computerId) ?? null;
  const project = selection.level !== 'computer' && computer ? computer.projects.find((item) => item.key === selection.projectKey) ?? null : null;
  const crumbs: Array<{ label: string; target: FlowSelection }> = [];
  if (computer && model.multipleComputers && selection.level !== 'computer') crumbs.push({ label: computer.name, target: { level: 'computer', computerId: computer.id } });
  if (project && selection.level === 'session') crumbs.push({ label: project.name, target: { level: 'project', computerId: project.computerId, projectKey: project.key } });
  return (
    <div className="-ml-2 mb-4 flex min-w-0 items-center gap-1" data-naru="flow-panel-nav">
      <Button variant="ghost" size="sm" data-naru="flow-back" className="h-8 shrink-0 gap-0.5 px-2 text-[14px] font-semibold" onClick={() => onSelect({ level: 'all' })}>
        <ChevronLeft />{isToday ? t('flow.panel.back', { defaultValue: 'Today at a glance' }) : t('flow.panel.dayBack', { defaultValue: 'That day at a glance' })}
      </Button>
      {crumbs.map((crumb) => (
        <span key={crumb.label} className="flex min-w-0 items-center gap-1">
          <span className="text-muted-foreground/60">/</span>
          <button type="button" onClick={() => onSelect(crumb.target)} className="min-w-0 truncate rounded px-1.5 py-1 text-[13.5px] text-muted-foreground hover:bg-accent hover:text-foreground">{crumb.label}</button>
        </span>
      ))}
      <kbd className="ml-auto shrink-0 rounded border border-border px-1.5 py-px font-sans text-[11.5px] text-muted-foreground" title={t('flow.panel.escHint', { defaultValue: 'Esc goes up one level' })}>Esc</kbd>
    </div>
  );
}

/** Overall or one computer: what waits on you, what moves, and each project's day (§8.4 "오늘 한눈에"). */
function OverviewPanel({ model, date, isToday, selection, onSelect, onOpenSession, onOpenDay, computer }: PanelProps & { computer: ComputerGroup | null }) {
  const { t, i18n } = useTranslation();
  const words = useThemeWords();
  const journal = words.word('flowJournal') ?? (words.voice === 'sumuk' ? t('flow.panel.journal', { defaultValue: 'Ferry log' }) : null);
  const remoteId = computer && !computer.isLocal ? computer.id : null;
  const computerView = useComputerDigest(computer ? date : null, remoteId);
  const overallView = useOverallDigest(computer ? null : date);
  const view = computer ? computerView.view : overallView.view;
  const computers = computer ? [computer] : model.computers;
  // Lines per (computer, project): this computer's from its day, another's from the overall (or its own) day.
  const linesByKey = new Map<string, { line: string; waiting: string[] }>();
  if (computer) {
    for (const item of computerView.view?.digest?.projects ?? []) linesByKey.set(`${computer.id}|${item.projectPath}`, item);
  } else {
    for (const day of overallView.view?.digest?.computers ?? []) {
      for (const item of day.digest?.projects ?? []) linesByKey.set(`${day.computerId ?? LOCAL_COMPUTER}|${item.projectPath}`, item);
    }
  }
  const rows = computers.flatMap((item) => item.projects.map((project) => ({ computer: item, project })));
  const sessions = rows.flatMap((row) => row.project.sessions);
  const waiting = sessions.filter(needsUser).sort(byUrgency);
  const moving = sessions.filter((session) => ['running', 'limit', 'scheduled'].includes(rowKind(session))).sort(byUrgency);
  const title = computer && model.multipleComputers
    ? t('flow.panel.computerToday', { name: computer.name, defaultValue: '{{name}} today' })
    : isToday ? t('flow.panel.overview', { defaultValue: 'Today at a glance' }) : t('flow.panel.dayOverview', { defaultValue: 'That day at a glance' });
  const [year, month, day] = date.split('-').map(Number);
  const dayText = new Intl.DateTimeFormat(i18n.language, { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date(year, month - 1, day, 12));
  const lead = rows.length === 0
    ? ''
    : isToday
      ? (waiting.length
        ? t('flow.panel.lead', { projects: rows.length, sessions: sessions.length, waiting: waiting.length, defaultValue: '{{sessions}} sessions ran in {{projects}} projects; {{waiting}} wait on you.' })
        : t('flow.panel.leadCalm', { projects: rows.length, sessions: sessions.length, defaultValue: '{{sessions}} sessions ran in {{projects}} projects; nothing waits on you.' }))
      : t('flow.panel.leadPast', { projects: rows.length, sessions: sessions.length, defaultValue: '{{sessions}} sessions ran in {{projects}} projects that day.' });
  return (
    <div data-naru="flow-panel-overview">
      <PanelNav model={model} selection={selection} isToday={isToday} onSelect={onSelect} />
      <div className="text-[13px] text-muted-foreground">{dayText}{journal ? ` · ${journal}` : ''}</div>
      <h2 className="mb-2 mt-0.5 font-heading text-[26px] font-semibold leading-9 text-foreground">{title}</h2>
      {lead && <p className="text-[15.5px] leading-[1.7] text-foreground/90" data-naru="flow-lead">{lead}</p>}
      {isToday && !computer && <YesterdayBriefing onOpenDay={onOpenDay} />}

      <WaitingList sessions={waiting} showProject onSelect={onSelect} onOpenSession={onOpenSession} />
      <MovingList sessions={moving} onSelect={onSelect} />

      <SectionTitle>{t('flow.panel.byProject', { defaultValue: 'Each project today' })}<span className="text-[12.5px] font-normal text-muted-foreground">· {t('flow.panel.byProjectHint', { defaultValue: 'click for its day' })}</span></SectionTitle>
      <div>
        {rows.map(({ computer: owner, project }) => {
          const digestRow = project.projectPath ? linesByKey.get(`${owner.id}|${project.projectPath}`) : undefined;
          const recent = project.sessions[0];
          const quiet = project.counts.sessions === project.counts.quiet;
          return (
            <button
              key={project.key}
              type="button"
              data-naru="flow-panel-project-row"
              onClick={() => onSelect({ level: 'project', computerId: project.computerId, projectKey: project.key })}
              className={cn('group block w-full border-t border-border/70 py-3 text-left hover:bg-accent/40', quiet && 'opacity-75')}
            >
              <div className="flex items-baseline gap-2">
                {!owner.isLocal && <ComputerChip name={owner.name} />}
                <span className="min-w-0 truncate font-heading text-[17.5px] font-semibold text-foreground">{project.name}</span>
                {project.counts.mine + project.counts.decide > 0 && <span className={cn('shrink-0 text-[12.5px] font-semibold', ROW_TONE.decide)}>{t('flow.count.decide', { count: project.counts.mine + project.counts.decide, defaultValue: 'To decide {{count}}' })}</span>}
                {project.counts.running > 0 && <span className={cn('shrink-0 text-[12.5px]', ROW_TONE.running)}>{t('flow.count.running', { count: project.counts.running, defaultValue: 'Running {{count}}' })}</span>}
                <span className="ml-auto shrink-0 text-[12.5px] text-muted-foreground">{t('flow.map.sessions', { count: project.counts.sessions, defaultValue: '{{count}} sessions' })}</span>
                <ChevronRight className="h-4 w-4 shrink-0 self-center text-muted-foreground/70 group-hover:text-foreground" />
              </div>
              <div className="mt-1 line-clamp-3 text-[14px] leading-[1.6] text-foreground/80">{digestRow?.line || (recent ? rowLine(recent) : '')}</div>
            </button>
          );
        })}
        {rows.length === 0 && <div className="text-[14px] text-muted-foreground">{t('flow.panel.empty', { defaultValue: 'No work on this day.' })}</div>}
      </div>
      <Footer
        madeAt={view?.madeAt ?? null}
        building={Boolean(view?.building)}
        onRebuild={async () => {
          if (computer) { const next = await flowApi.rebuildComputer(date, remoteId); if (next) computerView.setView(next); }
          else { const next = await flowApi.rebuildOverall(date); if (next) overallView.setView(next); }
        }}
      />
    </div>
  );
}

/** One project's day (§8.4 "프로젝트 상세"). */
function ProjectPanel({ project, owner, model, date, isToday, selection, onSelect, onOpenSession }: PanelProps & { project: ProjectGroup; owner: ComputerGroup }) {
  const { t } = useTranslation();
  // Another computer's project is answered by that computer (the hub routes by the project id).
  const { view, setView } = useProjectDigest(project.projectId, project.projectPath, date);
  const digest = view?.digest ?? null;
  const linesBySession = new Map((digest?.sessions ?? []).map((item) => [item.sessionId, item.lines]));
  const waiting = project.sessions.filter(needsUser).sort(byUrgency);
  return (
    <div data-naru="flow-panel-project">
      <PanelNav model={model} selection={selection} isToday={isToday} onSelect={onSelect} />
      <div className="flex items-center gap-2 text-[13px] text-muted-foreground">{t('flow.panel.projectKicker', { defaultValue: 'Project' })}{model.multipleComputers && <ComputerChip name={owner.name} />}</div>
      <h2 className="mb-2 mt-0.5 font-heading text-[26px] font-semibold leading-9 text-foreground">{project.name}</h2>
      <Lead text={digest?.sentence} pending={Boolean(view?.building)} />
      <WaitingList sessions={waiting} showProject={false} onSelect={onSelect} onOpenSession={onOpenSession} />
      <SectionTitle>{t('flow.panel.sessionsToday', { defaultValue: 'Today, by session' })}<span className="font-semibold text-muted-foreground">{project.sessions.length}</span></SectionTitle>
      <div>
        {project.sessions.map((session) => {
          const kind = rowKind(session);
          return (
            <button
              key={session.sessionId}
              type="button"
              onClick={() => onSelect({ level: 'session', computerId: project.computerId, projectKey: project.key, sessionId: session.sessionId })}
              className="block w-full border-t border-border/70 py-3 text-left hover:bg-accent/40"
            >
              <div className="flex items-center gap-2.5">
                <StatusMark kind={kind} />
                <span className="min-w-0 flex-1 truncate text-[15.5px] font-semibold text-foreground">{session.title || session.sessionId.slice(0, 8)}</span>
                <span className="shrink-0 text-[12.5px] tabular-nums text-muted-foreground">{clockTime(session.firstStartedAt)}–{clockTime(session.lastEndedAt)}</span>
              </div>
              <div className="mt-1 space-y-0.5 pl-[26px] text-[14px] leading-[1.6] text-foreground/80">
                {(linesBySession.get(session.sessionId) ?? [rowLine(session, kind)]).filter(Boolean).map((line) => <div key={line}>{line}</div>)}
              </div>
            </button>
          );
        })}
      </div>
      {Boolean(digest?.decisions.length) && (
        <>
          <SectionTitle>{t('flow.panel.decisions', { defaultValue: 'Decided today' })}</SectionTitle>
          <ul className="list-disc space-y-1.5 pl-5 text-[14.5px] leading-[1.6] text-foreground">{digest!.decisions.map((item) => <li key={item}>{item}</li>)}</ul>
        </>
      )}
      {Boolean(digest?.outputs.length) && (
        <>
          <SectionTitle>{t('flow.panel.outputs', { defaultValue: 'Results' })}</SectionTitle>
          <ul className="list-disc space-y-1.5 pl-5 text-[14.5px] leading-[1.6] text-foreground">{digest!.outputs.map((item) => <li key={item}>{item}</li>)}</ul>
        </>
      )}
      {project.projectId && (
        <Footer madeAt={view?.madeAt ?? null} building={Boolean(view?.building)} onRebuild={async () => { const next = await flowApi.rebuildProject(project.projectId!, date); if (next) setView(next); }} />
      )}
    </div>
  );
}

type TopicBlock = { name: string; turns: FlowTurn[]; line: string };

/** Turns grouped by the summary's topics; turns not summarized yet join the last topic. */
function groupTurns(turns: FlowTurn[], topics: Array<{ name: string; fromTurn: number; toTurn: number; line: string }>, fallbackName: string): TopicBlock[] {
  if (topics.length === 0) return [{ name: fallbackName, turns, line: '' }];
  const blocks: TopicBlock[] = topics.map((topic) => ({ name: topic.name, turns: [], line: topic.line }));
  for (const turn of turns) {
    let index = topics.findIndex((topic, position) => turn.index >= topic.fromTurn && (turn.index <= topic.toTurn || position === topics.length - 1));
    if (index < 0) index = turn.index < topics[0].fromTurn ? 0 : topics.length - 1;
    blocks[index].turns.push(turn);
  }
  return blocks.filter((block) => block.turns.length > 0);
}

/** One turn on the session's timeline: time, a dot on the line, what it did. */
function TurnRow({ turn, onOpen, highlighted = false }: { turn: FlowTurn; onOpen: () => void; highlighted?: boolean }) {
  const { t } = useTranslation();
  // Only web addresses become links (security-hardening B6).
  const links = (turn.links ?? []).map(safeHttpUrl).filter((link): link is string => Boolean(link));
  const asks = turn.waiting === 'confirm' || turn.waiting === 'question' || turn.waiting === 'approval';
  return (
    <div className={cn('relative rounded-md transition-colors', highlighted && 'bg-primary/10 ring-1 ring-primary/40')} data-naru="flow-turn-row" data-turn-index={turn.index} data-highlighted={highlighted || undefined}>
      <button type="button" onClick={onOpen} className="relative flex w-full gap-3 rounded-md py-2 pr-2 text-left hover:bg-accent/45" data-naru="flow-turn" title={t('flow.panel.openTurn', { defaultValue: 'Open this turn in the chat' })}>
        <span className="w-11 shrink-0 pl-1 pt-0.5 text-[13px] tabular-nums text-muted-foreground">{clockTime(turn.startedAt)}</span>
        <span aria-hidden className={cn('relative z-[1] mt-[7px] h-[9px] w-[9px] shrink-0 border-[1.5px] bg-background', asks ? 'rotate-45 border-orange-500 bg-orange-500' : 'rounded-full border-muted-foreground/70')} />
        <span className="min-w-0 flex-1">
          <span className="flex items-start gap-1.5">
            <KindIcon kind={turn.kind} className="mt-[3px]" />
            <span className="text-[15px] font-semibold leading-snug text-foreground">
              {turn.head || turn.preview || turn.ask.slice(0, 60)}
              {turn.outcome === 'stopped' && <span className="ml-1.5 text-[12.5px] font-normal text-muted-foreground">({t('flow.outcome.stopped', { defaultValue: 'stopped' })})</span>}
              {(turn.outcome === 'error' || turn.outcome === 'limit') && <span className="ml-1.5 text-[12.5px] font-normal text-amber-600">({t(`flow.outcome.${turn.outcome}`, { defaultValue: turn.outcome })})</span>}
            </span>
          </span>
          <span className="mt-0.5 block text-[14px] leading-[1.6] text-foreground/70">{turn.head ? turn.body : `${t('flow.panel.ask', { defaultValue: 'Asked' })}: ${turn.ask.slice(0, 90)}`}</span>
        </span>
      </button>
      {/* §5.8 "결과물": the turn's preview addresses, also in the flow. */}
      {links.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pb-2 pl-[4.6rem] pr-2" data-naru="flow-turn-links">
          {links.map((link) => (
            <a key={link} href={link} target="_blank" rel="noopener noreferrer" title={link} className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-[12.5px] text-foreground hover:bg-accent">
              <ArrowUpRight className="h-3 w-3 shrink-0" aria-hidden />
              <span className="min-w-0 truncate">{hostOf(link)}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function hostOf(link: string): string {
  try {
    return new URL(link).host;
  } catch {
    return link;
  }
}

/** One session (§8.4 "세션 상세"): what it waits on, where it stands, then its flow by topic. */
function SessionPanel({ sessionId, onOpenSession, onOpenTurn, onDone, model, isToday, selection, onSelect, focusTurn }: PanelProps & { sessionId: string }) {
  const { t } = useTranslation();
  const { detail, reload } = useFlowSession(sessionId);
  const card = useBoardCard(sessionId);
  const [openTopics, setOpenTopics] = useState<Set<number>>(new Set());
  const [retitling, setRetitling] = useState(false);
  const blocks = useMemo(() => (detail ? groupTurns(detail.turns, detail.summary?.topics ?? [], detail.summary?.title ?? detail.title ?? '') : []), [detail]);
  const daySession = model.computers.flatMap((computer) => computer.projects.flatMap((project) => project.sessions)).find((session) => session.sessionId === sessionId);
  const origin = useSessionOrigin(daySession ?? (detail ? { sessionId, projectPath: detail.projectPath } : null));
  // §5.7: the chat's "흐름에서 보기" picks out its turn — its topic opens, it scrolls into view and glows a moment.
  const [highlightTurn, setHighlightTurn] = useState<number | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const handledFocus = useRef<number | null>(null);
  useEffect(() => {
    if (!focusTurn || focusTurn.sessionId !== sessionId || focusTurn.turnIndex === null || !detail || handledFocus.current === focusTurn.at) return;
    handledFocus.current = focusTurn.at;
    const blockIndex = blocks.findIndex((block) => block.turns.some((turn) => turn.index === focusTurn.turnIndex));
    if (blockIndex < 0) return;
    setOpenTopics((previous) => new Set(previous).add(blockIndex));
    setHighlightTurn(focusTurn.turnIndex);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      panelRef.current?.querySelector(`[data-turn-index="${focusTurn.turnIndex}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }));
  }, [blocks, detail, focusTurn, sessionId]);
  useEffect(() => {
    if (highlightTurn === null) return undefined;
    const timer = window.setTimeout(() => setHighlightTurn(null), 2500);
    return () => window.clearTimeout(timer);
  }, [highlightTurn]);
  if (!detail) {
    return (
      <div data-naru="flow-panel-session">
        <PanelNav model={model} selection={selection} isToday={isToday} onSelect={onSelect} />
        <div className="text-[14px] text-muted-foreground">{t('flow.panel.loading', { defaultValue: 'Loading…' })}</div>
      </div>
    );
  }
  const manualName = detail.nameSource === 'manual';
  const kind = daySession ? rowKind(daySession) : detail.status === 'mine' ? 'mine' : detail.status;
  const asks = kind === 'mine' || kind === 'decide';
  const waitingText = asks ? (detail.summary?.waiting || daySession?.waitingFor || (daySession ? rowLine(daySession, kind) : '')) : null;
  const checklist = card?.checklist ?? [];
  const first = detail.turns[0];
  const last = detail.turns[detail.turns.length - 1];
  return (
    <div data-naru="flow-panel-session" ref={panelRef}>
      <PanelNav model={model} selection={selection} isToday={isToday} onSelect={onSelect} />
      <div className="text-[13px] text-muted-foreground">
        {[detail.projectName, first && last ? `${clockTime(first.startedAt)}–${detail.status === 'running' ? t('flow.panel.now', { defaultValue: 'now' }) : clockTime(last.endedAt)}` : null, t('flow.panel.turnCount', { count: detail.turns.length, defaultValue: '{{count}} turns' })].filter(Boolean).join(' · ')}
      </div>
      <h2 className="mb-3 mt-0.5 font-heading text-[25px] font-semibold leading-[1.35] text-foreground">{detail.title || sessionId.slice(0, 8)}</h2>
      {(origin.worktree || origin.mailbox) && (
        <div className="-mt-1.5 mb-3 flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground">
          <OriginMarks origin={origin} />
          {origin.mailbox && <span className="min-w-0 truncate">“{origin.mailbox.title}”</span>}
        </div>
      )}

      {asks && waitingText && (
        <div className="mb-4 rounded-md border border-orange-300/80 bg-orange-50 px-4 py-3.5 dark:border-orange-400/35 dark:bg-orange-500/10" data-naru="flow-session-decide">
          <div className={cn('flex items-center gap-2 text-[13px] font-bold', ROW_TONE[kind])}><StatusMark kind={kind} className="h-3.5 w-3.5" />{t(`flow.row.${kind}`, { defaultValue: 'To decide' })}</div>
          <p className="mt-1.5 text-[15.5px] leading-[1.65] text-orange-950 dark:text-orange-50">{waitingText}</p>
          {daySession ? (
            <QuickAnswer key={`${sessionId}:${daySession.latest?.index ?? -1}`} session={daySession} onOpenSession={onOpenSession} />
          ) : (
            <Button size="sm" className="mt-3 h-9 gap-1.5 px-3.5 text-[13.5px] font-semibold" data-naru="flow-answer" onClick={() => onOpenSession(sessionId)}>
              {t('flow.panel.answerInChat', { defaultValue: 'Answer in the chat' })}<ArrowRight />
            </Button>
          )}
        </div>
      )}

      <div className="grid grid-cols-[3rem_1fr] gap-x-3 gap-y-2 text-[14.5px] leading-[1.6]" data-naru="flow-session-state">
        <span className={cn('pt-px text-[13px] font-bold', kind === 'running' ? ROW_TONE.running : 'text-muted-foreground')}>{t('flow.panel.stateNow', { defaultValue: 'Now' })}</span>
        <span className="text-foreground/90">{detail.summary?.status || (daySession ? rowLine(daySession, kind === 'mine' || kind === 'decide' ? 'idle' : kind) : '') || t('flow.panel.noSummary', { defaultValue: 'No summary yet — the latest replies are shown.' })}</span>
        {detail.summary?.next && (
          <>
            <span className={cn('pt-px text-[13px] font-bold', ROW_TONE.running)}>{t('flow.panel.next', { defaultValue: 'Next' })}</span>
            <span className="text-foreground/90">{detail.summary.next}</span>
          </>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant={asks ? 'outline' : 'default'} className="h-8 text-[13px]" onClick={() => onOpenSession(sessionId)}><ExternalLink />{t('flow.panel.openChat', { defaultValue: 'Open chat' })}</Button>
        {onDone && (
          <Button size="sm" variant="ghost" className="h-8 text-[13px] text-muted-foreground" data-naru="flow-panel-done" onClick={() => onDone(sessionId, !detail.done)} title={detail.done ? t('flow.done.undoHint', { defaultValue: 'Show it again' }) : t('flow.done.hint', { defaultValue: 'Mark done and hide' })}>
            {detail.done ? <RotateCcw /> : <Check />}
            {detail.done ? t('flow.done.undo', { defaultValue: 'Show again' }) : t('flow.done.panel', { defaultValue: 'Done · hide' })}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="h-8 text-[13px] text-muted-foreground"
          disabled={retitling}
          onClick={() => { setRetitling(true); void flowApi.retitle(sessionId, manualName).then(() => reload()).finally(() => setRetitling(false)); }}
        >
          <Wand2 className={cn(retitling && 'animate-pulse')} />
          {manualName ? t('flow.panel.autoTitle', { defaultValue: 'Back to automatic title' }) : t('flow.panel.retitle', { defaultValue: 'Rename from the work' })}
        </Button>
      </div>
      <WorktreeStrip sessionId={sessionId} origin={origin} running={kind === 'running'} />
      {checklist.length > 0 && (
        <div className="mt-4 border-t border-border/70 pt-3" data-naru="flow-checklist">
          {checklist.map((item) => (
            <div key={item.t} className={cn('text-[14px] leading-relaxed', item.done ? 'text-muted-foreground line-through' : 'text-foreground')}>{item.done ? '☑' : '☐'} {item.t}</div>
          ))}
        </div>
      )}

      <div className="mb-1 mt-7 flex items-baseline gap-2 border-b border-border/70 pb-2">
        <h3 className="text-[14px] font-bold text-foreground/85">{t('flow.panel.flowTitle', { defaultValue: 'Flow' })}</h3>
        <span className="text-[12.5px] text-muted-foreground">{t('flow.panel.flowHint', { defaultValue: 'click a line to open that turn in the chat' })}</span>
      </div>
      <div className="space-y-1">
        {blocks.map((block, index) => {
          const current = index === blocks.length - 1;
          const open = current || openTopics.has(index);
          const firstTurn = block.turns[0];
          const lastTurn = block.turns[block.turns.length - 1];
          return (
            <div key={`${block.name}:${firstTurn.index}`}>
              {blocks.length > 1 && (
                <button
                  type="button"
                  disabled={current}
                  onClick={() => setOpenTopics((previous) => { const next = new Set(previous); if (next.has(index)) next.delete(index); else next.add(index); return next; })}
                  className="flex w-full items-center gap-2 py-2 text-left"
                >
                  {!current && (open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />)}
                  <span className="min-w-0 flex-1 truncate font-heading text-[16px] font-semibold text-foreground">{block.name || t('flow.panel.untitled', { defaultValue: 'Untitled' })}</span>
                  <span className="shrink-0 text-[12.5px] tabular-nums text-muted-foreground">{clockTime(firstTurn.startedAt)}–{current && detail.status === 'running' ? t('flow.panel.now', { defaultValue: 'now' }) : clockTime(lastTurn.endedAt)} · {t('flow.panel.turnCount', { count: block.turns.length, defaultValue: '{{count}} turns' })}</span>
                </button>
              )}
              {!open && block.line && <div className="pb-2 pl-6 text-[14px] leading-[1.6] text-muted-foreground">{block.line}</div>}
              {open && (
                <div className="relative">
                  <span aria-hidden className="absolute bottom-4 left-[60px] top-4 w-px bg-border" />
                  {block.turns.map((turn) => (
                    <div key={turn.index}>
                      {turn.topicChanged && <div className="pl-[4.6rem] pt-1 text-[12px] text-muted-foreground">{t('flow.panel.topicChanged', { defaultValue: 'Title changed →' })}</div>}
                      <TurnRow
                        turn={turn}
                        highlighted={highlightTurn === turn.index}
                        onOpen={() => (onOpenTurn ? onOpenTurn(sessionId, turn) : onOpenSession(sessionId))}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function FlowPanel(props: PanelProps) {
  const { selection, model } = props;
  const computer = selection.level !== 'all' ? model.computers.find((item) => item.id === selection.computerId) ?? null : null;
  if (selection.level === 'session') return <SessionPanel {...props} sessionId={selection.sessionId} />;
  if (selection.level === 'project' && computer) {
    const project = computer.projects.find((item) => item.key === selection.projectKey);
    if (project) return <ProjectPanel {...props} project={project} owner={computer} />;
  }
  return <OverviewPanel {...props} computer={selection.level === 'computer' ? computer : null} />;
}
