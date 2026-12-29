import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Bot, CalendarClock, CircleAlert, CircleCheck, CircleDashed, FileDiff, FileText, Loader2, PanelRightClose, PanelRightOpen } from 'lucide-react';

import type { BackgroundTaskStatus, BackgroundTaskSummary, ChatMessage, CrossAgentRun, DiffLine, LLMProvider, Project, ScheduledMessage } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { AgentSpecChips } from '@/modules/chat/transcript/AgentSpecChips';
import {
  firstParagraph,
  formatRailElapsed,
  formatTokens,
  listAgentRailItems,
  type AgentRailItem,
} from '@/modules/chat/utils/agentRail';
import { MarkdownContent } from '@/modules/chat/tools/ContentRenderers/MarkdownContent';
import { describeWorkflowAgent } from '@/modules/chat/utils/backgroundTasks';
import type { ChangedFile } from '@/modules/chat/utils/changedFiles';
import { orderScheduleCards, ScheduleRailCard, scheduleNeedsLook, ScheduleStatusIcon } from '@/modules/chat/transcript/ScheduleRailCards';
import { AgentDetailDialog } from '@/modules/chat/transcript/AgentDetailDialog';
import { CrossAgentSection } from '@/modules/chat/transcript/CrossAgents';

type AgentRailProps = {
  /** Every loaded row of the session. */
  messages: ChatMessage[];
  /** The activity map's running tasks, for a task whose launch row is not loaded. */
  tasks?: BackgroundTaskSummary[];
  isProcessing: boolean;
  /** The session `chat.stop-task` names; null before one exists. */
  sessionId: string | null;
  sendMessage: (message: unknown) => void;
  /** For the agent popup's file edits, as the transcript draws them. */
  createDiff?: (oldStr: string, newStr: string) => DiffLine[];
  selectedProject?: Project | null;
  /** naru: the session's schedules to list under the agents (waiting, failed, recently missed). */
  schedules?: ScheduledMessage[];
  onCancelSchedule?: (id: string) => void;
  /** naru: what this conversation changed, as one card (2026-11-09). */
  changedFiles?: ChangedFile[];
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowChanges?: () => void;
  /** naru (cross-model-subagents): work handed to other AIs with run_agent, one card each. */
  crossAgents?: CrossAgentRun[];
  onOpenCrossAgentChat?: (sessionId: string) => void;
  onStopCrossAgent?: (runId: string) => void;
  onDeleteCrossAgentBranch?: (runId: string) => void;
  /** The conversation's own AI provider and model, shown on native sub-agent cards (and used when an agent inherits the model). */
  provider?: LLMProvider;
  model?: string;
};

/** How long a panel whose work all finished stays up, so the finish is seen. */
const LINGER_MS = 10_000;
const COLLAPSED_KEY = 'naru.agentRail.collapsed';

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function StatusIcon({ status, className }: { status: BackgroundTaskStatus; className?: string }) {
  switch (status) {
    case 'running':
      return <Loader2 className={cn('h-3.5 w-3.5 flex-shrink-0 animate-spin text-purple-600 dark:text-purple-400', className)} />;
    case 'completed':
      return <CircleCheck className={cn('h-3.5 w-3.5 flex-shrink-0 text-emerald-600 dark:text-emerald-400', className)} />;
    case 'failed':
      return <CircleAlert className={cn('h-3.5 w-3.5 flex-shrink-0 text-red-600 dark:text-red-400', className)} />;
    default:
      return <CircleDashed className={cn('h-3.5 w-3.5 flex-shrink-0 text-muted-foreground/70', className)} />;
  }
}

function elapsedOf(item: AgentRailItem, now: number): number | undefined {
  if (item.status === 'running') {
    return item.startedAt > 0 ? now - item.startedAt : undefined;
  }
  return item.durationMs;
}

function kindLabel(item: AgentRailItem, t: TFunction): string {
  if (item.kind === 'workflow') return t('workflow.title', 'Workflow');
  return item.agentType || t('workflow.backgroundAgent', 'Agent');
}

/**
 * The line under a card's name that says what the work is for: while it runs,
 * what it was asked; once it has answered, the opening of its answer.
 */
function PurposeLine({ item, t }: { item: AgentRailItem; t: TFunction }) {
  const answer = item.status !== 'running' && item.result ? firstParagraph(item.result) : '';
  if (answer) {
    return (
      <p data-naru="agent-rail-result" className="mt-0.5 line-clamp-2 break-words pl-5 text-[11px] text-foreground/80">
        <span className="text-muted-foreground">{t('workflow.rail.resultLabel', 'Result')}: </span>
        {answer}
      </p>
    );
  }
  const asked = item.status === 'running' && item.prompt ? firstParagraph(item.prompt) : '';
  if (asked) {
    return (
      <p data-naru="agent-rail-task" className="mt-0.5 truncate pl-5 text-[11px] text-muted-foreground" title={item.prompt}>
        {t('workflow.rail.taskLabel', 'Task')}: {asked}
      </p>
    );
  }
  return null;
}

/** The last line of a card: what it is doing now, or how it ended. */
function NowLine({ item, t }: { item: AgentRailItem; t: TFunction }) {
  if (item.status === 'running') {
    if (!item.current) {
      return <span className="text-muted-foreground/70">{t('workflow.rail.starting', 'Starting…')}</span>;
    }
    return (
      <>
        {item.current.tool && <span className="text-foreground/80">{item.current.tool}</span>}
        {item.current.tool && item.current.detail ? ' ' : ''}
        {item.current.detail}
      </>
    );
  }
  const ended = t(`workflow.status.${item.status}`, item.status);
  const tools = item.toolCount ? ` · ${t('workflow.rail.tools', { count: item.toolCount, defaultValue: '{{count}} tools' })}` : '';
  return <>{ended}{tools}</>;
}

type CardProps = {
  item: AgentRailItem;
  provider?: LLMProvider;
  now: number;
  open: boolean;
  onToggle: () => void;
  onShowDetail: () => void;
  onStop?: () => void;
};

const RailCard = memo(({ item, provider, now, open, onToggle, onShowDetail, onStop }: CardProps) => {
  const { t } = useTranslation();
  const elapsed = elapsedOf(item, now);
  const label = kindLabel(item, t);
  const meta = [
    item.toolCount ? t('workflow.rail.tools', { count: item.toolCount, defaultValue: '{{count}} tools' }) : '',
    item.tokens ? t('workflow.rail.tokens', { tokens: formatTokens(item.tokens), defaultValue: '{{tokens}} tokens' }) : '',
  ].filter(Boolean).join(' · ');

  return (
    <div
      data-naru="agent-rail-card"
      role="button"
      tabIndex={0}
      aria-expanded={open}
      onClick={onToggle}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onToggle();
        }
      }}
      className={cn(
        'cursor-pointer rounded-md border bg-card px-2.5 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        open ? 'border-purple-500/50 dark:border-purple-400/50' : 'border-border/60 hover:border-purple-500/40',
        // A finished card that answered stays readable: the answer is what it is there for.
        item.status !== 'running' && !open && !item.result && 'opacity-70',
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <StatusIcon status={item.status} />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={item.name}>{item.name}</span>
        {elapsed !== undefined && (
          <span className="flex-shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{formatRailElapsed(elapsed)}</span>
        )}
      </div>
      <div data-naru="agent-rail-spec" className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1 pl-5 text-[11px] text-muted-foreground">
        {provider && <LLMProviderLogo provider={provider} className="h-3 w-3 flex-shrink-0" />}
        <span className="truncate font-medium text-foreground/85">{label}</span>
        <AgentSpecChips model={item.model} effort={item.effort} />
      </div>
      <PurposeLine item={item} t={t} />
      {!(item.status === 'completed' && item.result) && (
        <div className="mt-0.5 truncate pl-5 font-mono text-[11px] text-muted-foreground">
          <NowLine item={item} t={t} />
        </div>
      )}

      {open && (
        <div className="mt-2 flex flex-col gap-1.5 border-t border-dashed border-border/70 pl-5 pt-2">
          {meta && <div className="text-[11px] text-muted-foreground">{meta}</div>}
          {item.recent.length > 0 && (
            <ol className="flex flex-col gap-px font-mono text-[11px] text-muted-foreground">
              {item.recent.map((step, index) => (
                <li key={index} className={cn('truncate', index === 0 && item.status === 'running' && 'text-foreground/80')}>
                  {step.tool}{step.detail ? ` ${step.detail}` : ''}
                </li>
              ))}
            </ol>
          )}
          {item.workflowAgents && item.workflowAgents.length > 0 && (
            <ul className="flex flex-col gap-0.5 text-[11px]">
              {item.workflowAgents.map((agent) => (
                <li key={agent.agentId ?? agent.index} className="flex min-w-0 items-center gap-1.5">
                  <StatusIcon
                    className="h-3 w-3"
                    status={agent.state === 'done' ? 'completed' : agent.state === 'failed' ? 'failed' : agent.state === 'running' ? 'running' : 'stopped'}
                  />
                  <span className="min-w-0 truncate text-foreground/80">{describeWorkflowAgent(agent)}</span>
                  {agent.state === 'running' && agent.lastToolName && (
                    <span className="min-w-0 truncate font-mono text-muted-foreground">{agent.lastToolName}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {item.prompt && (
            <section className="flex flex-col gap-0.5">
              <h4 className="text-[10px] font-semibold text-muted-foreground">{t('workflow.rail.taskLabel', 'Task')}</h4>
              <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[11px] text-muted-foreground">
                {item.prompt}
              </p>
            </section>
          )}
          {item.result && (
            <section className="flex flex-col gap-0.5" onClick={(event) => event.stopPropagation()}>
              <h4 className="text-[10px] font-semibold text-muted-foreground">{t('workflow.rail.resultLabel', 'Result')}</h4>
              <div className="max-h-72 cursor-text overflow-y-auto text-[11px]">
                <MarkdownContent content={item.result} className="prose prose-sm max-w-none text-[11px] dark:prose-invert" />
              </div>
            </section>
          )}
          <div className="flex gap-1.5 pt-0.5">
            <button
              type="button"
              data-naru="agent-rail-detail"
              onClick={(event) => { event.stopPropagation(); onShowDetail(); }}
              className="rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-foreground hover:bg-muted"
            >
              {t('workflow.rail.showDetail', 'See the whole work')}
            </button>
            {onStop && (
              <button
                type="button"
                onClick={(event) => { event.stopPropagation(); onStop(); }}
                className="rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-red-600 hover:bg-muted dark:text-red-400"
              >
                {t('workflow.stopTask', 'Stop')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
RailCard.displayName = 'RailCard';

const CHANGED_FILES_SHOWN = 8;

/** naru: "바뀐 파일 N개" — the list, each file opens where it is, and the way on to source control. */
function ChangedFilesCard({ files, onFileOpen, onShowChanges }: { files: ChangedFile[]; onFileOpen?: (path: string) => void; onShowChanges?: () => void }) {
  const { t } = useTranslation('chat');
  const hidden = files.length - CHANGED_FILES_SHOWN;
  return (
    <section data-naru="changed-files-card" className="flex flex-col gap-1 rounded-md border border-border/60 bg-card px-2.5 py-2 text-xs">
      <h3 className="font-semibold text-foreground">
        {t('changes.title', { count: files.length, defaultValue: 'Changed files {{count}}' })}
      </h3>
      <ul className="flex flex-col">
        {files.slice(0, CHANGED_FILES_SHOWN).map((file) => (
          <li key={file.path}>
            <button
              type="button"
              title={file.path}
              onClick={() => onFileOpen?.(file.path)}
              className="flex w-full min-w-0 items-center gap-1.5 rounded py-0.5 text-left text-muted-foreground hover:text-foreground"
            >
              <FileText className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{file.name}</span>
              {file.added !== null && file.added > 0 && <span className="flex-shrink-0 tabular-nums text-green-700 dark:text-green-400">+{file.added}</span>}
              {file.removed !== null && file.removed > 0 && <span className="flex-shrink-0 tabular-nums text-red-600 dark:text-red-400">-{file.removed}</span>}
            </button>
          </li>
        ))}
      </ul>
      {hidden > 0 && <p className="text-muted-foreground">{t('changes.more', { count: hidden, defaultValue: '{{count}} more' })}</p>}
      {onShowChanges && (
        <button
          type="button"
          data-naru="changed-files-details"
          onClick={onShowChanges}
          className="mt-0.5 self-start rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-foreground hover:bg-muted"
        >
          {t('changes.details', { defaultValue: 'See details' })}
        </button>
      )}
    </section>
  );
}

/**
 * Rendered by ChatInterface beside the chat on a wide window: the agents and
 * workflows the session handed work to, one card each, running ones first. A
 * card shows its name, what it was asked (or, once done, the start of its
 * answer) and what it is doing now; clicking it opens its latest steps, the
 * whole task and answer, and its controls. The header folds the panel to a strip of status
 * icons. It appears while work runs and leaves shortly after it all finishes
 * (it stays while anything failed, until the next message).
 */
export const AgentRail = memo(({ messages, tasks, isProcessing, sessionId, sendMessage, createDiff, selectedProject, schedules, onCancelSchedule, changedFiles = [], onFileOpen, onShowChanges, crossAgents = [], onOpenCrossAgentChat, onStopCrossAgent, onDeleteCrossAgentBranch, provider, model }: AgentRailProps) => {
  const { t } = useTranslation();
  const { t: tChat } = useTranslation('chat');
  const scheduleCards = useMemo(() => orderScheduleCards(schedules ?? []), [schedules]);
  const [openSchedules, setOpenSchedules] = useState<Set<string>>(() => new Set());
  const items = useMemo(() => listAgentRailItems(messages, tasks, isProcessing, model), [messages, tasks, isProcessing, model]);
  const runningCount = items.filter((item) => item.status === 'running').length;
  const finishedCount = items.length - runningCount;
  const failed = items.some((item) => item.status === 'failed');
  const active = runningCount > 0 || (isProcessing && items.length > 0);
  // A background agent's answer can land after the panel has already left
  // (it arrives with the report, a beat after the agent ends). Each new answer
  // brings the panel back for another linger, so it is seen.
  const answeredCount = items.filter((item) => item.result).length;

  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [openKeys, setOpenKeys] = useState<Set<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const [lingering, setLingering] = useState(false);
  // The card whose whole work is open in the popup; looked up again each render so it stays live.
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const detailItem = detailKey ? items.find((item) => item.key === detailKey) ?? null : null;
  // Seen running in this view: a session opened after its work ended shows no panel.
  const sawActive = useRef(false);

  useEffect(() => {
    if (active) {
      sawActive.current = true;
      setLingering(false);
      return undefined;
    }
    if (!sawActive.current) {
      return undefined;
    }
    setLingering(true);
    const timer = setTimeout(() => setLingering(false), LINGER_MS);
    return () => clearTimeout(timer);
  }, [active, answeredCount]);

  useEffect(() => {
    if (runningCount === 0) {
      return undefined;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [runningCount]);

  // An open popup keeps the panel (and so itself) up past the linger.
  const agentsVisible = items.length > 0 && (active || lingering || (failed && sawActive.current) || detailItem !== null);
  const schedulesVisible = scheduleCards.length > 0;
  const filesVisible = changedFiles.length > 0;
  const crossVisible = crossAgents.length > 0;
  const crossRunning = crossAgents.filter((run) => run.status === 'running').length;
  if (!agentsVisible && !schedulesVisible && !filesVisible && !crossVisible) {
    return null;
  }
  const scheduleNow = new Date();
  const pendingSchedules = scheduleCards.filter((row) => row.status === 'pending').length;
  const schedulesLabel = tChat('schedule.chip', { count: pendingSchedules, defaultValue: 'Scheduled {{count}}' });
  const filesLabel = tChat('changes.title', { count: changedFiles.length, defaultValue: 'Changed files {{count}}' });
  const toggleSchedule = (id: string) => {
    setOpenSchedules((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleCollapsed = () => {
    setCollapsed((previous) => {
      const next = !previous;
      try {
        localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        // A blocked store only means the choice is not remembered.
      }
      return next;
    });
  };
  const toggleCard = (key: string) => {
    setOpenKeys((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const summary = runningCount > 0
    ? t('workflow.rail.running', { count: runningCount, defaultValue: '{{count}} running' })
    : t('workflow.rail.allDone', { count: items.length, defaultValue: 'All {{count}} finished' });
  const finishedNote = runningCount > 0 && finishedCount > 0
    ? t('workflow.rail.finished', { count: finishedCount, defaultValue: '{{count}} done' })
    : '';
  const longest = Math.max(0, ...items.map((item) => elapsedOf(item, now) ?? 0));
  const crossLabel = tChat('crossAgent.title', 'Handed to other AIs');
  const toggleLabel = agentsVisible || (crossVisible && !schedulesVisible)
    ? (collapsed ? t('workflow.rail.expand', 'Show agents') : t('workflow.rail.collapse', 'Hide agents'))
    : schedulesVisible
      ? (collapsed ? tChat('schedule.railExpand', 'Show schedules') : tChat('schedule.railCollapse', 'Hide schedules'))
      : (collapsed ? tChat('changes.railExpand', 'Show changed files') : tChat('changes.railCollapse', 'Hide changed files'));

  return (
    <aside
      data-naru="agent-rail"
      data-collapsed={collapsed}
      data-agents={agentsVisible}
      data-schedules={scheduleCards.length}
      aria-label={agentsVisible ? t('workflow.rail.title', 'Agents') : crossVisible ? crossLabel : schedulesVisible ? tChat('schedule.panelTitle', 'Scheduled') : filesLabel}
      className={cn(
        'flex h-full min-h-0 flex-shrink-0 flex-col border-l border-border/60 bg-background',
        collapsed ? 'w-11' : 'w-80',
      )}
    >
      <button
        type="button"
        data-naru="agent-rail-toggle"
        onClick={toggleCollapsed}
        aria-expanded={!collapsed}
        title={toggleLabel}
        aria-label={toggleLabel}
        className={cn(
          'flex flex-shrink-0 items-center gap-2 text-left hover:bg-muted/60',
          collapsed ? 'flex-col px-0 py-3' : 'h-11 px-3',
        )}
      >
        {agentsVisible || crossVisible
          ? <Bot className="h-4 w-4 flex-shrink-0 text-purple-600 dark:text-purple-400" />
          : schedulesVisible
            ? <CalendarClock className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
            : <FileDiff className="h-4 w-4 flex-shrink-0 text-muted-foreground" />}
        {collapsed ? (
          agentsVisible || crossVisible ? (
            <span className="text-[11px] font-semibold tabular-nums text-purple-600 dark:text-purple-400">
              {runningCount + crossRunning > 0 ? runningCount + crossRunning : '✓'}
            </span>
          ) : (
            <span className="text-[11px] font-semibold tabular-nums text-muted-foreground">{schedulesVisible ? pendingSchedules : changedFiles.length}</span>
          )
        ) : !agentsVisible ? (
          <>
            <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">{crossVisible ? crossLabel : schedulesVisible ? schedulesLabel : filesLabel}</span>
            <PanelRightClose className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
          </>
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate text-xs">
              <span className="font-semibold text-foreground">{summary}</span>
              {finishedNote && <span className="text-muted-foreground"> · {finishedNote}</span>}
            </span>
            {longest > 0 && runningCount > 0 && (
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{formatRailElapsed(longest)}</span>
            )}
            <PanelRightClose className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
          </>
        )}
      </button>

      {collapsed ? (
        <div className="flex flex-col items-center gap-2.5 overflow-y-auto pb-3">
          {agentsVisible && items.map((item) => (
            <button
              key={item.key}
              type="button"
              title={item.name}
              aria-label={item.name}
              onClick={() => {
                setOpenKeys((previous) => new Set(previous).add(item.key));
                toggleCollapsed();
              }}
              className="flex h-6 w-6 items-center justify-center rounded hover:bg-muted"
            >
              <StatusIcon status={item.status} />
            </button>
          ))}
          {schedulesVisible && agentsVisible && (
            <button
              type="button"
              title={schedulesLabel}
              aria-label={schedulesLabel}
              data-naru="schedule-rail-collapsed"
              onClick={toggleCollapsed}
              className="mt-1 flex flex-col items-center gap-0.5 rounded px-1 py-1 hover:bg-muted"
            >
              <CalendarClock className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-[10px] font-semibold tabular-nums text-muted-foreground">{pendingSchedules}</span>
            </button>
          )}
          {schedulesVisible && scheduleCards.filter(scheduleNeedsLook).map((row) => (
            <button
              key={row.id}
              type="button"
              title={row.content}
              aria-label={row.content}
              onClick={() => {
                setOpenSchedules((previous) => new Set(previous).add(row.id));
                toggleCollapsed();
              }}
              className="flex h-6 w-6 items-center justify-center rounded hover:bg-muted"
            >
              <ScheduleStatusIcon row={row} className={row.status === 'pending' ? 'text-amber-500' : undefined} />
            </button>
          ))}
          {filesVisible && (agentsVisible || schedulesVisible) && (
            <button
              type="button"
              title={filesLabel}
              aria-label={filesLabel}
              data-naru="changed-files-collapsed"
              onClick={toggleCollapsed}
              className="mt-1 flex flex-col items-center gap-0.5 rounded px-1 py-1 hover:bg-muted"
            >
              <FileDiff className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-[10px] font-semibold tabular-nums text-muted-foreground">{changedFiles.length}</span>
            </button>
          )}
          <PanelRightOpen className="mt-1 h-4 w-4 text-muted-foreground/60" aria-hidden />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto border-t border-border/60 p-2">
          {agentsVisible && items.map((item) => {
            const stop = item.status === 'running' && item.taskId && sessionId
              ? () => sendMessage({ type: 'chat.stop-task', sessionId, taskId: item.taskId })
              : undefined;
            return (
              <RailCard
                key={item.key}
                item={item}
                provider={provider}
                now={now}
                open={openKeys.has(item.key)}
                onToggle={() => toggleCard(item.key)}
                onShowDetail={() => setDetailKey(item.key)}
                onStop={stop}
              />
            );
          })}
          {crossVisible && (
            <CrossAgentSection
              runs={crossAgents}
              withHeading={agentsVisible}
              onOpenChat={(id) => onOpenCrossAgentChat?.(id)}
              onStop={(id) => onStopCrossAgent?.(id)}
              onDeleteBranch={onDeleteCrossAgentBranch}
              // The same frame the chat's approval card sends; requestId routes it to the sub-agent's run.
              onAnswer={(requestId, allow) => sendMessage({ type: 'chat.permission-response', requestId, allow })}
            />
          )}
          {schedulesVisible && (
            <section data-naru="schedule-rail" className="flex flex-col gap-1.5">
              {(agentsVisible || crossVisible) && (
                <h3 className="mt-2 flex items-center gap-1.5 px-1 text-[11px] font-semibold text-muted-foreground">
                  <CalendarClock className="h-3.5 w-3.5" aria-hidden />
                  {schedulesLabel}
                </h3>
              )}
              {scheduleCards.map((row) => (
                <ScheduleRailCard
                  key={row.id}
                  row={row}
                  now={scheduleNow}
                  open={openSchedules.has(row.id)}
                  onToggle={() => toggleSchedule(row.id)}
                  onCancel={(id) => onCancelSchedule?.(id)}
                />
              ))}
            </section>
          )}
          {filesVisible && (
            <ChangedFilesCard files={changedFiles} onFileOpen={onFileOpen} onShowChanges={onShowChanges} />
          )}
        </div>
      )}
      <AgentDetailDialog
        item={detailItem}
        elapsed={detailItem ? elapsedOf(detailItem, now) : undefined}
        sessionId={sessionId}
        onClose={() => setDetailKey(null)}
        onFileOpen={onFileOpen}
        createDiff={createDiff}
        selectedProject={selectedProject}
      />
    </aside>
  );
});
AgentRail.displayName = 'AgentRail';
