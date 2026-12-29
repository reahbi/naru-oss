import type {
  BackgroundTaskStatus,
  BackgroundTaskSummary,
  ChatMessage,
  SubagentActivity,
  WorkflowAgentProgress,
} from '@/shared/types';
import {
  describeWorkflowAgent,
  findCurrentWorkflowAgent,
  ownBackgroundTasks,
  readBackgroundTaskId,
  readBackgroundTaskStatus,
  resolveBackgroundTaskStatus,
} from '@/modules/chat/utils/backgroundTasks';
import { parseToolPayload } from '@/modules/chat/utils/messageTransforms';
import { computeToolFacts } from '@/modules/chat/utils/turnLine';

/** One tool call as a line of the panel: `Read` + `ChatInterface.tsx`. */
export type AgentRailStep = { tool: string; detail: string };

/**
 * One piece of work the agent panel lists: a subagent or a workflow run —
 * what Claude handed off — drawn from the tool call that launched it, or, for
 * a task whose launch row is on a page not loaded yet, from the activity map.
 * Shell commands are not listed: they are Claude's own steps, not work it
 * delegated (naru 2026-11-13), and a backgrounded one shows in the strip.
 */
export type AgentRailItem = {
  /** The launching call's id, or the task id for a task with no loaded row. */
  key: string;
  kind: 'agent' | 'workflow';
  /** The launch row, for revealing it in the transcript; absent for a task with no loaded row. */
  message?: ChatMessage;
  /** The task was launched by one of the session's agents, so no row of this transcript is its. */
  nested?: boolean;
  name: string;
  /** An agent's preset (Explore, general-purpose), when it has one. */
  agentType?: string;
  /** The model the agent runs on (explicit, reported, or inherited from the session). */
  model?: string;
  /** Optional reasoning effort / think level, when explicitly known. */
  effort?: string;
  status: BackgroundTaskStatus;
  startedAt: number;
  /** How long it took, once that is known; a running item counts from `startedAt`. */
  durationMs?: number;
  toolCount?: number;
  tokens?: number;
  /** What it is doing now; only for a running item. */
  current?: AgentRailStep;
  /** Its latest tool calls, newest first. */
  recent: AgentRailStep[];
  /** What it was asked to do. */
  prompt?: string;
  /** What it handed back, once it has; plain report text, framing removed. */
  result?: string;
  /** The id `chat.stop-task` addresses; only for work the SDK runs as a task. */
  taskId?: string;
  /** A workflow's agents, as its latest progress event lists them. */
  workflowAgents?: WorkflowAgentProgress[];
};

const RECENT_STEPS = 5;

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function readInput(message: ChatMessage): Record<string, unknown> {
  const input = parseToolPayload(message.toolInput);
  return input && typeof input === 'object' ? input as Record<string, unknown> : {};
}

/** A timeline entry as the step the panel shows, using the same "what" the turn line uses. */
function toStep(entry: SubagentActivity): AgentRailStep {
  const facts = computeToolFacts({
    type: 'assistant',
    content: '',
    timestamp: entry.timestamp ?? '',
    isToolUse: true,
    toolName: entry.toolName,
    toolInput: entry.toolInput as ChatMessage['toolInput'],
    toolResult: entry.toolResult,
  } as ChatMessage);
  return { tool: entry.toolName || 'Tool', detail: facts.detail };
}

function toTime(timestamp: string | number | Date | undefined): number {
  const time = timestamp === undefined ? NaN : new Date(timestamp).getTime();
  return Number.isFinite(time) ? time : 0;
}

/**
 * Where an agent the session spawned stands. A background launch's tool
 * result is only its acknowledgement, so it settles nothing; a foreground
 * agent's result is its answer. A foreground call with no result in a session
 * that is no longer running never got one.
 */
export function readSubagentStatus(message: ChatMessage, isProcessing: boolean): BackgroundTaskStatus {
  const reported = resolveBackgroundTaskStatus(message.subagent?.status, message.taskStatus?.status);
  if (reported) {
    return reported;
  }
  const isAsyncLaunch = Boolean((message.toolResult?.toolUseResult as { isAsync?: boolean } | undefined)?.isAsync);
  if (message.toolResult && !isAsyncLaunch) {
    return message.toolResult.isError ? 'failed' : 'completed';
  }
  return isAsyncLaunch || isProcessing ? 'running' : 'stopped';
}

/** A tool result's text, whether it came as a string or as content blocks. */
function readText(content: unknown): string {
  if (Array.isArray(content)) {
    return content
      .filter((part) => typeof part === 'object' && part !== null && (part as { type?: string }).type === 'text')
      .map((part) => String((part as { text?: string }).text ?? ''))
      .join('\n\n');
  }
  if (typeof content !== 'string') {
    return '';
  }
  const trimmed = content.trim();
  if (trimmed.startsWith('[{')) {
    try {
      return readText(JSON.parse(trimmed));
    } catch {
      return content;
    }
  }
  return content;
}

/** A background launch's acknowledgement: bookkeeping, not an answer. */
const LAUNCH_ACK = /^(Async agent launched|Workflow launched|Command running in background)/;
/** The harness frame around a foreground agent's report, up to the report itself. */
const HAND_BACK = /\[Subagent hand-back\][\s\S]*?The report follows:\n/;
/** A note the harness puts ahead of a report, such as `<tools-used-before-summary>Bash</tools-used-before-summary>`. */
const LEADING_NOTE = /^\s*<([a-z][a-z0-9-]*)>[\s\S]*?<\/\1>\s*/;

function dropLeadingNotes(text: string): string {
  let rest = text;
  while (LEADING_NOTE.test(rest)) {
    rest = rest.replace(LEADING_NOTE, '');
  }
  return rest;
}

/**
 * The report an agent or workflow handed back, as plain text. A foreground
 * agent's structured result carries it clean; its tool result wraps it in the
 * harness frame (indented, with the agent id and usage trailing). A background
 * launch's tool result is its acknowledgement until a history load folds the
 * completion report onto it; live, the report is the notification row.
 */
export function readAgentResult(message: ChatMessage, notified?: string): string {
  const structured = (message.toolResult?.toolUseResult as { content?: unknown } | undefined)?.content;
  const fromStructured = dropLeadingNotes(readText(structured)).trim();
  if (fromStructured) {
    return fromStructured;
  }
  let text = readText(message.toolResult?.content).trim();
  if (!text || LAUNCH_ACK.test(text)) {
    return notified?.trim() ?? '';
  }
  const frame = HAND_BACK.exec(text);
  if (frame) {
    text = text.slice(frame.index + frame[0].length).split('\n').map((line) => line.replace(/^ {2}/, '')).join('\n');
  }
  text = dropLeadingNotes(text);
  return text
    .replace(/\n?<usage>[\s\S]*?<\/usage>\s*$/, '')
    .replace(/\n?agentId: \S+ \([^\n]*\)\s*$/, '')
    .trim();
}

/**
 * The opening of a report, for a card's one line: the first paragraph that is
 * not a heading or a rule, with list markers and emphasis marks dropped.
 */
export function firstParagraph(text: string): string {
  const lines: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) {
      if (lines.length > 0) break;
      continue;
    }
    if (/^(#{1,6}\s|[-*_]{3,}$|```|\|)/.test(line)) {
      if (lines.length > 0) break;
      continue;
    }
    lines.push(line.replace(/^([-*+]|\d+[.)])\s+/, ''));
  }
  return lines.join(' ').replace(/\*\*|__/g, '').trim();
}

function describeAgent(message: ChatMessage, isProcessing: boolean, notified?: string, fallbackModel?: string): AgentRailItem {
  const input = readInput(message);
  const live = message.taskStatus;
  const status = readSubagentStatus(message, isProcessing);
  const startedAt = toTime(message.timestamp);
  const tools = (message.subagentActivity ?? []).filter((entry) => entry.kind === 'tool');
  const recent = tools.slice(-RECENT_STEPS).reverse().map(toStep);
  const launchDescription = message.subagent?.description || str(input.description);
  const reportedModel = message.subagent?.model?.trim() || '';
  const inputModel = str(input.model).trim();
  const explicitModel = reportedModel || (inputModel && inputModel.toLowerCase() !== 'inherit' ? inputModel : '');
  const resolvedModel = explicitModel || fallbackModel?.trim() || undefined;
  const rawEffort = str(input.effort).trim();
  const effort = rawEffort && rawEffort.toLowerCase() !== 'default' ? rawEffort : undefined;

  let current: AgentRailStep | undefined;
  if (status === 'running') {
    // The streamed timeline names the call and its target. Before its first
    // call streams in (or after a reload, until history catches up) the
    // task's progress events say in their description what it is doing.
    if (recent[0]) {
      current = recent[0];
    } else if (live?.description && live.description !== launchDescription) {
      current = { tool: '', detail: live.description };
    }
  }

  const lastActivityAt = toTime(tools.at(-1)?.timestamp);
  return {
    key: message.toolId ?? `agent-${startedAt}`,
    kind: 'agent',
    message,
    name: launchDescription || live?.description || 'Agent',
    agentType: message.subagent?.type || str(input.subagent_type) || undefined,
    model: resolvedModel,
    effort,
    status,
    startedAt,
    // naru (history-loading P0): history carries the agent's own report of
    // both, not its timeline, so a reloaded page still counts them.
    durationMs: status === 'running'
      ? undefined
      : live?.usage?.durationMs ?? message.subagent?.durationMs ?? (lastActivityAt > startedAt ? lastActivityAt - startedAt : undefined),
    toolCount: live?.usage?.toolUses ?? message.subagent?.toolUseCount ?? (tools.length > 0 ? tools.length : undefined),
    tokens: live?.usage?.totalTokens,
    current,
    recent,
    prompt: str(input.prompt) || undefined,
    result: status === 'running' ? undefined : readAgentResult(message, notified) || undefined,
    taskId: readBackgroundTaskId(message),
  };
}

function describeWorkflow(message: ChatMessage, notified?: string): AgentRailItem {
  const live = message.taskStatus;
  const input = readInput(message);
  const status = readBackgroundTaskStatus(message) ?? 'running';
  const agents = live?.agents;
  const currentAgent = status === 'running' ? findCurrentWorkflowAgent(agents) : undefined;
  return {
    key: message.toolId ?? `workflow-${message.timestamp}`,
    kind: 'workflow',
    message,
    name: message.workflow?.name || live?.workflowName || 'Workflow',
    status,
    startedAt: toTime(message.timestamp),
    durationMs: status === 'running' ? undefined : live?.usage?.durationMs,
    toolCount: live?.usage?.toolUses,
    tokens: live?.usage?.totalTokens,
    current: currentAgent
      ? {
          tool: describeWorkflowAgent(currentAgent),
          detail: [currentAgent.lastToolName, currentAgent.lastToolSummary].filter(Boolean).join(' '),
        }
      : undefined,
    recent: [],
    prompt: message.workflow?.description || str(input.description) || undefined,
    result: status === 'running' ? undefined : readAgentResult(message, notified) || undefined,
    taskId: readBackgroundTaskId(message),
    workflowAgents: agents,
  };
}

function describeUnloadedTask(task: BackgroundTaskSummary): AgentRailItem {
  return {
    key: task.taskId,
    kind: task.taskType === 'local_workflow' ? 'workflow' : 'agent',
    nested: task.nested,
    name: task.workflowName ?? task.description,
    status: 'running',
    startedAt: task.startedAt,
    recent: [],
    taskId: task.taskId,
  };
}

function isLaunchRow(message: ChatMessage): message is ChatMessage & { toolId: string } {
  if (!message.isToolUse || !message.toolId) {
    return false;
  }
  return Boolean(message.isSubagentContainer) || message.toolName === 'Workflow';
}

/** Task types the panel lists from the activity map: handed-off work, not commands or monitors. */
function isDelegatedTask(task: BackgroundTaskSummary): boolean {
  return task.taskType === 'local_workflow' || /agent$/.test(task.taskType ?? '');
}

/**
 * The work the agent panel lists for a session: every agent and workflow
 * launched since the user's latest message, finished or not, and any launched
 * before it that is still running. Running ones first, each group in launch
 * order.
 *
 * `tasks` is the activity map's word on the session's running tasks; a task
 * whose launch row is not loaded is listed from there so it can be seen and
 * stopped.
 */
export function listAgentRailItems(
  messages: ChatMessage[],
  tasks: BackgroundTaskSummary[] | undefined,
  isProcessing: boolean,
  fallbackModel?: string,
): AgentRailItem[] {
  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].type === 'user') {
      lastUserIndex = index;
      break;
    }
  }

  // A background agent's report, live: the notification row names the call it answers.
  const notified = new Map<string, string>();
  for (const message of messages) {
    if (message.isTaskNotification && message.taskNotificationToolUseId && message.taskNotificationResult) {
      notified.set(message.taskNotificationToolUseId, message.taskNotificationResult);
    }
  }

  const items: AgentRailItem[] = [];
  const listedToolIds = new Set<string>();
  messages.forEach((message, index) => {
    if (!isLaunchRow(message)) {
      return;
    }
    const item = message.toolName === 'Workflow'
      ? describeWorkflow(message, notified.get(message.toolId))
      : describeAgent(message, isProcessing, notified.get(message.toolId), fallbackModel);
    // A launch row with any word on its task is the word; the map is not.
    if (readBackgroundTaskStatus(message) !== undefined || message.isSubagentContainer) {
      listedToolIds.add(message.toolId);
    }
    if (index > lastUserIndex || item.status === 'running') {
      items.push(item);
    }
  });

  for (const task of ownBackgroundTasks(tasks ?? [])) {
    if (isDelegatedTask(task) && !listedToolIds.has(task.toolUseId)) {
      items.push(describeUnloadedTask(task));
    }
  }
  // What is still working comes first; each group keeps launch order.
  return [
    ...items.filter((item) => item.status === 'running'),
    ...items.filter((item) => item.status !== 'running'),
  ];
}

/** `42초`-style elapsed time is the caller's; this is `1:05` for the card. */
export function formatRailElapsed(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** `12.3k` tokens. */
export function formatTokens(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(tokens >= 100_000 ? 0 : 1)}k` : String(tokens);
}
