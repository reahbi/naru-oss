import { createContext, memo, useCallback, useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert, CircleCheck, CircleDashed, CornerUpLeft, GitBranch, Loader2, Share2, Trash2, X } from 'lucide-react';

import { api } from '@/shared/api';
import type { CrossAgentRun, LLMProvider, SubagentReportItem } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';
import { cn } from '@/shared/utils';
import WebSocketContext from '@/shared/context/WebSocketContext';
import { MarkdownContent } from '@/modules/chat/tools/ContentRenderers/MarkdownContent';
import { AgentSpecChips } from '@/modules/chat/transcript/AgentSpecChips';
import { formatRailElapsed } from '@/modules/chat/utils/agentRail';
import { formatAgentSpec } from '@/modules/chat/utils/modelLabel';

/**
 * naru (docs/specs/cross-model-subagents.md): work a conversation handed other
 * AIs with run_agent. Each run is a hidden child conversation — in no sidebar
 * list — shown here as a card in its parent's agent rail; the parent is woken
 * with its report when it ends.
 */

const PROVIDER_NAMES: Record<string, string> = { claude: 'Claude', gemini: 'Gemini', codex: 'Codex' };
export const providerName = (provider: string) => PROVIDER_NAMES[provider] ?? provider;

/** A card stays this long after its report came back; running ones always stay. */
const FINISHED_SHOWN_MS = 6 * 60 * 60 * 1000;
/** While a child works its card follows its steps; the server pushes only start and end. */
const POLL_MS = 3_000;

export function badgeOf(run: { provider: string; model: string | null; effort?: string | null }): string {
  const { modelLabel, effortLabel } = formatAgentSpec(run.model, run.effort);
  return [providerName(run.provider), modelLabel, effortLabel].filter(Boolean).join(' · ');
}

/** The cards of one conversation, and its parent when it is itself a child. Live through `subagent_runs_changed`. */
export function useCrossAgents(sessionId: string | null) {
  const [runs, setRuns] = useState<CrossAgentRun[]>([]);
  const [parentSessionId, setParentSessionId] = useState<string | null>(null);
  const subscribe = useContext(WebSocketContext)?.subscribe;

  const load = useCallback(async () => {
    if (!sessionId) {
      setRuns([]);
      setParentSessionId(null);
      return;
    }
    try {
      const response = await api.crossAgents(sessionId);
      if (!response.ok) return;
      const body = await response.json() as { data?: { runs?: CrossAgentRun[]; parentSessionId?: string | null } };
      setRuns(Array.isArray(body.data?.runs) ? body.data.runs : []);
      setParentSessionId(body.data?.parentSessionId ?? null);
    } catch {
      // A failed read keeps what is shown; the next change or poll tries again.
    }
  }, [sessionId]);

  useEffect(() => {
    setRuns([]);
    setParentSessionId(null);
    void load();
  }, [load]);

  useEffect(() => {
    if (!subscribe || !sessionId) return undefined;
    return subscribe((event) => {
      const change = event as { kind?: string; sessionId?: string };
      if (change.kind === 'subagent_runs_changed' && change.sessionId === sessionId) void load();
    });
  }, [subscribe, sessionId, load]);

  const running = runs.some((run) => run.status === 'running');
  useEffect(() => {
    if (!running) return undefined;
    // Approval waits and missed events: a slow look while anything works.
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  const stop = useCallback(async (runId: string) => {
    if (!sessionId) return;
    await api.stopCrossAgent(sessionId, runId).catch(() => null);
    void load();
  }, [sessionId, load]);

  const deleteBranch = useCallback(async (runId: string) => {
    if (!sessionId) return;
    await api.deleteCrossAgentBranch(sessionId, runId).catch(() => null);
    void load();
  }, [sessionId, load]);

  const now = Date.now();
  const visible = runs.filter((run) => run.status === 'running'
    || !run.finishedAt
    || now - Date.parse(run.finishedAt) < FINISHED_SHOWN_MS);
  return { runs: visible, parentSessionId, stop, deleteBranch };
}

function RunStatusIcon({ run }: { run: CrossAgentRun }) {
  if (run.status === 'running') {
    return run.awaitingApproval
      ? <CircleDashed className="h-3.5 w-3.5 flex-shrink-0 text-amber-500" />
      : <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin text-purple-600 dark:text-purple-400" />;
  }
  if (run.status === 'completed') return <CircleCheck className="h-3.5 w-3.5 flex-shrink-0 text-emerald-600 dark:text-emerald-400" />;
  if (run.status === 'failed' || run.status === 'interrupted') return <CircleAlert className="h-3.5 w-3.5 flex-shrink-0 text-red-600 dark:text-red-400" />;
  return <CircleDashed className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground/70" />;
}

type CardProps = {
  run: CrossAgentRun;
  now: number;
  onOpenChat: (sessionId: string) => void;
  onStop: (runId: string) => void;
  onAnswer?: (requestId: string, allow: boolean) => void;
};

/** A request the sub-agent waits on, answered here like the approval card in the chat. */
function ApprovalRow({ request, onAnswer }: { request: { requestId: string; tool: string; detail: string }; onAnswer?: (requestId: string, allow: boolean) => void }) {
  const { t } = useTranslation('chat');
  return (
    <div data-naru="cross-agent-approval" className="mt-1.5 rounded border border-amber-500/50 bg-amber-50/60 px-2 py-1.5 dark:bg-amber-950/30" onClick={(event) => event.stopPropagation()}>
      <p className="text-[11px] text-foreground">
        {t('crossAgent.approvalAsk')} <span className="font-mono">{request.tool}</span>
      </p>
      {request.detail && <p className="mt-0.5 break-all font-mono text-[11px] text-muted-foreground">{request.detail}</p>}
      {onAnswer && (
        <div className="mt-1 flex gap-1.5">
          <button type="button" data-naru="cross-agent-allow" onClick={() => onAnswer(request.requestId, true)} className="rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-foreground hover:bg-muted">
            {t('crossAgent.allow')}
          </button>
          <button type="button" onClick={() => onAnswer(request.requestId, false)} className="rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-red-600 hover:bg-muted dark:text-red-400">
            {t('crossAgent.deny')}
          </button>
        </div>
      )}
    </div>
  );
}

const CrossAgentCard = memo(({ run, now, onOpenChat, onStop, onDeleteBranch, onAnswer }: CardProps & { onDeleteBranch?: (runId: string) => void }) => {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  const [deletingBranch, setDeletingBranch] = useState(false);
  const started = Date.parse(run.startedAt);
  const ended = run.finishedAt ? Date.parse(run.finishedAt) : now;
  const elapsed = Number.isFinite(started) ? Math.max(0, ended - started) : undefined;
  const statusText = run.status === 'running'
    ? (run.awaitingApproval ? t('crossAgent.awaitingApproval') : run.stalled ? t('crossAgent.stalled') : t('crossAgent.running'))
    : t(`crossAgent.${run.status}`);
  const step = run.status === 'running' ? run.recent?.[0] : undefined;
  const line = run.status === 'running'
    ? (step ? `${step.tool}${step.detail ? ` ${step.detail}` : ''}` : run.prompt.split('\n').find((part) => part.trim()) ?? '')
    : (run.resultPreview?.split('\n').find((part) => part.trim()) ?? run.error ?? '');

  return (
    <div
      data-naru="cross-agent-card"
      role="button"
      tabIndex={0}
      aria-expanded={open}
      onClick={() => setOpen((value) => !value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          setOpen((value) => !value);
        }
      }}
      className={cn(
        'cursor-pointer rounded-md border bg-card px-2.5 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        open ? 'border-purple-500/50 dark:border-purple-400/50' : 'border-border/60 hover:border-purple-500/40',
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <RunStatusIcon run={run} />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={run.role}>{run.role}</span>
        {elapsed !== undefined && (
          <span className="flex-shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{formatRailElapsed(elapsed)}</span>
        )}
      </div>
      <div data-naru="cross-agent-spec" className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1 pl-5 text-[11px] text-muted-foreground">
        <LLMProviderLogo provider={run.provider as LLMProvider} className="h-3 w-3 flex-shrink-0" />
        <span className="truncate font-medium text-foreground/85">{providerName(run.provider)}</span>
        <AgentSpecChips model={run.model} effort={run.effort} />
        <span className="flex-shrink-0">{statusText}{run.reported && run.status !== 'running' ? ` · ${t('crossAgent.reported')}` : ''}</span>
        {run.worktreeBranch && (
          <span
            data-naru="cross-agent-branch"
            className="inline-flex max-w-full items-center gap-0.5 truncate rounded bg-muted px-1.5 py-px font-mono text-[10px] text-foreground/80"
            title={run.worktreeDiffStat || run.worktreeBranch}
          >
            <GitBranch className="h-2.5 w-2.5 flex-shrink-0" aria-hidden />
            <span className="truncate">{run.worktreeBranch}</span>
          </span>
        )}
      </div>
      {line && !open && (
        <p className={cn('mt-0.5 truncate pl-5 text-[11px] text-foreground/80', step && 'font-mono')} title={line}>{line}</p>
      )}
      {run.status === 'running' && (run.approvals ?? []).map((request) => (
        <ApprovalRow key={request.requestId} request={request} onAnswer={onAnswer} />
      ))}
      {open && (
        <div className="mt-2 flex flex-col gap-1.5 border-t border-dashed border-border/70 pl-5 pt-2">
          {run.status === 'running' && (run.recent?.length ?? 0) > 0 && (
            <ol data-naru="cross-agent-steps" className="flex flex-col gap-px font-mono text-[11px] text-muted-foreground">
              {run.recent?.map((item, index) => (
                <li key={index} className={cn('truncate', index === 0 && 'text-foreground/80')}>{item.tool}{item.detail ? ` ${item.detail}` : ''}</li>
              ))}
            </ol>
          )}
          <section className="flex flex-col gap-0.5">
            <h4 className="text-[10px] font-semibold text-muted-foreground">{t('crossAgent.task')}</h4>
            <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[11px] text-muted-foreground">{run.prompt}</p>
          </section>
          {(run.resultPreview || run.error) && (
            <section className="flex flex-col gap-0.5" onClick={(event) => event.stopPropagation()}>
              <h4 className="text-[10px] font-semibold text-muted-foreground">{t('crossAgent.result')}</h4>
              <div className="max-h-72 cursor-text overflow-y-auto text-[11px]">
                <MarkdownContent content={run.resultPreview || run.error || ''} className="prose prose-sm max-w-none text-[11px] dark:prose-invert" />
              </div>
            </section>
          )}
          <div className="flex gap-1.5 pt-0.5">
            <button
              type="button"
              data-naru="cross-agent-open"
              onClick={(event) => { event.stopPropagation(); onOpenChat(run.childSessionId); }}
              className="rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-foreground hover:bg-muted"
            >
              {t('crossAgent.openChat')}
            </button>
            {run.status === 'running' && (
              <button
                type="button"
                onClick={(event) => { event.stopPropagation(); onStop(run.id); }}
                className="rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-red-600 hover:bg-muted dark:text-red-400"
              >
                {t('crossAgent.stop')}
              </button>
            )}
            {run.status !== 'running' && run.worktreeBranch && onDeleteBranch && (
              <button
                type="button"
                disabled={deletingBranch}
                data-naru="cross-agent-delete-branch"
                onClick={(event) => {
                  event.stopPropagation();
                  setDeletingBranch(true);
                  void Promise.resolve(onDeleteBranch(run.id)).finally(() => setDeletingBranch(false));
                }}
                className="inline-flex items-center gap-1 rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-red-600 disabled:opacity-50"
              >
                <Trash2 className="h-2.5 w-2.5" aria-hidden />
                {t('crossAgent.deleteBranch', { defaultValue: 'Delete branch' })}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
CrossAgentCard.displayName = 'CrossAgentCard';

/** The "다른 AI에게 맡긴 일" section of the agent rail. */
export function CrossAgentSection({ runs, onOpenChat, onStop, onDeleteBranch, onAnswer, withHeading }: {
  runs: CrossAgentRun[];
  onOpenChat: (sessionId: string) => void;
  onStop: (runId: string) => void;
  onDeleteBranch?: (runId: string) => void;
  onAnswer?: (requestId: string, allow: boolean) => void;
  withHeading: boolean;
}) {
  const { t } = useTranslation('chat');
  const [now, setNow] = useState(() => Date.now());
  const running = runs.some((run) => run.status === 'running');
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return (
    <section data-naru="cross-agent-rail" className="flex flex-col gap-1.5">
      {withHeading && (
        <h3 className="mt-2 flex items-center gap-1.5 px-1 text-[11px] font-semibold text-muted-foreground">
          <Share2 className="h-3.5 w-3.5" aria-hidden />
          {t('crossAgent.title')}
        </h3>
      )}
      {runs.map((run) => (
        <CrossAgentCard key={run.id} run={run} now={now} onOpenChat={onOpenChat} onStop={onStop} onDeleteBranch={onDeleteBranch} onAnswer={onAnswer} />
      ))}
    </section>
  );
}

/** The folded line a conversation shows where it was woken with run_agent reports. */
export function SubagentReportLine({ items }: { items: SubagentReportItem[] }) {
  const { t } = useTranslation('chat');
  const first = items[0];
  const label = items.length === 1 && first
    ? t('crossAgent.reportLineOne', { name: `${badgeOf(first)} "${first.role}"` })
    : t('crossAgent.reportLineMany', { count: items.length });
  const failed = items.some((item) => item.status !== 'completed');
  return (
    <details data-naru="subagent-report" className="w-full py-0.5">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
        <span className={cn('inline-block h-1.5 w-1.5 flex-shrink-0 rounded-full', failed ? 'bg-amber-400 dark:bg-amber-500' : 'bg-green-400 dark:bg-green-500')} />
        <span>{label}</span>
        <span className="text-[11px] underline decoration-dotted">{t('crossAgent.reportShow')}</span>
      </summary>
      <div className="mt-1 flex flex-col gap-2 border-l-2 border-border/60 pl-3">
        {items.map((item) => (
          <section key={item.id || item.role} className="flex flex-col gap-0.5">
            <h4 className="flex flex-wrap items-center gap-1 text-[11px] font-semibold text-muted-foreground">
              <LLMProviderLogo provider={item.provider as LLMProvider} className="h-3 w-3" />
              <span className="text-foreground/85">{providerName(item.provider)}</span>
              <AgentSpecChips model={item.model} effort={item.effort} />
              <span>· {item.role}</span>
            </h4>
            <MarkdownContent content={item.body} className="prose prose-sm max-w-none text-xs dark:prose-invert" />
          </section>
        ))}
      </div>
    </details>
  );
}

/** Shown at the top of a child conversation: whose work it is, and the way back. */
export function SubagentChildBanner({ parentSessionId, onOpenChat }: { parentSessionId: string; onOpenChat: (sessionId: string) => void }) {
  const { t } = useTranslation('chat');
  return (
    <div data-naru="subagent-child-banner" className="flex items-center gap-2 border-b border-border/60 bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1 truncate">{t('crossAgent.childNotice')}</span>
      <button
        type="button"
        onClick={() => onOpenChat(parentSessionId)}
        className="flex flex-shrink-0 items-center gap-1 rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-foreground hover:bg-muted"
      >
        <CornerUpLeft className="h-3 w-3" aria-hidden />
        {t('crossAgent.backToParent')}
      </button>
    </div>
  );
}

/**
 * What the transcript's run_agent cards and the narrow-screen strip read: the
 * conversation's runs and the ways to act on them. ChatInterface provides it.
 */
export type CrossAgentsValue = {
  runs: CrossAgentRun[];
  onOpenChat: (sessionId: string) => void;
  onStop: (runId: string) => void;
  onAnswer: (requestId: string, allow: boolean) => void;
};
export const CrossAgentsContext = createContext<CrossAgentsValue | null>(null);

function useTicking(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function elapsedOf(run: CrossAgentRun, now: number): number | undefined {
  const started = Date.parse(run.startedAt);
  const ended = run.finishedAt ? Date.parse(run.finishedAt) : now;
  return Number.isFinite(started) ? Math.max(0, ended - started) : undefined;
}

/**
 * naru: the running sub-agents above the transcript when the agent rail is not
 * beside the chat (a narrow window, the side view open). One line each — who,
 * which job, how long, what it is doing — with its approvals answerable here.
 */
export function CrossAgentStrip({ runs, onOpenChat, onStop, onAnswer }: CrossAgentsValue) {
  const { t } = useTranslation('chat');
  const running = runs.filter((run) => run.status === 'running');
  const now = useTicking(running.length > 0);
  if (running.length === 0) return null;
  return (
    <div
      data-naru="cross-agent-strip"
      role="status"
      aria-label={t('crossAgent.title')}
      className="mt-1 flex max-w-full flex-col gap-1 rounded-md border border-purple-500/30 bg-background/95 px-2 py-1 text-[11px] text-muted-foreground shadow-sm backdrop-blur"
    >
      {running.map((run) => {
        const elapsed = elapsedOf(run, now);
        const step = run.recent?.[0];
        const doing = run.awaitingApproval
          ? t('crossAgent.awaitingApproval')
          : run.stalled ? t('crossAgent.stalled')
          : step ? `${step.tool}${step.detail ? ` ${step.detail}` : ''}` : t('crossAgent.running');
        return (
          <div key={run.id} className="flex min-w-0 max-w-full flex-col">
            <span className="flex min-w-0 max-w-full items-center">
              <button
                type="button"
                data-naru="cross-agent-strip-item"
                onClick={() => onOpenChat(run.childSessionId)}
                title={`${badgeOf(run)} · ${run.role} · ${t('crossAgent.openChat')}`}
                className="flex min-w-0 max-w-md items-center gap-1.5 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
              >
                {run.awaitingApproval || run.stalled
                  ? <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-amber-500" />
                  : <span className="h-1.5 w-1.5 flex-shrink-0 animate-pulse rounded-full bg-purple-500 dark:bg-purple-400" />}
                <LLMProviderLogo provider={run.provider as LLMProvider} className="h-3 w-3 flex-shrink-0" />
                <span className="flex-shrink-0 font-medium text-foreground">{t('crossAgent.stripWho', { name: providerName(run.provider) })}</span>
                <AgentSpecChips model={run.model} effort={run.effort} className="flex-shrink-0" />
                <span className="min-w-0 truncate">{run.role}</span>
                {elapsed !== undefined && <span className="flex-shrink-0 font-mono tabular-nums">· {formatRailElapsed(elapsed)}</span>}
                <span className={cn('min-w-0 truncate text-muted-foreground/70', step && !run.awaitingApproval && 'font-mono')}>· {doing}</span>
              </button>
              <button
                type="button"
                onClick={() => onStop(run.id)}
                aria-label={t('crossAgent.stop')}
                title={t('crossAgent.stop')}
                className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-muted-foreground/60 hover:bg-muted hover:text-destructive"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
            {(run.approvals ?? []).map((request) => (
              <ApprovalRow key={request.requestId} request={request} onAnswer={onAnswer} />
            ))}
          </div>
        );
      })}
    </div>
  );
}

const RUN_ID = /\b(xa_[0-9a-f]{12})\b/;

function resultTextOf(toolResult: unknown): string {
  const content = (toolResult as { content?: unknown } | null)?.content;
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((part) => (part as { text?: string })?.text ?? '').join('') : '';
}

/** The run id a run_agent call's result names, or null when it was not started. */
export function readStartedRunId(toolResult: unknown): string | null {
  const text = resultTextOf(toolResult);
  if (!/Started sub-agent/.test(text)) return null;
  return RUN_ID.exec(text)?.[1] ?? null;
}

/**
 * naru: a run_agent call in the transcript — one folded line saying whom the
 * work went to and how it is going now, opening the child conversation on
 * click. The live state comes from the conversation's runs by the id the
 * call returned; an old call whose run is gone keeps what its input says.
 */
export function RunAgentCard({ toolInput, toolResult }: { toolInput: unknown; toolResult: unknown }) {
  const { t } = useTranslation('chat');
  const value = useContext(CrossAgentsContext);
  const input = (toolInput && typeof toolInput === 'object' ? toolInput : {}) as { provider?: string; model?: string; effort?: string; role?: string };
  const runId = readStartedRunId(toolResult);
  const run = runId ? value?.runs.find((item) => item.id === runId) : undefined;
  const now = useTicking(run?.status === 'running');
  const provider = run?.provider ?? input.provider ?? '';
  const model = run?.model ?? input.model ?? null;
  const effort = run?.effort ?? input.effort ?? null;
  const badge = badgeOf({ provider, model, effort });
  const role = run?.role ?? input.role ?? '';
  const result = resultTextOf(toolResult);
  const failedToStart = Boolean(toolResult) && !runId;
  const pending = !toolResult;
  const elapsed = run ? elapsedOf(run, now) : undefined;
  const status = pending
    ? t('crossAgent.starting')
    : failedToStart
      ? t('crossAgent.notStarted')
      : run
        ? (run.status === 'running' && run.awaitingApproval ? t('crossAgent.awaitingApproval') : run.status === 'running' && run.stalled ? t('crossAgent.stalled') : t(`crossAgent.${run.status}`))
        : '';
  const openable = Boolean(run && value);
  return (
    <div data-naru="run-agent-card" className="my-0.5 w-full">
      <button
        type="button"
        disabled={!openable}
        onClick={() => run && value?.onOpenChat(run.childSessionId)}
        title={failedToStart ? result : openable ? t('crossAgent.openChat') : undefined}
        className={cn(
          'inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/30 px-2 py-1 text-xs text-muted-foreground',
          openable ? 'border-purple-500/30 hover:border-purple-500/60 hover:text-foreground' : 'border-border/60',
        )}
      >
        {run ? <RunStatusIcon run={run} /> : failedToStart
          ? <CircleAlert className="h-3.5 w-3.5 flex-shrink-0 text-red-600 dark:text-red-400" />
          : <Share2 className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />}
        <span className="flex-shrink-0">{t('crossAgent.handedTo', { name: provider ? providerName(provider) : '' })}</span>
        {provider && <LLMProviderLogo provider={provider as LLMProvider} className="h-3 w-3 flex-shrink-0" />}
        <AgentSpecChips model={model} effort={effort} className="flex-shrink-0" />
        <span className="min-w-0 truncate font-medium text-foreground" title={badge}>{role}</span>
        {status && <span className="flex-shrink-0">· {status}</span>}
        {elapsed !== undefined && <span className="flex-shrink-0 font-mono tabular-nums">· {formatRailElapsed(elapsed)}</span>}
      </button>
      {failedToStart && result && <p className="mt-0.5 pl-2 text-[11px] text-red-600 dark:text-red-400">{result.replace(/^Not started:\s*/, '')}</p>}
    </div>
  );
}
