import type { ChatMessage } from '@/shared/types';
import { getIntrinsicMessageKey } from '@/modules/chat/utils/messageKeys';
import { NARU_BROWSER_LOGIN_TOOL, NARU_RUN_AGENT_TOOL, NARU_SEND_FILE_TOOL, NARU_SPEAK_TOOL } from '@/modules/chat/utils/naruHiddenTools';
import { NARU_MEMORY_FORGET_TOOL, NARU_MEMORY_READ_TOOL, NARU_MEMORY_SAVE_TOOL } from '@/modules/memory/memoryTools';
import { isToolGroupItem, type MessageListItem } from '@/modules/chat/utils/toolGrouping';

/**
 * naru M11 §5.1 (everyday-flow.md): one turn = one line.
 *
 * Every tool call of a turn folds behind a single plain-language line —
 * `✓ 1분 31초 · 파일 2개 고침 · 명령 6번 · 커밋 1` — and the answer text stays
 * where it was. The numbers are counted here from the transcript the screen
 * already holds, so the server is not involved (§3.2: no new summary calls).
 */

/** The §4 verb a tool call is told by. */
export type ToolKind =
  | 'read'
  | 'edit'
  | 'write'
  | 'bash'
  | 'search'
  | 'web'
  | 'agent'
  | 'question'
  | 'todo'
  // naru (claude-tools.md §4): a message to another conversation, a page made.
  | 'message'
  | 'page'
  | 'other';

const TOOL_KINDS: Record<string, ToolKind> = {
  Read: 'read',
  NotebookRead: 'read',
  Edit: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  ApplyPatch: 'edit',
  Write: 'write',
  Bash: 'bash',
  PowerShell: 'bash',
  exec: 'bash',
  Grep: 'search',
  Glob: 'search',
  LS: 'search',
  WebSearch: 'web',
  WebFetch: 'web',
  Task: 'agent',
  Agent: 'agent',
  AskUserQuestion: 'question',
  TodoWrite: 'todo',
  TodoRead: 'todo',
  TaskCreate: 'todo',
  TaskUpdate: 'todo',
  TaskList: 'todo',
  TaskGet: 'todo',
  SendMessage: 'message',
};

export function toolKind(toolName: string | undefined, toolInput?: unknown): ToolKind {
  // Only publishing makes a page (the default action); Artifact's others look things up.
  if (toolName === 'Artifact') {
    const input = parseInput(toolInput);
    const action = str(input.action) || 'publish';
    return action === 'publish' && !input.asset ? 'page' : 'other';
  }
  return (toolName && TOOL_KINDS[toolName]) || 'other';
}

/**
 * Tool rows that never fold: a question or plan to approve is the user's turn
 * to act (§5.1: question and approval cards are never folded), and a file Claude sent is a
 * result, not a step.
 */
// naru (M13): a login handed to the user waits on them, like a question.
// naru (docs/specs/memory.md §4.6): memory chips do not fold into the turn's steps either.
const ALWAYS_VISIBLE_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode', 'exit_plan_mode', NARU_SEND_FILE_TOOL, NARU_SPEAK_TOOL, NARU_BROWSER_LOGIN_TOOL, NARU_RUN_AGENT_TOOL, NARU_MEMORY_SAVE_TOOL, NARU_MEMORY_FORGET_TOOL, NARU_MEMORY_READ_TOOL]);
export const isAlwaysVisibleTool = (toolName: string): boolean => ALWAYS_VISIBLE_TOOLS.has(toolName);

/** What one tool call contributes to its turn's line. */
export type ToolFacts = {
  kind: ToolKind;
  /** Files it read, edited or created (paths as given). */
  files: string[];
  /** Files an ApplyPatch added — the rest of its files were edited. */
  createdFiles: string[];
  /** A `git commit` that did not fail. */
  commit: boolean;
  /** A short "what" for the live line: the command, the file name, the pattern. */
  detail: string;
  /** Claude's own one-line "why" for a shell call, when it wrote one. */
  description: string;
  /** The user stopped the turn on this call (or refused it). */
  interrupted: boolean;
};

/**
 * How a stop shows in a tool's result. Claude Code writes the first two when
 * the user interrupts or refuses a call; naru's Stop kills the running process
 * instead (2026-11-04: `Exit code 137\n\n[killed]`), and the transcript then
 * carries no interrupt row at all — the server hides those anyway.
 */
const INTERRUPT_RESULT = /^\s*(The user doesn't want to proceed with this tool use|\[Request interrupted by user|Exit code 137\s+\[killed\]\s*$)/;
const GIT_COMMIT = /(^|[\s;&|(])git(\s+-[Cc]\s+\S+)*\s+commit\b/;
const LEADING_CD = /^\s*cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/;
const PATCH_FILE = /^\*\*\* (Add|Update|Delete) File: (.+)$/gm;
const DETAIL_MAX = 40;

function parseInput(toolInput: unknown): Record<string, unknown> {
  if (toolInput && typeof toolInput === 'object') {
    return toolInput as Record<string, unknown>;
  }
  if (typeof toolInput !== 'string') {
    return {};
  }
  try {
    const parsed = JSON.parse(toolInput);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  } catch {
    // Still streaming in, or a provider that sends plain text.
    return {};
  }
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function clip(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length > DETAIL_MAX ? `${single.slice(0, DETAIL_MAX - 1)}…` : single;
}

function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

function resultText(message: ChatMessage): string {
  const content = message.toolResult?.content;
  if (typeof content === 'string') return content;
  if (content === undefined || content === null) return '';
  try {
    return JSON.stringify(content);
  } catch {
    return '';
  }
}

/** The command a shell call ran, without the `cd <repo> &&` Claude puts in front of most. */
export function shellCommandDetail(command: string): string {
  let rest = command;
  while (LEADING_CD.test(rest)) {
    rest = rest.replace(LEADING_CD, '');
  }
  return clip(rest.split('\n')[0] ?? '');
}

export function computeToolFacts(message: ChatMessage): ToolFacts {
  const kind = toolKind(message.toolName, message.toolInput);
  const input = parseInput(message.toolInput);
  const failed = Boolean(message.toolResult?.isError);
  const facts: ToolFacts = {
    kind,
    files: [],
    createdFiles: [],
    commit: false,
    detail: '',
    description: '',
    interrupted: INTERRUPT_RESULT.test(resultText(message)),
  };

  switch (kind) {
    case 'read':
    case 'edit':
    case 'write': {
      const filePath = str(input.file_path) || str(input.notebook_path) || str(input.path);
      if (filePath) {
        facts.files.push(filePath);
        facts.detail = clip(baseName(filePath));
      }
      if (message.toolName === 'ApplyPatch') {
        const patch = str(input.patch) || str(input.input) || (typeof message.toolInput === 'string' ? message.toolInput : '');
        for (const match of patch.matchAll(PATCH_FILE)) {
          const target = match[2].trim().replace(/\\n.*$/, '');
          (match[1] === 'Add' ? facts.createdFiles : facts.files).push(target);
        }
        if (!facts.detail && (facts.files[0] || facts.createdFiles[0])) {
          facts.detail = clip(baseName(facts.files[0] || facts.createdFiles[0]));
        }
      }
      break;
    }
    case 'bash': {
      const command = str(input.command) || str(input.cmd) || (Array.isArray(input.command) ? (input.command as unknown[]).map(str).join(' ') : '');
      facts.detail = shellCommandDetail(command);
      facts.description = clip(str(input.description));
      facts.commit = !failed && GIT_COMMIT.test(command) && !/--dry-run\b/.test(command);
      break;
    }
    case 'search':
      facts.detail = clip(str(input.pattern) || str(input.path));
      break;
    case 'web':
      facts.detail = clip(str(input.query) || str(input.url));
      break;
    case 'agent':
      facts.detail = clip(str(input.description) || str(input.subagent_type));
      break;
    case 'message':
      facts.detail = clip(str(input.to).replace(/\s*\[[^\]]*\]\s*$/, ''));
      break;
    case 'page':
      facts.detail = clip(str(input.title) || baseName(str(input.file_path)));
      break;
    default:
      break;
  }
  return facts;
}

// Rows keep their identity across stream ticks, so the JSON parse behind a
// row's facts runs once per change of its input or result rather than ten
// times a second for every tool on screen.
const factsCache = new WeakMap<ChatMessage, { input: unknown; result: unknown; facts: ToolFacts }>();

export function getToolFacts(message: ChatMessage): ToolFacts {
  const cached = factsCache.get(message);
  if (cached && cached.input === message.toolInput && cached.result === message.toolResult) {
    return cached.facts;
  }
  const facts = computeToolFacts(message);
  factsCache.set(message, { input: message.toolInput, result: message.toolResult, facts });
  return facts;
}

/** The numbers a finished turn's line says. Zero means "leave it out". */
export type TurnCounts = {
  commits: number;
  /** Distinct files changed that the turn did not also create. */
  edited: number;
  created: number;
  commands: number;
  searches: number;
  /** Distinct files read. */
  reads: number;
  web: number;
  agents: number;
  /** naru (claude-tools.md §4): messages to other conversations that went (or were kept as notes). */
  messages: number;
  /** Pages published. */
  pages: number;
  /** Every folded tool call, for a turn whose tools say none of the above. */
  tools: number;
};

export function countTurnTools(tools: ChatMessage[]): TurnCounts {
  const edited = new Set<string>();
  const created = new Set<string>();
  const read = new Set<string>();
  const counts: TurnCounts = { commits: 0, edited: 0, created: 0, commands: 0, searches: 0, reads: 0, web: 0, agents: 0, messages: 0, pages: 0, tools: tools.length };

  for (const message of tools) {
    const facts = getToolFacts(message);
    switch (facts.kind) {
      case 'read':
        // A read that counted nothing (no path yet) still read something.
        if (facts.files.length === 0) read.add(`#${read.size}`);
        facts.files.forEach((file) => read.add(file));
        break;
      case 'edit':
        // A refused or failed edit changed nothing.
        if (!message.toolResult?.isError) {
          facts.files.forEach((file) => edited.add(file));
          facts.createdFiles.forEach((file) => created.add(file));
        }
        break;
      case 'write':
        if (!message.toolResult?.isError) facts.files.forEach((file) => created.add(file));
        break;
      case 'bash':
        counts.commands += 1;
        if (facts.commit) counts.commits += 1;
        break;
      case 'search':
        counts.searches += 1;
        break;
      case 'web':
        counts.web += 1;
        break;
      case 'agent':
        counts.agents += 1;
        break;
      case 'message':
        if (!message.toolResult?.isError) counts.messages += 1;
        break;
      case 'page':
        if (!message.toolResult?.isError) counts.pages += 1;
        break;
      default:
        break;
    }
  }

  counts.created = created.size;
  counts.edited = [...edited].filter((file) => !created.has(file)).length;
  counts.reads = read.size;
  return counts;
}

/** Keys of the count phrases, biggest result first (§4: 커밋 → 고침/만듦 → 명령 → 찾기·읽기; commits → edited/created → commands → searches and reads). */
export const COUNT_ORDER = ['commits', 'pages', 'edited', 'created', 'commands', 'searches', 'reads', 'web', 'agents', 'messages'] as const;
export type CountKey = (typeof COUNT_ORDER)[number] | 'tools';

/** The count phrases to print, zeros left out; `tools` only when nothing else says anything. */
export function countParts(counts: TurnCounts): Array<{ key: CountKey; count: number }> {
  const parts: Array<{ key: CountKey; count: number }> = COUNT_ORDER
    .filter((key) => counts[key] > 0)
    .map((key) => ({ key, count: counts[key] }));
  if (parts.length === 0 && counts.tools > 0) {
    parts.push({ key: 'tools', count: counts.tools });
  }
  return parts;
}

/** `0:42`, `12:05`, `1:02:09` — the running clock and the stopped line. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${ss}` : `${minutes}:${ss}`;
}

/** A finished turn's length in the parts the `turnLine.duration.*` strings take. */
export function durationParts(ms: number): { key: 'seconds' | 'minutes' | 'hours'; h: number; m: number; s: number } {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return { key: 'hours', h, m, s };
  if (m > 0) return { key: 'minutes', h, m, s };
  return { key: 'seconds', h, m, s };
}

export type TurnState = 'running' | 'done' | 'stopped';

export type TurnInfo = {
  /** Stable across renders and reloads: the first folded row's key. Expanded state is remembered under it. */
  key: string;
  state: TurnState;
  /** When the user's message went in (or the first row we have of the turn). */
  startedAt: number | null;
  /** The last row of the turn — answer text included. */
  endedAt: number | null;
  tools: ChatMessage[];
  counts: TurnCounts;
  /** The newest tool call, which the running line names. */
  lastTool: ChatMessage | null;
  /** Timestamp of the first folded row, for scroll-to-row lookups landing on the line. */
  timestamp: ChatMessage['timestamp'];
  /**
   * M11 §5.7: the transcript anchor of the user's message that opened the turn
   * — the key the work log's turn (title, stopped, links) is found by.
   */
  anchorId: string | null;
};

export type TurnLayout = {
  /** Item index → the turn whose line is drawn just before that item. */
  lineBefore: Map<number, TurnInfo>;
  /** Item index → the turn that item folds into. */
  foldedInto: Map<number, TurnInfo>;
  /** Every row folded away, including those inside tool groups → its turn's key. */
  turnKeyOf: Map<ChatMessage, string>;
};

function toTime(timestamp: unknown): number | null {
  if (timestamp === undefined || timestamp === null || timestamp === '') return null;
  const time = new Date(timestamp as string | number | Date).getTime();
  return Number.isFinite(time) ? time : null;
}

function isTurnStart(item: MessageListItem): boolean {
  if (isToolGroupItem(item)) return false;
  // naru (M14): a turn the CLI started itself after background work reported.
  return (item.type === 'user' && !item.isToolUse) || item.type === TURN_BOUNDARY_TYPE;
}

/** The row `turn_resumed` becomes: starts a turn, draws nothing. */
export const TURN_BOUNDARY_TYPE = 'turn_boundary';

/** Whether a row is a step of the turn (folds) rather than something the user reads. */
export function isFoldableItem(item: MessageListItem): boolean {
  if (isToolGroupItem(item)) return true;
  if (item.isToolUse) return !ALWAYS_VISIBLE_TOOLS.has(String(item.toolName ?? ''));
  return Boolean(item.isThinking);
}

const STOPPED_ERROR = /^\s*(Turn interrupted|Turn aborted)/;

/**
 * Claude's own words between tool calls ("이어서 … 찾겠습니다"): a plain
 * assistant reply row, not a tool, a thought, a compaction or a task report.
 */
export function isNarrationItem(item: MessageListItem): boolean {
  if (isToolGroupItem(item)) return false;
  return item.type === 'assistant'
    && !item.isToolUse
    && !item.isThinking
    && !item.compact
    && !item.isTaskNotification
    && !item.isSubagentReport
    // An assistant row carrying generated/read images (e.g. Gemini media) is
    // user-facing output, not disposable between-tool narration, so never fold it.
    && !(Array.isArray(item.images) && item.images.length > 0);
}

const isToolItem = (item: MessageListItem): boolean => isToolGroupItem(item) || Boolean(item.isToolUse);

export type TurnLayoutOptions = {
  /**
   * Fold Claude's words before the turn's last tool call too, leaving only the
   * answer after it (the default, user decision 2026-11-04). Off: only tools
   * and thoughts fold ("다 보이기").
   */
  foldNarration?: boolean;
};

/**
 * Splits the transcript into turns (a user message and everything after it)
 * and decides, per turn, which rows fold behind its line.
 *
 * A turn gets a line only when it called at least one tool; a reply that is
 * just text stays as it is. The line sits right under the user's message, so
 * every turn reads "내 메시지 → 턴 줄 → 마지막 답". By default everything
 * Claude wrote before its last tool call folds with the tools, so a running
 * turn shows only its newest words, which fold in turn when the next tool
 * starts. Question and approval cards, sent files, errors and task reports
 * never fold.
 */
export function layoutTurns(items: MessageListItem[], isProcessing: boolean, options: TurnLayoutOptions = {}): TurnLayout {
  const foldNarration = options.foldNarration ?? true;
  const layout: TurnLayout = { lineBefore: new Map(), foldedInto: new Map(), turnKeyOf: new Map() };

  let start = 0;
  while (start < items.length) {
    let end = start + 1;
    while (end < items.length && !isTurnStart(items[end])) end += 1;

    const opener = isTurnStart(items[start]) ? items[start] as ChatMessage : null;
    const bodyFrom = opener ? start + 1 : start;
    const isLastTurn = end >= items.length;

    const foldedIndexes: number[] = [];
    const tools: ChatMessage[] = [];
    let interrupted = false;
    let endedAt: number | null = null;

    let lastToolIndex = -1;
    for (let index = bodyFrom; index < end; index += 1) {
      if (isToolItem(items[index]) && isFoldableItem(items[index])) lastToolIndex = index;
    }

    for (let index = bodyFrom; index < end; index += 1) {
      const item = items[index];
      const rows = isToolGroupItem(item) ? item.messages : [item];
      for (const row of rows) {
        const time = toTime(row.timestamp);
        if (time !== null && (endedAt === null || time > endedAt)) endedAt = time;
        if (!isToolGroupItem(item) && item.type === 'error' && STOPPED_ERROR.test(String(item.content ?? ''))) {
          interrupted = true;
        }
      }
      const folds = isFoldableItem(item) || (foldNarration && index < lastToolIndex && isNarrationItem(item));
      if (!folds) continue;
      foldedIndexes.push(index);
      for (const row of rows) {
        if (row.isToolUse) {
          tools.push(row);
          if (getToolFacts(row).interrupted) interrupted = true;
        }
      }
    }

    if (tools.length > 0) {
      const first = items[foldedIndexes[0]];
      const firstRow = isToolGroupItem(first) ? first.messages[0] : first;
      const key = `turn-${getIntrinsicMessageKey(firstRow) ?? foldedIndexes[0]}`;
      const running = isLastTurn && isProcessing;
      const turn: TurnInfo = {
        key,
        state: running ? 'running' : interrupted ? 'stopped' : 'done',
        startedAt: toTime(opener?.timestamp) ?? toTime(firstRow.timestamp),
        endedAt,
        tools,
        counts: countTurnTools(tools),
        lastTool: tools[tools.length - 1] ?? null,
        timestamp: firstRow.timestamp,
        anchorId: opener?.transcriptAnchorId ?? null,
      };
      layout.lineBefore.set(bodyFrom, turn);
      for (const index of foldedIndexes) {
        layout.foldedInto.set(index, turn);
        const item = items[index];
        for (const row of isToolGroupItem(item) ? item.messages : [item]) {
          layout.turnKeyOf.set(row, key);
        }
      }
    }

    start = end;
  }

  return layout;
}
