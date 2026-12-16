import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronLeft, ChevronRight, EyeOff, Waves, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import { useThemeWords } from '@/shared/context/UiStyleContext';
import { Button, Pill, PillBar } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { flowApi, shiftDate, type FlowDaySession, type FlowTurn } from '@/modules/flow/api';
import { flowDayOf, flowFocusSlot, useFlowFocusRequest } from '@/modules/flow/turnTravel';
import FlowList, { type FlowListMode } from '@/modules/flow/FlowList';
import FlowMap, { type RowFocus, type FlowSelection } from '@/modules/flow/FlowMap';
import FlowPanel from '@/modules/flow/FlowPanel';
import { LOCAL_COMPUTER, buildFlowModel, projectKey, type FlowModel } from '@/modules/flow/layout';
import { homeWorktreeSessions } from '@/modules/flow/origins';
import { useWorkspaceCommands } from '@/shared/context/WorkspaceCommandsContext';
import { StatusMark } from '@/modules/flow/status';
import { useFlowDay, useTopics } from '@/modules/flow/useFlowData';

type ViewMode = 'project' | FlowListMode;
const VIEW_MODES: ViewMode[] = ['project', 'status', 'time', 'topic'];
const VIEW_KEY = 'naru.flow.view';

function readViewMode(): ViewMode {
  try {
    const stored = localStorage.getItem(VIEW_KEY) as ViewMode | null;
    return stored && VIEW_MODES.includes(stored) ? stored : 'project';
  } catch {
    return 'project';
  }
}

/** Where a session sits in the selection (the map's levels). */
function sessionSelection(session: FlowDaySession): FlowSelection {
  const computerId = session.computerId ?? LOCAL_COMPUTER;
  return { level: 'session', computerId, projectKey: projectKey(computerId, session.projectPath), sessionId: session.sessionId };
}

/**
 * naru (M10, docs/specs/flow.md §8): the flow tab.
 *
 * 2026-11-10 (flow river map; the tab's structure may change as long as the content in the
 * middle stays readable): one header line — the day, its counts
 * (each one picks out its rows on the map), the views — over the map and the
 * panel. The old strip (a cut-off summary sentence) and the "오늘 전체" / "내 차례"
 * buttons are gone: the panel's "‹ 오늘 한눈에" brings the whole day back from
 * anywhere, and Esc still steps up one level.
 */

type FlowViewProps = {
  /** The project the workspace has open (kept for callers; the tab always opens on the whole day). */
  initialProjectPath: string | null;
  onOpenSession: (sessionId: string) => void;
  /** M11 §5.7: a turn row opens the chat scrolled to that turn. */
  onOpenTurn?: (sessionId: string, turn: FlowTurn) => void;
};

function up(selection: FlowSelection, model: FlowModel): FlowSelection {
  if (selection.level === 'session') return { level: 'project', computerId: selection.computerId, projectKey: selection.projectKey };
  if (selection.level === 'project') return model.multipleComputers ? { level: 'computer', computerId: selection.computerId } : { level: 'all' };
  return { level: 'all' };
}

function dateLabel(date: string, language: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Intl.DateTimeFormat(language, { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date(year, month - 1, day, 12));
}

function CountButton({ kind, count, label, active, compact, onClick }: { kind: Exclude<RowFocus, null>; count: number; label: string; active: boolean; compact: boolean; onClick: () => void }) {
  const asks = kind === 'mine' || kind === 'decide';
  return (
    <button
      type="button"
      data-naru="flow-count"
      data-kind={kind}
      aria-pressed={active}
      aria-label={`${label} ${count}`}
      title={label}
      onClick={onClick}
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-md border text-[14px] transition-colors',
        compact ? 'px-2' : 'px-2.5',
        asks
          ? 'border-orange-300/80 bg-orange-100/70 text-orange-900 hover:bg-orange-100 dark:border-orange-400/40 dark:bg-orange-500/15 dark:text-orange-100 dark:hover:bg-orange-500/25'
          : 'border-transparent text-foreground/85 hover:bg-accent',
        active && (asks ? 'ring-2 ring-orange-400/60' : 'border-foreground/30 bg-accent'),
      )}
    >
      <StatusMark kind={kind} className="h-3.5 w-3.5" />
      {!compact && label}
      <b className="font-bold tabular-nums">{count}</b>
    </button>
  );
}

/**
 * 2026-11-10 (concern: a narrower screen must not make it harder to read): the panel gives
 * way before the map does. Measured on the flow view itself (the sidebar's width
 * varies): wide enough for a 600 px map beside a 360 px panel → side by side, the panel
 * between 360 and 460; narrower → the panel becomes a drawer over the map's right side.
 */
const PANEL_MIN = 360;
const PANEL_MAX = 460;
/**
 * A full window (it has to be laid out well too): the map's text column
 * stops near 900 px — longer lines read worse — so the room past that goes to the panel,
 * up to this width, instead of empty paper between the two.
 */
const PANEL_WIDE = 540;
const MAP_MIN = 600;
/** Under this the map's river slims down and rows that wait on you drop their time. */
const MAP_NARROW = 680;
/** Under this the header's counts show only their mark and number. */
const HEADER_TIGHT = 760;

export default function FlowView({ initialProjectPath, onOpenSession, onOpenTurn }: FlowViewProps) {
  const { t, i18n } = useTranslation();
  const words = useThemeWords();
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = root.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  const docked = width === 0 || width >= PANEL_MIN + MAP_MIN;
  const panelWidth = Math.round(Math.max(PANEL_MIN, Math.min(PANEL_MAX, width - 640)) + Math.max(0, Math.min(PANEL_WIDE - PANEL_MAX, (width - 1400) / 2)));
  const mapWidth = docked ? width - panelWidth : width;
  const narrowMap = width > 0 && mapWidth < MAP_NARROW;
  const tightHeader = width > 0 && width < HEADER_TIGHT;
  /** The drawer (narrow view only) shows the whole day when nothing is picked. */
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [date, setDate] = useState<string | null>(null);
  const { day, reload } = useFlowDay(date);
  const [viewMode, setViewMode] = useState<ViewMode>(readViewMode);
  const [showHidden, setShowHidden] = useState(false);
  const pickView = (mode: ViewMode) => {
    setViewMode(mode);
    try { localStorage.setItem(VIEW_KEY, mode); } catch { /* private window: the choice is not kept */ }
  };
  const topicsView = useTopics(day?.date ?? null, viewMode === 'topic');
  // "완료·숨기기" (2026-11-03): done sessions leave the map and lists until a newer turn.
  const workspaceProjects = useWorkspaceCommands()?.projects;
  // 2026-11-29: worktree sessions sit under their repository, like the sidebar.
  const daySessions = useMemo(() => homeWorktreeSessions(day?.sessions ?? [], workspaceProjects ?? []), [day, workspaceProjects]);
  const hiddenCount = daySessions.filter((item) => item.done).length;
  const sessions = useMemo(() => daySessions.filter((item) => showHidden || !item.done), [daySessions, showHidden]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [expandAll, setExpandAll] = useState(false);
  const [focus, setFocus] = useState<RowFocus>(null);
  const [selection, setSelection] = useState<FlowSelection>({ level: 'all' });
  /** Marks a session done (and archives it, like the sidebar's hide), or undoes both. */
  const markDone = useCallback(async (sessionId: string, done: boolean) => {
    await flowApi.setDone(sessionId, done);
    await (done ? api.deleteSession(sessionId) : api.restoreSession(sessionId)).catch(() => null);
    setSelection((current) => (done && current.level === 'session' && current.sessionId === sessionId ? { level: 'all' } : current));
    await reload();
  }, [reload]);
  const [todayDate, setTodayDate] = useState<string | null>(null);
  useEffect(() => {
    if (date === null && day?.date) setTodayDate(day.date);
  }, [date, day]);

  const shownDate = day?.date ?? date;
  const isToday = date === null;
  const model = useMemo(() => buildFlowModel({
    sessions,
    expanded,
    expandAll,
    localName: t('flow.map.thisComputer', { defaultValue: 'This computer' }),
  }), [sessions, expanded, expandAll, t]);
  // The tab opens on the whole day (2026-11-03); `initialProjectPath` no longer narrows it.
  void initialProjectPath;

  // A selection whose target left the day falls back to the whole day.
  useEffect(() => {
    if (selection.level === 'all' || !day) return;
    const computer = model.computers.find((item) => item.id === selection.computerId);
    const project = selection.level !== 'computer' ? computer?.projects.find((item) => item.key === selection.projectKey) : null;
    const gone = !computer || (selection.level !== 'computer' && !project)
      || (selection.level === 'session' && !project?.sessions.some((item) => item.sessionId === selection.sessionId));
    if (gone) setSelection({ level: 'all' });
  }, [day, model, selection]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      // A drawer showing the whole day closes; otherwise one level up, as before.
      if (!docked && drawerOpen && selection.level === 'all') {
        setDrawerOpen(false);
        return;
      }
      setSelection((current) => up(current, model));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [model, docked, drawerOpen, selection.level]);

  // M11 (everyday-flow §5.7): the chat's "흐름에서 보기". Taken once: go to the
  // turn's day, select its session (showing hidden ones if it is hidden), and
  // hand the turn to the session panel to pick out.
  const focusRequest = useFlowFocusRequest();
  const [pendingFocus, setPendingFocus] = useState<{ sessionId: string; turnIndex: number | null; date: string | null; at: number } | null>(null);
  const [focusTurn, setFocusTurn] = useState<{ sessionId: string; turnIndex: number | null; at: number } | null>(null);
  useEffect(() => {
    if (!focusRequest) return;
    flowFocusSlot.take();
    const target = focusRequest.startedAt ? flowDayOf(focusRequest.startedAt) : null;
    const today = flowDayOf(new Date().toISOString());
    const nextDate = !target || target === today || (todayDate !== null && target >= todayDate) ? null : target;
    setDate(nextDate);
    setPendingFocus({ sessionId: focusRequest.sessionId, turnIndex: focusRequest.turnIndex, date: nextDate === null ? null : nextDate, at: Date.now() });
  }, [focusRequest, todayDate]);
  useEffect(() => {
    if (!pendingFocus || !day) return;
    // Wait for the day it asked for (today is the day loaded with no date).
    if (pendingFocus.date !== null ? day.date !== pendingFocus.date : date !== null) return;
    const row = daySessions.find((item) => item.sessionId === pendingFocus.sessionId);
    if (!row) {
      setPendingFocus(null);
      return;
    }
    if (row.done && !showHidden) {
      setShowHidden(true);
      return;
    }
    if (!model.computers.some((computer) => computer.projects.some((project) => project.sessions.some((item) => item.sessionId === row.sessionId)))) return;
    // A quiet session folds: open its project so the row is on the map.
    const key = projectKey(row.computerId ?? LOCAL_COMPUTER, row.projectPath);
    setExpanded((previous) => (previous.has(key) ? previous : new Set(previous).add(key)));
    setSelection(sessionSelection(row));
    setFocusTurn({ sessionId: row.sessionId, turnIndex: pendingFocus.turnIndex, at: pendingFocus.at });
    setPendingFocus(null);
  }, [date, day, daySessions, model, pendingFocus, showHidden]);

  const toggleFold = useCallback((key: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);

  /** A session picked in the panel or a list: its project opens if that row was folded. */
  const selectSession = useCallback((target: FlowSelection) => {
    if (target.level === 'session') {
      const project = model.computers.find((item) => item.id === target.computerId)?.projects.find((item) => item.key === target.projectKey);
      if (project?.folded.some((item) => item.sessionId === target.sessionId)) {
        setExpanded((previous) => new Set(previous).add(target.projectKey));
      }
    }
    setSelection(target);
  }, [model]);

  /** The map's paper goes back to the whole day — and, in the narrow view, closes the drawer. */
  const mapSelect = useCallback((target: FlowSelection) => {
    if (target.level === 'all') setDrawerOpen(false);
    selectSession(target);
  }, [selectSession]);
  /** The panel's "‹ 오늘 한눈에" keeps the drawer open on the whole day. */
  const panelSelect = useCallback((target: FlowSelection) => {
    if (target.level === 'all') setDrawerOpen(true);
    selectSession(target);
  }, [selectSession]);
  const showDrawer = !docked && (drawerOpen || selection.level !== 'all');
  const closeDrawer = () => { setDrawerOpen(false); setSelection({ level: 'all' }); };

  const counts = model.counts;
  const toggleFocus = (kind: Exclude<RowFocus, null>) => setFocus((current) => (current === kind ? null : kind));
  const countLabel = (kind: Exclude<RowFocus, null>) => t(`flow.count.${kind}Label`, { defaultValue: { mine: 'Your turn', decide: 'To decide', running: 'Running', scheduled: 'Scheduled' }[kind] });

  return (
    <div ref={root} className="flex h-full min-h-0 flex-col bg-background" data-naru="flow-view" data-layout={docked ? 'docked' : 'drawer'}>
      <div className={cn('flex shrink-0 flex-wrap items-center gap-y-2 border-b border-border/70 py-3', tightHeader ? 'gap-x-2.5 px-4' : 'gap-x-4 px-6')} data-naru="flow-header">
        <h2 className="font-heading text-[25px] font-semibold leading-8 tracking-[0.01em] text-foreground" data-naru="flow-title">
          {isToday ? t('flow.header.title', { defaultValue: "Today's flow" }) : t('flow.header.titlePast', { defaultValue: "That day's flow" })}
        </h2>
        <div className="flex items-center gap-0.5" data-naru="flow-date-nav">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={t('flow.view.previousDay', { defaultValue: 'Previous day' })}
            title={t('flow.view.previousDay', { defaultValue: 'Previous day' })}
            onClick={() => shownDate && setDate(shiftDate(shownDate, -1))}
            disabled={!shownDate}
          >
            <ChevronLeft />
          </Button>
          <span className="min-w-[8.5rem] text-center text-[14.5px] text-foreground/85" data-naru="flow-date">{shownDate ? dateLabel(shownDate, i18n.language) : '…'}</span>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={t('flow.view.nextDay', { defaultValue: 'Next day' })}
            title={t('flow.view.nextDay', { defaultValue: 'Next day' })}
            disabled={isToday}
            onClick={() => { if (!shownDate) return; const next = shiftDate(shownDate, 1); setDate(todayDate && next >= todayDate ? null : next); }}
          >
            <ChevronRight />
          </Button>
          {!isToday && <Button variant="ghost" size="sm" className="h-8" onClick={() => setDate(null)}>{t('flow.view.backToToday', { defaultValue: 'Today' })}</Button>}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1" data-naru="flow-counts">
          {counts.mine > 0 && <CountButton kind="mine" count={counts.mine} label={countLabel('mine')} active={focus === 'mine'} compact={tightHeader} onClick={() => toggleFocus('mine')} />}
          {counts.decide > 0 && <CountButton kind="decide" count={counts.decide} label={countLabel('decide')} active={focus === 'decide'} compact={tightHeader} onClick={() => toggleFocus('decide')} />}
          {counts.running > 0 && <CountButton kind="running" count={counts.running} label={countLabel('running')} active={focus === 'running'} compact={tightHeader} onClick={() => toggleFocus('running')} />}
          {counts.scheduled > 0 && <CountButton kind="scheduled" count={counts.scheduled} label={countLabel('scheduled')} active={focus === 'scheduled'} compact={tightHeader} onClick={() => toggleFocus('scheduled')} />}
          {counts.quiet > 0 && viewMode === 'project' && (
            <button
              type="button"
              data-naru="flow-count"
              data-kind="quiet"
              aria-pressed={expandAll}
              onClick={() => setExpandAll((value) => !value)}
              title={expandAll ? t('flow.count.quietFold', { defaultValue: 'Fold the quiet sessions' }) : t('flow.count.quietOpen', { defaultValue: 'Show the quiet sessions' })}
              className={cn('inline-flex h-8 items-center gap-1.5 rounded-md border text-[14px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground', tightHeader ? 'px-2' : 'px-2.5', expandAll ? 'border-foreground/30 bg-accent text-foreground' : 'border-transparent')}
            >
              <Waves className="h-3.5 w-3.5" />
              {!tightHeader && (words.word('flowQuiet') ?? (words.voice === 'sumuk' ? t('flow.count.quietSumuk', { defaultValue: 'Calm' }) : t('flow.count.quiet', { defaultValue: 'Quiet' })))}
              <b className="font-bold tabular-nums">{counts.quiet}</b>
            </button>
          )}
          {hiddenCount > 0 && (
            <Button variant={showHidden ? 'secondary' : 'ghost'} size="sm" className="h-8 text-[13.5px]" onClick={() => setShowHidden((value) => !value)} data-naru="flow-hidden">
              <EyeOff />{t('flow.view.hidden', { count: hiddenCount, defaultValue: 'Hidden {{count}}' })}
            </Button>
          )}
          {!docked && (
            <Button
              variant={showDrawer ? 'secondary' : 'outline'}
              size="sm"
              className={cn('h-8 text-[13.5px]', tightHeader && 'w-8 px-0')}
              data-naru="flow-drawer-toggle"
              aria-pressed={showDrawer}
              aria-label={isToday ? t('flow.panel.back', { defaultValue: 'Today at a glance' }) : t('flow.panel.dayBack', { defaultValue: 'That day at a glance' })}
              title={isToday ? t('flow.panel.back', { defaultValue: 'Today at a glance' }) : t('flow.panel.dayBack', { defaultValue: 'That day at a glance' })}
              onClick={() => (showDrawer ? closeDrawer() : setDrawerOpen(true))}
            >
              <BookOpen />{!tightHeader && (isToday ? t('flow.panel.back', { defaultValue: 'Today at a glance' }) : t('flow.panel.dayBack', { defaultValue: 'That day at a glance' }))}
            </Button>
          )}
        </div>
        <span aria-hidden className="hidden h-5 w-px bg-border md:block" />
        <PillBar data-naru="flow-modes">
          {VIEW_MODES.map((mode) => (
            <Pill key={mode} isActive={viewMode === mode} onClick={() => pickView(mode)} className={cn('py-1.5 text-[13.5px]', tightHeader ? 'px-2' : 'px-2.5')} data-mode={mode}>
              {t(`flow.view.mode.${mode}`, { defaultValue: mode })}
            </Pill>
          ))}
        </PillBar>
      </div>
      <div className="relative flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
          {day && day.sessions.length === 0 ? (
            <div className="flex h-full items-center justify-center text-[15px] text-muted-foreground">{t('flow.panel.empty', { defaultValue: 'No work on this day.' })}</div>
          ) : (
            viewMode === 'project' ? (
              <FlowMap model={model} selection={selection} focus={focus} narrow={narrowMap} onSelect={mapSelect} onOpenSession={(session) => onOpenSession(session.sessionId)} onToggleFold={toggleFold} />
            ) : (
              <FlowList
                mode={viewMode}
                sessions={sessions}
                topics={topicsView.view?.digest ?? null}
                topicsBuilding={Boolean(topicsView.view?.building) || !topicsView.view}
                selectedSessionId={selection.level === 'session' ? selection.sessionId : null}
                focus={focus}
                onSelect={(session) => setSelection(sessionSelection(session))}
                onOpenSession={(session) => onOpenSession(session.sessionId)}
                onDone={(session) => void markDone(session.sessionId, !session.done)}
              />
            )
          )}
        </div>
        {(docked || showDrawer) && (
          <aside
            data-naru="flow-panel"
            data-drawer={docked ? undefined : 'true'}
            style={{ width: docked ? panelWidth : Math.min(440, width - 40) }}
            className={cn(
              'shrink-0 overflow-y-auto break-keep border-l border-border bg-background pb-6 [overflow-wrap:anywhere]',
              docked ? 'pt-5' : 'absolute inset-y-0 right-0 z-20 pt-2 shadow-[-16px_0_32px_-16px_rgba(0,0,0,0.3)]',
              docked && panelWidth >= 420 ? 'px-7' : 'px-5',
            )}
          >
            {!docked && (
              <div className="-mr-2 mb-1 flex justify-end">
                <Button variant="ghost" size="sm" className="h-8 gap-1 px-2 text-[13px] text-muted-foreground" data-naru="flow-drawer-close" onClick={closeDrawer}>
                  <X />{t('flow.panel.close', { defaultValue: 'Close' })}
                </Button>
              </div>
            )}
            {shownDate && (
              <FlowPanel
                model={model}
                date={shownDate}
                isToday={isToday}
                selection={selection}
                onSelect={panelSelect}
                onOpenSession={onOpenSession}
                onOpenTurn={onOpenTurn}
                focusTurn={focusTurn}
                onDone={(sessionId, done) => void markDone(sessionId, done)}
                onOpenDay={(target) => { setSelection({ level: 'all' }); setDate(todayDate && target >= todayDate ? null : target); }}
              />
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
