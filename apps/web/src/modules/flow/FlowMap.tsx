import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, ChevronRight, ChevronUp, ExternalLink, GitBranch, Inbox, Monitor } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { authenticatedFetch } from '@/shared/api';
import { computerSeal } from '@/shared/computerSeal';
import { useScenes, useThemeWords } from '@/shared/context/UiStyleContext';
import { Button, SumukBoat } from '@/shared/ui';
import { cn } from '@/shared/utils';
import type { FlowDaySession } from '@/modules/flow/api';
import { rowKind, type ComputerGroup, type FlowModel, type ProjectGroup, type RowKind } from '@/modules/flow/layout';
import { ROW_TONE, isFreshDone, rowLine } from '@/modules/flow/rows';
import { useSessionOrigin, type SessionOrigin } from '@/modules/flow/origins';
import QuickAnswer, { SentNote } from '@/modules/flow/QuickAnswer';
import { StatusMark, useAgo } from '@/modules/flow/status';

/**
 * naru (M10, docs/specs/flow.md §8.2): the map — computer → project → session.
 *
 * 2026-11-10 (flow river map; goal: readable content in the middle): a list on paper instead of
 * boxes on a canvas. Each project is a heading with its sessions hanging from one
 * ink line; a row is the session title, then the question it waits on (치자) or
 * its latest turn, in body-size text that wraps instead of being cut. In the 수묵
 * look a river runs the whole height on the left, every computer stands on it as
 * a seal, and a stream leaves it for each project.
 */

export type FlowSelection =
  | { level: 'all' }
  | { level: 'computer'; computerId: string }
  | { level: 'project'; computerId: string; projectKey: string }
  | { level: 'session'; computerId: string; projectKey: string; sessionId: string };

/** The header's counts can pick out one kind of row; the rest of the map dims. */
export type RowFocus = Extract<RowKind, 'mine' | 'decide' | 'running' | 'scheduled'> | null;

/**
 * The 수묵 look's river column: rows start right of it. A narrow map (2026-11-10; concern: a
 * narrower screen must not make it harder to read) gets a slimmer river so the rows
 * keep their width.
 */
type RiverGeometry = { column: number; center: number; wash: number; core: number; swing: number; stream: number };
const WIDE_RIVER: RiverGeometry = { column: 136, center: 66, wash: 64, core: 26, swing: 1, stream: 58 };
const NARROW_RIVER: RiverGeometry = { column: 100, center: 48, wash: 46, core: 18, swing: 0.65, stream: 40 };

/** The river, painted for the map's whole height so it never ends above the rows. */
function River({ height, geometry }: { height: number; geometry: RiverGeometry }) {
  const filterId = `flow-wash-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const width = geometry.column - 4;
  const { path, glints } = useMemo(() => {
    const { center: c, swing: k } = geometry;
    const x = (offset: number) => Math.round(c + offset * k);
    // A bend every 200 px, swinging one way then the other.
    let d = `M${c} -60 C ${x(30)} 20 ${x(-28)} 110 ${x(-4)} 200`;
    const marks: string[] = [];
    for (let index = 0, y = 200; y < height + 120; index += 1, y += 200) {
      d += ` S ${x(index % 2 === 0 ? -36 : 34)} ${y + 100} ${x(index % 3 === 0 ? 4 : -8)} ${y + 200}`;
    }
    for (let y = 70, index = 0; y < height; y += 150, index += 1) {
      marks.push(`M${x(index % 2 === 0 ? -18 : -8)} ${y}c6-4 12-4 18 0s12 4 16 1`);
    }
    return { path: d, glints: marks };
  }, [height, geometry]);
  return (
    <svg aria-hidden data-naru="flow-river" className="pointer-events-none absolute left-0 top-0" width={width} height={height} viewBox={`0 0 ${width} ${height}`} fill="none">
      <defs>
        <filter id={filterId} filterUnits="userSpaceOnUse" x={-60} y={-120} width={width + 120} height={height + 240}>
          <feGaussianBlur stdDeviation={geometry.swing < 1 ? '8 5' : '11 6'} />
        </filter>
      </defs>
      <path d={path} stroke="rgb(var(--sumuk-river))" strokeWidth={geometry.wash} opacity={0.62} filter={`url(#${filterId})`} />
      <path d={path} stroke="rgb(var(--sumuk-river))" strokeWidth={geometry.core} opacity={0.38} filter={`url(#${filterId})`} />
      {glints.map((d) => <path key={d} d={d} className="naru-river-glint" strokeWidth={1.4} strokeLinecap="round" />)}
    </svg>
  );
}

/** A stream from the river to a project heading. */
function Tributary({ width }: { width: number }) {
  return (
    <svg aria-hidden className="pointer-events-none absolute top-[6px]" style={{ left: -width, filter: 'blur(0.7px)' }} width={width} height={18} viewBox={`0 0 ${width} 18`} fill="none">
      <path d={`M2 11 C ${Math.round(width * 0.38)} 11 ${Math.round(width * 0.55)} 8 ${width - 2} 8`} stroke="rgb(var(--sumuk-river))" strokeWidth={4.8} strokeLinecap="round" opacity={0.85} />
    </svg>
  );
}

/** The ink line a row hangs from: the stem down the project, and a curl into the row's mark. */
function Connector({ last, running, dashed = false }: { last: boolean; running?: boolean; dashed?: boolean }) {
  return (
    <>
      <span aria-hidden className={cn('absolute left-0 top-0 border-l', dashed ? 'border-dashed' : '', last ? 'h-[12px]' : 'h-full', 'border-muted-foreground/45')} />
      <span aria-hidden className={cn('absolute left-0 top-[11px] h-[9px] w-[9px] rounded-bl-[9px] border-b border-l', dashed && 'border-dashed', running ? 'border-blue-500' : 'border-muted-foreground/45')} />
    </>
  );
}

type RowProps = {
  session: FlowDaySession;
  last: boolean;
  selected: boolean;
  dim: boolean;
  isSumuk: boolean;
  /** A narrow map: a row that waits on you drops its time to keep the title. */
  narrow: boolean;
  onSelect: () => void;
  onOpen: () => void;
};

/** Where a session came from, as small marks after its title: a worktree, the mailbox. */
export function OriginMarks({ origin, className }: { origin: SessionOrigin; className?: string }) {
  const { t } = useTranslation();
  if (!origin.worktree && !origin.mailbox) return null;
  const chip = 'inline-flex max-w-[11rem] shrink-0 items-center gap-1 rounded-full border border-border bg-background/70 px-2 py-px text-[12px] font-medium leading-5 text-muted-foreground';
  return (
    <span className={cn('flex min-w-0 shrink items-center gap-1', className)} data-naru="flow-origin">
      {origin.worktree && (
        <span className={chip} title={t('flow.origin.worktreeHint', { name: origin.worktree.name, defaultValue: 'Works in the worktree {{name}}' })}>
          <GitBranch className="h-3 w-3 shrink-0" aria-hidden /><span className="truncate">{origin.worktree.name || t('flow.origin.worktree', { defaultValue: 'Worktree' })}</span>
        </span>
      )}
      {origin.mailbox && (
        <span className={chip} title={origin.mailbox.title}>
          <Inbox className="h-3 w-3 shrink-0" aria-hidden />
          <span className="truncate">{origin.mailbox.auto ? t('flow.origin.mailboxAuto', { label: origin.mailbox.label, defaultValue: 'Mailbox · started by itself' }) : origin.mailbox.label || t('flow.origin.mailbox', { defaultValue: 'Mailbox' })}</span>
        </span>
      )}
    </span>
  );
}

function SessionRow({ session, last, selected, dim, isSumuk, narrow, onSelect, onOpen }: RowProps) {
  const { t } = useTranslation();
  const ago = useAgo();
  const kind = rowKind(session);
  const line = rowLine(session, kind);
  const asks = kind === 'mine' || kind === 'decide';
  const origin = useSessionOrigin(session);
  const fresh = isFreshDone(session);
  const [answering, setAnswering] = useState(false);
  // The answer starts the next turn, so the row stops asking at once: "보냈어요" stays a moment anyway.
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (!sent) return undefined;
    const timer = window.setTimeout(() => { setSent(false); setAnswering(false); }, 6000);
    return () => window.clearTimeout(timer);
  }, [sent]);
  const tag = kind === 'idle' ? (fresh ? t('flow.row.fresh', { defaultValue: 'Done' }) : null) : t(`flow.row.${kind}`, { defaultValue: ROW_WORDS[kind] });
  return (
    <div
      role="button"
      tabIndex={0}
      data-naru="flow-session"
      data-sid={session.sessionId}
      data-status={session.status}
      data-kind={kind}
      data-decide={asks || undefined}
      data-fresh={fresh || undefined}
      data-selected={selected || undefined}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter') { event.preventDefault(); onSelect(); }
      }}
      title={t('flow.row.openHint', { defaultValue: 'Double-click to open the chat' })}
      className={cn(
        'group relative cursor-pointer rounded-md py-2 pl-[34px] pr-3 outline-none transition-[background-color,opacity] focus-visible:ring-2 focus-visible:ring-ring',
        selected ? 'bg-accent shadow-[inset_3px_0_0_hsl(var(--foreground)/0.8)]' : 'hover:bg-accent/45',
        session.done && 'opacity-60',
        dim && 'opacity-40',
      )}
    >
      <Connector last={last} running={kind === 'running'} />
      {isSumuk && kind === 'running' && (
        <span data-naru="flow-boat" className="pointer-events-none absolute -left-[40px] top-[3px] text-foreground"><SumukBoat className="h-[27px] w-[31px]" /></span>
      )}
      {fresh
        ? <span aria-hidden data-naru="flow-fresh" className="absolute left-[11px] top-[12px] inline-flex h-4 w-4 items-center justify-center rounded-full bg-emerald-600 text-white"><Check className="h-3 w-3" strokeWidth={3} /></span>
        : <StatusMark kind={kind} className="absolute left-[11px] top-[12px]" />}
      {/* The action sits on the title line, so the line below can use the row's whole width. */}
      <div className="flex min-h-7 min-w-0 items-center gap-2.5">
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span data-naru="flow-row-title" className="min-w-0 truncate text-[16px] font-semibold leading-6 text-foreground">{session.title || session.sessionId.slice(0, 8)}</span>
          {!narrow && <OriginMarks origin={origin} />}
        </span>
        {!(narrow && asks) && (
          <span className={cn('shrink-0 text-[13px] tabular-nums', kind === 'running' ? 'font-semibold text-blue-700 dark:text-blue-300' : 'text-muted-foreground')}>
            {kind === 'running' ? t('flow.ago.now', { defaultValue: 'now' }) : ago(session.lastEndedAt)}
          </span>
        )}
        {asks ? (
          <Button
            size="sm"
            variant="outline"
            data-naru="flow-answer"
            aria-expanded={answering}
            onClick={(event) => { event.stopPropagation(); setAnswering((value) => !value); }}
            className="h-7 shrink-0 gap-1 border-orange-300 bg-orange-50 px-2.5 text-[13px] font-semibold text-orange-800 hover:bg-orange-100 hover:text-orange-900 dark:border-orange-400/40 dark:bg-orange-500/10 dark:text-orange-200 dark:hover:bg-orange-500/20 [&_svg]:size-3.5"
          >
            {t('flow.row.answer', { defaultValue: 'Answer' })}<ArrowRight />
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            data-naru="flow-open"
            aria-label={t('flow.row.open', { defaultValue: 'Open the chat' })}
            title={t('flow.row.open', { defaultValue: 'Open the chat' })}
            onClick={(event) => { event.stopPropagation(); onOpen(); }}
            className={cn('h-7 w-7 shrink-0 px-0 text-muted-foreground opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 [&_svg]:size-3.5', selected && 'opacity-100')}
          >
            <ExternalLink />
          </Button>
        )}
      </div>
      {(line || tag || (narrow && (origin.worktree || origin.mailbox))) && (
        <div className="mt-0.5 flex min-w-0 items-start gap-2">
          {tag && <span className={cn('shrink-0 text-[13px] font-bold leading-[22px]', fresh ? 'text-emerald-700 dark:text-emerald-300' : ROW_TONE[kind])}>{tag}</span>}
          {narrow && <OriginMarks origin={origin} className="mt-px" />}
          <span data-naru="flow-row-line" className={cn('line-clamp-2 min-w-0 flex-1 break-words text-[14.5px] leading-[22px]', asks ? 'text-orange-900 dark:text-orange-100' : 'text-foreground/70')}>{line}</span>
        </div>
      )}
      {sent ? <SentNote /> : asks && answering && <QuickAnswer compact session={session} onOpenSession={() => onOpen()} onSent={() => setSent(true)} />}
    </div>
  );
}

const ROW_WORDS: Record<RowKind, string> = { mine: 'Your turn', decide: 'To decide', running: 'Working', limit: 'Limit wait', scheduled: 'Scheduled', idle: '' };

function FoldRow({ project, isSumuk, dim, onToggle }: { project: ProjectGroup; isSumuk: boolean; dim: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const words = useThemeWords();
  const label = project.open
    ? t('flow.fold.close', { defaultValue: 'Fold the quiet ones' })
    : words.word('flowQuietCount', { count: project.foldable }) ?? (words.voice === 'sumuk'
      ? t('flow.fold.quietSumuk', { count: project.foldable, defaultValue: 'Calm water {{count}}' })
      : t('flow.fold.quiet', { count: project.foldable, defaultValue: 'Quiet sessions {{count}}' }));
  const names = project.folded.map((session) => session.title || session.sessionId.slice(0, 8)).join(', ');
  return (
    <button
      type="button"
      data-naru="flow-fold"
      onClick={onToggle}
      className={cn('group relative flex w-full min-w-0 items-center gap-2 rounded-md py-1.5 pl-[34px] pr-3 text-left text-[14px] text-muted-foreground hover:bg-accent/45 hover:text-foreground', dim && 'opacity-40')}
    >
      <Connector last dashed />
      {project.open ? <ChevronUp aria-hidden className="h-4 w-4 shrink-0" /> : <ChevronDown aria-hidden className="h-4 w-4 shrink-0" />}
      <span className="shrink-0 font-semibold text-foreground/80">{label}</span>
      {!project.open && names && <span className="min-w-0 truncate">· {names}</span>}
    </button>
  );
}

function projectMeta(project: ProjectGroup, t: ReturnType<typeof useTranslation>['t']) {
  const parts: Array<{ text: string; tone?: string }> = [{ text: t('flow.map.sessions', { count: project.counts.sessions, defaultValue: '{{count}} sessions' }) }];
  if (project.counts.mine) parts.push({ text: t('flow.count.mine', { count: project.counts.mine, defaultValue: 'Your turn {{count}}' }), tone: ROW_TONE.mine });
  if (project.counts.decide) parts.push({ text: t('flow.count.decide', { count: project.counts.decide, defaultValue: 'To decide {{count}}' }), tone: ROW_TONE.decide });
  if (project.counts.running) parts.push({ text: t('flow.count.running', { count: project.counts.running, defaultValue: 'Running {{count}}' }), tone: ROW_TONE.running });
  if (project.counts.scheduled) parts.push({ text: t('flow.count.scheduled', { count: project.counts.scheduled, defaultValue: 'Scheduled {{count}}' }), tone: ROW_TONE.scheduled });
  return parts;
}

type MapProps = {
  model: FlowModel;
  selection: FlowSelection;
  focus: RowFocus;
  onSelect: (selection: FlowSelection) => void;
  onOpenSession: (session: FlowDaySession) => void;
  onToggleFold: (projectKey: string) => void;
  /** The map is narrow (under ~680 px): a slimmer river, rows keep their text width. */
  narrow?: boolean;
};

function ProjectBlock({ project, isSumuk, geometry, narrow = false, selection, focus, onSelect, onOpenSession, onToggleFold }: MapProps & { project: ProjectGroup; isSumuk: boolean; geometry: RiverGeometry }) {
  const { t } = useTranslation();
  const inProject = (selection.level === 'project' || selection.level === 'session') && selection.projectKey === project.key;
  const outside = (selection.level === 'project' || selection.level === 'session') && !inProject;
  const meta = projectMeta(project, t);
  return (
    <div className={cn('relative pb-6 transition-opacity', outside && 'opacity-40')} data-naru="flow-project" data-key={project.key}>
      {isSumuk && <Tributary width={geometry.stream} />}
      <button
        type="button"
        data-naru="flow-project-head"
        onClick={() => onSelect({ level: 'project', computerId: project.computerId, projectKey: project.key })}
        className="group relative flex h-[30px] max-w-full items-baseline gap-2.5 rounded-md pl-[18px] pr-2 text-left hover:bg-accent/45"
      >
        <span aria-hidden className="absolute left-0 top-[12px] h-[7px] w-[7px] rounded-full bg-foreground/75" />
        {/* The name keeps its width; the counts beside it give way first on a narrow map. */}
        <span className={cn('max-w-full shrink-0 truncate font-heading text-[19px] font-semibold leading-[30px] text-foreground', inProject && 'underline decoration-foreground/35 decoration-[1.5px] underline-offset-[5px]')}>{project.name}</span>
        <span className="flex min-w-0 items-baseline gap-1.5 overflow-hidden whitespace-nowrap text-[13px] text-muted-foreground">
          {meta.map((part, index) => (
            <span key={part.text} className={cn(part.tone && index > 0 && part.tone)}>{index > 0 && <span className="mr-1.5 text-muted-foreground">·</span>}{part.text}</span>
          ))}
        </span>
        <ChevronRight aria-hidden className="h-4 w-4 shrink-0 self-center text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
      </button>
      <div className="relative ml-[3px] mt-1.5">
        <span aria-hidden className="absolute -top-[12px] left-0 h-[12px] border-l border-muted-foreground/45" />
        {project.visible.map((session, index) => {
          const kind = rowKind(session);
          return (
            <SessionRow
              key={session.sessionId}
              session={session}
              last={index === project.visible.length - 1 && project.foldable === 0}
              selected={selection.level === 'session' && selection.sessionId === session.sessionId}
              dim={Boolean(focus) && kind !== focus}
              isSumuk={isSumuk}
              narrow={narrow}
              onSelect={() => onSelect({ level: 'session', computerId: project.computerId, projectKey: project.key, sessionId: session.sessionId })}
              onOpen={() => onOpenSession(session)}
            />
          );
        })}
        {project.foldable > 0 && <FoldRow project={project} isSumuk={isSumuk} dim={Boolean(focus)} onToggle={() => onToggleFold(project.key)} />}
      </div>
    </div>
  );
}

function ComputerMark({ computer, isSumuk, geometry, multiple, sealName, seals, dim, onSelect }: {
  computer: ComputerGroup;
  geometry: RiverGeometry;
  isSumuk: boolean;
  multiple: boolean;
  sealName: string;
  seals?: Record<string, string>;
  dim: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  if (isSumuk) {
    return (
      <button
        type="button"
        data-naru="flow-seal"
        onClick={onSelect}
        title={computer.name}
        // The section starts right of the river column; the seal stands on the river's middle.
        style={{ left: geometry.center - 20 - geometry.column }}
        className={cn('absolute top-[-2px] z-[1] flex w-10 flex-col items-center transition-opacity', dim && 'opacity-45')}
      >
        <span className="flex h-8 w-8 items-center justify-center bg-primary font-heading text-[19px] leading-none text-primary-foreground shadow-[inset_0_0_0_2px_hsl(var(--primary)),inset_0_0_0_3px_hsl(var(--primary-foreground)/0.3)]">
          {computerSeal(sealName, seals)}
        </span>
        <span className="naru-river-label mt-1 whitespace-nowrap text-[11.5px] font-semibold text-foreground/85">{computer.isLocal ? t('flow.map.thisComputer', { defaultValue: 'This computer' }) : computer.name}</span>
      </button>
    );
  }
  if (!multiple) return null;
  return (
    <button
      type="button"
      data-naru="flow-computer"
      onClick={onSelect}
      className={cn('mb-2 flex items-center gap-2 rounded-md px-1 py-0.5 text-[13px] font-semibold text-muted-foreground hover:text-foreground', dim && 'opacity-45')}
    >
      <Monitor className="h-4 w-4" />{computer.name}
    </button>
  );
}

export default function FlowMap({ model, selection, focus, onSelect, onOpenSession, onToggleFold, narrow = false }: MapProps) {
  // The river scene (docs/specs/theming.md §2.6): river, tributaries, boats and computer seals.
  const isSumuk = useScenes().flowMap === 'river';
  const geometry = narrow ? NARROW_RIVER : WIDE_RIVER;
  // The map labels this computer "This computer"; its seal needs the real name.
  const [localComputerName, setLocalComputerName] = useState<string>();
  const [seals, setSeals] = useState<Record<string, string>>();
  useEffect(() => {
    if (!isSumuk) return undefined;
    let cancelled = false;
    void authenticatedFetch('/api/computer')
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { name?: string; seals?: Record<string, string> } | null) => {
        if (cancelled || !body) return;
        if (body.name) setLocalComputerName(body.name);
        setSeals(body.seals);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isSumuk]);

  const content = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const element = content.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(() => setHeight(element.scrollHeight));
    observer.observe(element);
    setHeight(element.scrollHeight);
    return () => observer.disconnect();
  }, []);

  // A row picked from the panel comes into view.
  const pickedSession = selection.level === 'session' ? selection.sessionId : null;
  useEffect(() => {
    if (!pickedSession) return;
    scroller.current?.querySelector(`[data-naru="flow-session"][data-sid="${CSS.escape(pickedSession)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [pickedSession]);

  return (
    <div
      ref={scroller}
      // Korean breaks between words (keep-all); a long path or address still wraps.
      className="h-full overflow-y-auto break-keep [overflow-wrap:anywhere]"
      data-naru="flow-map"
      onClick={(event) => {
        // The paper itself (not a row, heading or button) goes back to the whole day.
        if (!(event.target as HTMLElement).closest('[data-naru="flow-session"], button')) onSelect({ level: 'all' });
      }}
    >
      <div
        ref={content}
        className={cn('relative min-h-full max-w-[900px] pb-16 pt-6', narrow ? 'pr-4' : 'pr-6', isSumuk ? '' : narrow ? 'pl-4' : 'pl-7')}
        style={isSumuk ? { paddingLeft: geometry.column } : undefined}
      >
        {isSumuk && height > 0 && <River height={height} geometry={geometry} />}
        {model.computers.map((computer) => {
          const dimComputer = selection.level !== 'all' && selection.computerId !== computer.id;
          return (
            <section key={computer.id} className="relative" data-naru="flow-computer-group" data-computer={computer.id}>
              <ComputerMark
                computer={computer}
                isSumuk={isSumuk}
                geometry={geometry}
                multiple={model.multipleComputers}
                sealName={computer.isLocal ? localComputerName ?? computer.name : computer.name}
                seals={seals}
                dim={dimComputer}
                onSelect={() => onSelect({ level: 'computer', computerId: computer.id })}
              />
              <div className={cn('transition-opacity', selection.level === 'computer' && dimComputer && 'opacity-40')}>
                {computer.projects.map((project) => (
                  <ProjectBlock
                    key={project.key}
                    project={project}
                    geometry={geometry}
                    narrow={narrow}
                    isSumuk={isSumuk}
                    model={model}
                    selection={selection}
                    focus={focus}
                    onSelect={onSelect}
                    onOpenSession={onOpenSession}
                    onToggleFold={onToggleFold}
                  />
                ))}
              </div>
              {isSumuk && model.multipleComputers && <div className="h-4" />}
            </section>
          );
        })}
      </div>
    </div>
  );
}
