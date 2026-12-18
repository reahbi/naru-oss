import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { sessionHandoffsDb, sessionsDb, type SessionHandoffRow } from '@/modules/database/index.js';
import type { SessionHandoffSummaryStatus } from '@/modules/database/repositories/session-handoffs.db.js';
import { isProviderReady } from '@/modules/providers/services/new-chat-provider.service.js';
import { runOneShot, type OneShotRunner } from '@/modules/providers/services/one-shot.service.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import { broadcastSessionUpserted } from '@/modules/websocket/index.js';
import { stripNaruContext } from '@/shared/naru-context.js';
import type { LLMProvider, NormalizedMessage } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

const MAX_CONTEXT_CHARS = 28_000;
const MAX_PRIOR_CHAIN_CHARS = 6_000;
const MAX_INITIAL_GOAL_CHARS = 1_800;
const MAX_MIDDLE_SUMMARY_CHARS = 3_400;
const MAX_SINGLE_MESSAGE_CHARS = 4_200;
const MAX_PREVIEW_CHARS = 1_400;
/**
 * naru (docs/specs/handoff-summary.md): the whole conversation is read (it used to be the newest 250
 * messages, so a long tool-heavy conversation lost its real beginning).
 */
const HISTORY_FETCH_LIMIT: number | null = null;
/** AIs that can write the brief (one tool-free question each, one-shot.service). */
const SUMMARY_PROVIDERS = new Set<string>(['claude', 'gemini', 'codex']);
/** How long the brief may take before the mechanical one is used. */
const SUMMARY_TIMEOUT_MS = 180_000;
/** How long a first turn waits for a brief still being written. */
const FIRST_TURN_WAIT_MS = 60_000;
/** Most of the conversation the brief's writer reads. */
const MAX_SUMMARY_INPUT_CHARS = 150_000;
/** Most of the written brief that is carried. */
const MAX_SUMMARY_CHARS = 9_000;
/** The newest turns carried word for word beside the brief. */
const RECENT_TURNS_VERBATIM = 3;
const RECENT_TURN_CHARS = 4_000;
/** One tool result in the saved transcript (head and tail kept). */
const TRANSCRIPT_TOOL_RESULT_CHARS = 1_500;

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  claude: 'Claude',
  gemini: 'Gemini',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
};

const TAG_CLEANUP_RE = /<(files_input|images_input)>[\s\S]*?<\/\1>/g;

export type SessionHandoffInfo = {
  sessionId: string;
  sourceSessionId: string;
  sourceProvider: LLMProvider;
  sourceModel: string | null;
  sourceTitle: string | null;
  targetProvider: LLMProvider;
  targetModel: string | null;
  turnCount: number;
  previewText: string;
  deliveredAt: string | null;
  createdAt: string;
  /** 'pending' while the target AI writes the brief, 'ready' when it did, 'fallback' when the mechanical brief is used, 'none' for old handoffs. */
  summaryStatus: SessionHandoffSummaryStatus;
  /** The written brief, for the banner's [brief] view. */
  summaryText: string | null;
  summaryError: string | null;
  transcriptPath: string | null;
};

export type HandoffSessionInput = {
  targetProvider: LLMProvider;
  model?: string | null;
  effort?: string | null;
};

export type HandoffSessionResult = {
  sessionId: string;
  provider: LLMProvider;
  projectPath: string;
  sessionName: string;
  handoff: SessionHandoffInfo;
};

type ExtractedTurn = {
  index: number;
  user: string;
  assistant: string;
  actions: string[];
};

function providerLabel(provider: string): string {
  return PROVIDER_DISPLAY_NAMES[provider] ?? provider;
}

function cleanUserText(raw: string): string {
  return stripNaruContext(raw)
    .replace(TAG_CLEANUP_RE, ' ')
    .replace(/\r\n/g, '\n')
    .trim();
}

function cleanAssistantText(raw: string): string {
  return raw.replace(/\r\n/g, '\n').trim();
}

function clipText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars < 80) return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
  const head = Math.floor(maxChars * 0.65);
  const tail = Math.max(20, maxChars - head - 18);
  return `${text.slice(0, head).trimEnd()}\n…(omitted)…\n${text.slice(text.length - tail).trimStart()}`;
}

function singleLine(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function readMessageContent(message: NormalizedMessage): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function summarizeToolAction(message: NormalizedMessage): string | null {
  const name = typeof (message as { toolName?: unknown }).toolName === 'string'
    ? (message as { toolName: string }).toolName.trim()
    : '';
  if (!name) return null;

  const input = (message as { toolInput?: unknown }).toolInput;
  const obj = input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : null;

  const pick = (...keys: string[]): string | null => {
    if (!obj) return null;
    for (const key of keys) {
      const value = obj[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
  };

  const filePath = pick('file_path', 'path', 'Path', 'TargetFile', 'target_file', 'AbsolutePath', 'notebook_path');
  if (filePath) return `${name}(${singleLine(filePath, 90)})`;

  const command = pick('command', 'CommandLine', 'cmd');
  if (command) return `${name}(${singleLine(command, 80)})`;

  const query = pick('pattern', 'query', 'Query', 'url', 'Url');
  if (query) return `${name}(${singleLine(query, 70)})`;

  return name;
}

/** Groups normalized transcript messages from any provider into ordered user/assistant turns. */
export function extractConversationTurns(messages: NormalizedMessage[]): ExtractedTurn[] {
  type TurnBucket = {
    userParts: string[];
    assistantParts: string[];
    actions: string[];
    actionSet: Set<string>;
  };
  const turns: ExtractedTurn[] = [];
  let current: TurnBucket | null = null;

  const flush = () => {
    if (!current) return;
    const user = current.userParts.join('\n\n').trim();
    const assistant = current.assistantParts.join('\n\n').trim();
    if (user || assistant || current.actions.length > 0) {
      turns.push({
        index: turns.length + 1,
        user,
        assistant,
        actions: current.actions,
      });
    }
    current = null;
  };

  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    const kind = message.kind;
    const role = (message as { role?: unknown }).role;

    if (kind === 'text' && role === 'user') {
      const text = cleanUserText(readMessageContent(message));
      if (!text) continue;
      if (current && (current.assistantParts.length > 0 || current.actions.length > 0 || current.userParts.length > 0)) {
        flush();
      }
      if (!current) current = { userParts: [], assistantParts: [], actions: [], actionSet: new Set() };
      current.userParts.push(text);
      continue;
    }

    if (kind === 'text' && role === 'assistant') {
      const text = cleanAssistantText(readMessageContent(message));
      if (!text) continue;
      if (!current) current = { userParts: [], assistantParts: [], actions: [], actionSet: new Set() };
      current.assistantParts.push(text);
      continue;
    }

    if (kind === 'tool_use') {
      const action = summarizeToolAction(message);
      if (action) {
        if (!current) current = { userParts: [], assistantParts: [], actions: [], actionSet: new Set() };
        if (!current.actionSet.has(action) && current.actions.length < 12) {
          current.actionSet.add(action);
          current.actions.push(action);
        }
      }
    }
  }

  flush();
  return turns;
}

function formatDetailedTurn(turn: ExtractedTurn, maxPerSide: number): string {
  const parts: string[] = [`### Turn ${turn.index}`];
  if (turn.user) {
    parts.push(`User: ${clipText(turn.user, maxPerSide)}`);
  }
  if (turn.actions.length > 0) {
    parts.push(`Tools: ${turn.actions.join(', ')}`);
  }
  if (turn.assistant) {
    parts.push(`Assistant: ${clipText(turn.assistant, maxPerSide)}`);
  }
  return parts.join('\n');
}

function formatCompactTurn(turn: ExtractedTurn): string {
  const bits: string[] = [`- Turn ${turn.index}:`];
  if (turn.user) bits.push(`User: ${singleLine(turn.user, 160)}`);
  if (turn.actions.length > 0) bits.push(`Tools: ${turn.actions.slice(0, 4).join(', ')}`);
  if (turn.assistant) bits.push(`Assistant: ${singleLine(turn.assistant, 200)}`);
  return bits.join(' | ');
}

function stripOuterHandoffHeader(priorContext: string): string {
  const trimmed = priorContext.trim();
  const marker = '\n## ';
  const idx = trimmed.indexOf(marker);
  if (idx >= 0) {
    return trimmed.slice(idx + 1).trim();
  }
  return trimmed;
}

/**
 * Builds a structured, provider-agnostic handoff brief from a source session's
 * normalized transcript. Deterministic and fast (no extra LLM call), preserving
 * initial intent, middle milestones, tool actions, and full recent turns within
 * a bounded character budget.
 */
export function buildHandoffContext(input: {
  sourceProvider: string;
  sourceModel: string | null;
  sourceTitle: string | null;
  projectPath: string;
  messages: NormalizedMessage[];
  priorHandoffContext?: string | null;
}): { contextText: string; previewText: string; turnCount: number } {
  const turns = extractConversationTurns(input.messages);
  const sourceLabel = input.sourceModel
    ? `${providerLabel(input.sourceProvider)} (${input.sourceModel})`
    : providerLabel(input.sourceProvider);

  const headerLines = [
    '[Session Handoff from Another AI]',
    `Previous AI: ${sourceLabel}`,
    input.sourceTitle ? `Conversation title: ${input.sourceTitle}` : null,
    input.projectPath ? `Workspace: ${input.projectPath}` : null,
    `Transferred turns: ${turns.length}`,
    'Instructions: You are continuing this exact work seamlessly from the previous AI session. Use the context below as your established conversation history and respond directly to the user\'s next message without redundantly re-summarizing everything unless asked.',
  ].filter(Boolean);
  const header = headerLines.join('\n');

  const sections: string[] = [header];
  let budget = MAX_CONTEXT_CHARS - header.length - 64;

  // Preserve chained handoffs (e.g. Claude -> Gemini -> Codex -> Claude).
  if (input.priorHandoffContext?.trim() && budget > 1_000) {
    const priorBody = clipText(
      stripOuterHandoffHeader(input.priorHandoffContext),
      Math.min(MAX_PRIOR_CHAIN_CHARS, Math.floor(budget * 0.28)),
    );
    const block = `## Earlier Handoff Background\n${priorBody}`;
    sections.push(block);
    budget -= block.length + 2;
  }

  if (turns.length === 0) {
    sections.push('## Conversation History\n(No prior messages were recorded yet in the previous session.)');
    const contextText = sections.join('\n\n');
    return {
      contextText,
      previewText: `${sourceLabel} · No prior messages yet.`,
      turnCount: 0,
    };
  }

  // Reserve room for recent detailed turns first (newest turns matter most).
  const detailedBudget = Math.max(8_000, Math.floor(budget * 0.72));
  const recentFormatted: string[] = [];
  let recentChars = 0;
  let recentStartIdx = turns.length;

  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const formatted = formatDetailedTurn(turns[i], MAX_SINGLE_MESSAGE_CHARS);
    const nextSize = recentChars + formatted.length + 2;
    if (recentFormatted.length > 0 && nextSize > detailedBudget) {
      break;
    }
    recentFormatted.unshift(formatted);
    recentChars = nextSize;
    recentStartIdx = i;
  }

  const remainingForEarlier = Math.max(0, budget - recentChars - 200);

  if (recentStartIdx > 0 && remainingForEarlier > 300) {
    // Keep the opening 1-2 turns as the initial goal so original intent never drifts.
    const initialCount = Math.min(2, recentStartIdx);
    const initialCap = Math.min(MAX_INITIAL_GOAL_CHARS, Math.floor(remainingForEarlier * 0.45));
    const initialLines: string[] = [];
    let initialChars = 0;
    for (let i = 0; i < initialCount; i += 1) {
      const formatted = formatDetailedTurn(turns[i], 700);
      if (initialLines.length > 0 && initialChars + formatted.length > initialCap) break;
      initialLines.push(clipText(formatted, initialCap));
      initialChars += formatted.length + 2;
    }
    if (initialLines.length > 0) {
      sections.push(`## Initial Goal\n${initialLines.join('\n\n')}`);
    }

    // Compact summary of middle turns between initial goal and detailed recent turns.
    const middleStart = initialLines.length;
    const middleCap = Math.min(MAX_MIDDLE_SUMMARY_CHARS, Math.max(0, remainingForEarlier - initialChars - 80));
    if (middleStart < recentStartIdx && middleCap > 120) {
      const middleLines: string[] = [];
      let middleChars = 0;
      for (let i = middleStart; i < recentStartIdx; i += 1) {
        const line = formatCompactTurn(turns[i]);
        if (middleChars + line.length + 1 > middleCap) {
          middleLines.push(`- … (${recentStartIdx - i} more turns omitted)`);
          break;
        }
        middleLines.push(line);
        middleChars += line.length + 1;
      }
      if (middleLines.length > 0) {
        sections.push(`## Earlier Progress Summary\n${middleLines.join('\n')}`);
      }
    }
  }

  sections.push(`## Recent Conversation\n${recentFormatted.join('\n\n')}`);
  const contextText = sections.join('\n\n');

  // Build concise human-readable preview for the UI banner drawer.
  const previewLines: string[] = [];
  if (turns.length > 3) {
    previewLines.push(formatCompactTurn(turns[0]));
    previewLines.push(`… (${turns.length - 3} turns)`);
  }
  const tailPreviewTurns = turns.slice(-Math.min(3, turns.length));
  for (const turn of tailPreviewTurns) {
    previewLines.push(formatCompactTurn(turn));
  }
  const previewText = clipText(previewLines.join('\n'), MAX_PREVIEW_CHARS);

  return {
    contextText,
    previewText,
    turnCount: turns.length,
  };
}

// ── naru (docs/specs/handoff-summary.md): the brief the target AI writes ──

/** Where the whole source conversation is saved as text (`NARU_HANDOFFS_DIR` for test servers). */
export function handoffsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.NARU_HANDOFFS_DIR ? path.resolve(env.NARU_HANDOFFS_DIR) : path.join(os.homedir(), '.naru', 'handoffs');
}

function toolResultText(message: NormalizedMessage): string {
  const result = (message as { toolResult?: { content?: unknown; isError?: boolean } }).toolResult;
  const raw = result?.content ?? (message.kind === 'tool_result' ? (message as { content?: unknown }).content : null);
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw)) return readMessageContent({ ...message, content: raw } as unknown as NormalizedMessage).trim();
  return '';
}

/**
 * The whole conversation as plain text one AI can read and search: every user message, every answer,
 * every tool with its result (a long result keeps its head and tail). Compaction summaries the source
 * AI wrote are kept and marked.
 */
export function buildHandoffTranscript(messages: NormalizedMessage[], meta: { sourceLabel: string; title: string | null; projectPath: string }): string {
  const lines: string[] = [
    `# Conversation transcript — ${meta.title ?? 'untitled'}`,
    `AI: ${meta.sourceLabel} · Workspace: ${meta.projectPath}`,
    'Search this file for words (grep / Select-String) and read only the part you need.',
    '',
  ];
  let turn = 0;
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    const role = (message as { role?: unknown }).role;
    if (message.kind === 'text' && role === 'user') {
      const text = cleanUserText(readMessageContent(message));
      if (!text) continue;
      turn += 1;
      lines.push(`## Turn ${turn}`, `User: ${text}`, '');
    } else if (message.kind === 'text' && role === 'assistant') {
      const text = cleanAssistantText(readMessageContent(message));
      if (!text) continue;
      lines.push(message.isCompactSummary ? `[Earlier conversation compacted by the AI]\n${text}` : `Assistant: ${text}`, '');
    } else if (message.kind === 'tool_use') {
      const action = summarizeToolAction(message);
      if (!action) continue;
      const result = toolResultText(message);
      lines.push(`Tool: ${action}`);
      if (result) lines.push(`Result: ${clipText(result, TRANSCRIPT_TOOL_RESULT_CHARS)}`);
      lines.push('');
    } else if (message.kind === 'tool_result') {
      const result = toolResultText(message);
      if (result) lines.push(`Result: ${clipText(result, TRANSCRIPT_TOOL_RESULT_CHARS)}`, '');
    }
  }
  return lines.join('\n');
}

/**
 * What the brief's writer reads: the earlier handoff brief (a chain A→B→C), then the conversation
 * from its last compaction summary on (pi's way: what was compacted is already in that summary).
 * Still too long: the opening (the goal) and the newest part, the middle left to the transcript file.
 */
export function buildSummaryInput(input: {
  messages: NormalizedMessage[];
  priorBrief: string | null;
  sourceLabel: string;
  title: string | null;
  projectPath: string;
  maxChars?: number;
}): string {
  const maxChars = input.maxChars ?? MAX_SUMMARY_INPUT_CHARS;
  let from = 0;
  for (let index = input.messages.length - 1; index >= 0; index -= 1) {
    if (input.messages[index]?.isCompactSummary) {
      from = index;
      break;
    }
  }
  let body = buildHandoffTranscript(input.messages.slice(from), { sourceLabel: input.sourceLabel, title: input.title, projectPath: input.projectPath });
  if (body.length > maxChars) {
    const head = Math.floor(maxChars * 0.2);
    const tail = maxChars - head - 120;
    body = `${body.slice(0, head)}\n\n…(the middle of the conversation is omitted here; it is in the saved transcript)…\n\n${body.slice(body.length - tail)}`;
  }
  const prior = input.priorBrief?.trim()
    ? `# Brief this conversation itself started from (an earlier handoff)\n${clipText(stripOuterHandoffHeader(input.priorBrief), MAX_PRIOR_CHAIN_CHARS)}\n\n`
    : '';
  return `${prior}${body}`;
}

export const HANDOFF_SUMMARY_SYSTEM = [
  'You write a handoff brief. Another AI will continue this exact work from your brief alone, so it must not need to ask the user what was already settled.',
  'Read the conversation below and write the brief in the language the user writes in, with these sections (omit one only when it has nothing):',
  '## Goal — what the user ultimately wants, in their terms, including any change of direction.',
  '## Decisions — what was decided and why (the user\'s own choices and corrections first).',
  '## Current state — what is done and verified, what is in progress, where things stand right now.',
  '## Files and commands — files changed or important, commands, branches, paths, IDs, URLs needed to continue.',
  '## Open tasks — what remains, in order, and anything waiting for the user.',
  '## Tried and failed — approaches that did not work and why, so they are not retried.',
  'Be specific (names, numbers, paths). No preamble, no closing remarks, no advice to the user. Do not use tools. At most about 1,500 words.',
].join('\n');

/** The context the new AI's first turn receives: header, the written brief, the newest turns word for word, the transcript's place. */
export function composeBriefContext(input: {
  sourceLabel: string;
  title: string | null;
  projectPath: string;
  turnCount: number;
  brief: string;
  messages: NormalizedMessage[];
  transcriptPath: string | null;
}): string {
  const turns = extractConversationTurns(input.messages);
  const recent = turns.slice(-RECENT_TURNS_VERBATIM).map((turn) => formatDetailedTurn(turn, RECENT_TURN_CHARS));
  const header = [
    '[Session Handoff from Another AI]',
    `Previous AI: ${input.sourceLabel}`,
    input.title ? `Conversation title: ${input.title}` : null,
    input.projectPath ? `Workspace: ${input.projectPath}` : null,
    `Transferred turns: ${input.turnCount}`,
    'Instructions: You are continuing this exact work from the previous AI session. The brief below was written from the whole conversation; treat it and the recent turns as your own history and answer the user\'s next message directly, without re-summarizing unless asked.',
    input.transcriptPath
      ? `Full conversation: ${input.transcriptPath} — when the user refers to something earlier, or you need a detail the brief lacks (an exact error, a command, a number), search that file for words and read only the matching part. Do not read it whole.`
      : null,
  ].filter(Boolean).join('\n');
  return [
    header,
    `## Brief\n${clipText(input.brief.trim(), MAX_SUMMARY_CHARS)}`,
    recent.length ? `## Recent Conversation (word for word)\n${recent.join('\n\n')}` : null,
  ].filter(Boolean).join('\n\n');
}

/** The mechanical brief plus the transcript's place (what a failed or late brief falls back to). */
function withTranscriptPointer(contextText: string, transcriptPath: string | null): string {
  if (!transcriptPath) return contextText;
  return `${contextText}\n\n## Full Conversation\nThe whole conversation is saved at ${transcriptPath}. When you need a detail that is not above, search that file for words and read only the matching part.`;
}

function toHandoffInfo(row: SessionHandoffRow): SessionHandoffInfo {
  return {
    sessionId: row.session_id,
    sourceSessionId: row.source_session_id,
    sourceProvider: row.source_provider as LLMProvider,
    sourceModel: row.source_model,
    sourceTitle: row.source_title,
    targetProvider: row.target_provider as LLMProvider,
    targetModel: row.target_model,
    turnCount: row.turn_count,
    previewText: row.preview_text,
    deliveredAt: row.delivered_at,
    createdAt: row.created_at,
    summaryStatus: (row.summary_status ?? 'none') as SessionHandoffSummaryStatus,
    summaryText: row.summary_text ?? null,
    summaryError: row.summary_error ?? null,
    transcriptPath: row.transcript_path ?? null,
  };
}

export type SessionHandoffDependencies = {
  getSessionById: typeof sessionsDb.getSessionById;
  createHandoffSession: typeof sessionsDb.createHandoffSession;
  fetchHistory: typeof sessionsService.fetchHistory;
  isProviderReady: typeof isProviderReady;
  handoffsDb: typeof sessionHandoffsDb;
  broadcastSessionUpserted: typeof broadcastSessionUpserted;
  generateId: () => string;
  /** Asks the target AI one question (writes the brief). */
  runOneShot: OneShotRunner;
  /** The model a provider's new sessions start on (when the handoff named none). */
  defaultModel: (provider: LLMProvider) => Promise<string | null>;
  /** Saves the transcript; returns its path or null when it could not be written. */
  saveTranscript: (sessionId: string, text: string) => string | null;
  /** Tests shorten these. */
  timing?: { summaryTimeoutMs?: number; firstTurnWaitMs?: number; pollMs?: number };
};

const defaultDependencies: SessionHandoffDependencies = {
  getSessionById: (id) => sessionsDb.getSessionById(id),
  createHandoffSession: (input) => sessionsDb.createHandoffSession(input),
  fetchHistory: (id, options) => sessionsService.fetchHistory(id, options),
  isProviderReady: (provider) => isProviderReady(provider),
  handoffsDb: sessionHandoffsDb,
  broadcastSessionUpserted: (id) => broadcastSessionUpserted(id),
  generateId: () => randomUUID(),
  runOneShot: (input) => runOneShot(input),
  defaultModel: async (provider) => {
    try {
      const { providerModelsService } = await import('@/modules/providers/services/provider-models.service.js');
      const catalog = await providerModelsService.getProviderModels(provider);
      return catalog.DEFAULT ?? null;
    } catch {
      return null;
    }
  },
  saveTranscript: (sessionId, text) => {
    try {
      const dir = handoffsDir();
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${sessionId}.md`);
      fs.writeFileSync(file, text, 'utf8');
      return file;
    } catch (error) {
      console.warn('[session-handoff] transcript not saved:', error instanceof Error ? error.message : error);
      return null;
    }
  },
};

export function createSessionHandoffService(overrides: Partial<SessionHandoffDependencies> = {}) {
  const deps = { ...defaultDependencies, ...overrides };
  const summaryTimeoutMs = deps.timing?.summaryTimeoutMs ?? SUMMARY_TIMEOUT_MS;
  const firstTurnWaitMs = deps.timing?.firstTurnWaitMs ?? FIRST_TURN_WAIT_MS;
  const pollMs = deps.timing?.pollMs ?? 500;
  /** Briefs being written, by the new session's id. */
  const summaryJobs = new Map<string, Promise<void>>();

  const writeBrief = async (job: {
    sessionId: string;
    provider: LLMProvider;
    model: string | null;
    effort: string | null;
    summaryInput: string;
    compose: (brief: string) => string;
    fallbackContext: string;
  }): Promise<void> => {
    try {
      const model = job.model ?? (await deps.defaultModel(job.provider));
      const answer = await deps.runOneShot({
        provider: job.provider,
        model,
        effort: job.effort,
        system: HANDOFF_SUMMARY_SYSTEM,
        prompt: job.summaryInput,
        timeoutMs: summaryTimeoutMs,
      });
      if (!deps.handoffsDb.markSummaryReady(job.sessionId, { contextText: job.compose(answer.text), summaryText: answer.text })) return;
      console.log(`[session-handoff] brief written by ${job.provider}${model ? ` (${model})` : ''} in ${answer.ms}ms, ${answer.text.length} chars`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[session-handoff] brief failed (${job.provider}), using the mechanical one:`, message);
      if (!deps.handoffsDb.markSummaryFallback(job.sessionId, { error: message, contextText: job.fallbackContext })) return;
    }
    await Promise.resolve(deps.broadcastSessionUpserted(job.sessionId)).catch(() => {});
  };

  return {
    async handoffSessionById(
      sourceSessionId: string,
      input: HandoffSessionInput,
    ): Promise<HandoffSessionResult> {
      const source = deps.getSessionById(sourceSessionId);
      if (!source) {
        throw new AppError(`Session "${sourceSessionId}" was not found.`, {
          code: 'SESSION_NOT_FOUND',
          statusCode: 404,
        });
      }

      const sourceProvider = source.provider as LLMProvider;
      const targetProvider = input.targetProvider;
      if (targetProvider === sourceProvider) {
        throw new AppError('Choose a different AI provider to hand off this conversation.', {
          code: 'SAME_PROVIDER_HANDOFF',
          statusCode: 400,
        });
      }

      const projectPath = (source.project_path ?? '').trim();
      if (!projectPath) {
        throw new AppError('This conversation has no project folder to continue in.', {
          code: 'PROJECT_PATH_REQUIRED',
          statusCode: 400,
        });
      }

      const ready = await deps.isProviderReady(targetProvider);
      if (!ready) {
        throw new AppError(`${providerLabel(targetProvider)} is not signed in or installed on this computer.`, {
          code: 'PROVIDER_NOT_READY',
          statusCode: 409,
        });
      }

      const history = await deps.fetchHistory(sourceSessionId, {
        limit: HISTORY_FETCH_LIMIT,
        offset: 0,
      }).catch(() => ({ messages: [] as NormalizedMessage[] }));

      const priorHandoff = deps.handoffsDb.getBySessionId(sourceSessionId);
      const sourceTitle = source.custom_name?.trim() || null;

      const built = buildHandoffContext({
        sourceProvider,
        sourceModel: source.model ?? null,
        sourceTitle,
        projectPath,
        messages: history.messages,
        priorHandoffContext: priorHandoff?.context_text ?? null,
      });
      const sourceLabel = source.model ? `${providerLabel(sourceProvider)} (${source.model})` : providerLabel(sourceProvider);

      const targetModel = typeof input.model === 'string' && input.model.trim() ? input.model.trim() : null;
      const targetEffort = typeof input.effort === 'string' && input.effort.trim() && input.effort !== 'default'
        ? input.effort.trim()
        : null;

      const newSessionId = deps.generateId();
      const sessionName = sourceTitle || 'Untitled Session';

      deps.createHandoffSession({
        sessionId: newSessionId,
        provider: targetProvider,
        projectPath,
        customName: sourceTitle,
        forkedFromSessionId: sourceSessionId,
        model: targetModel,
        effort: targetEffort,
      });

      // The whole conversation as text, for the new AI to search (handoff-summary.md §1.3).
      const transcriptPath = history.messages.length
        ? deps.saveTranscript(newSessionId, buildHandoffTranscript(history.messages, { sourceLabel, title: sourceTitle, projectPath }))
        : null;
      const fallbackContext = withTranscriptPointer(built.contextText, transcriptPath);
      const writesBrief = SUMMARY_PROVIDERS.has(targetProvider) && built.turnCount > 0;

      const row = deps.handoffsDb.create({
        session_id: newSessionId,
        source_session_id: sourceSessionId,
        source_provider: sourceProvider,
        source_model: source.model ?? null,
        source_title: sourceTitle,
        target_provider: targetProvider,
        target_model: targetModel,
        context_text: fallbackContext,
        preview_text: built.previewText,
        turn_count: built.turnCount,
        summary_status: writesBrief ? 'pending' : 'none',
        transcript_path: transcriptPath,
      });

      await deps.broadcastSessionUpserted(newSessionId);

      if (writesBrief) {
        const summaryInput = buildSummaryInput({
          messages: history.messages,
          priorBrief: priorHandoff ? (priorHandoff.summary_text ?? priorHandoff.context_text) : null,
          sourceLabel,
          title: sourceTitle,
          projectPath,
        });
        const job = writeBrief({
          sessionId: newSessionId,
          provider: targetProvider,
          model: targetModel,
          effort: targetEffort,
          summaryInput,
          fallbackContext,
          compose: (brief) => composeBriefContext({
            sourceLabel,
            title: sourceTitle,
            projectPath,
            turnCount: built.turnCount,
            brief,
            messages: history.messages,
            transcriptPath,
          }),
        }).finally(() => summaryJobs.delete(newSessionId));
        summaryJobs.set(newSessionId, job);
      }

      return {
        sessionId: newSessionId,
        provider: targetProvider,
        projectPath,
        sessionName,
        handoff: toHandoffInfo(row),
      };
    },

    getSessionHandoff(sessionId: string): SessionHandoffInfo | null {
      const row = deps.handoffsDb.getBySessionId(sessionId);
      return row ? toHandoffInfo(row) : null;
    },

    /**
     * Returns the pending handoff brief for a session's first turn, or null once
     * already delivered. `delivered()` marks it consumed. Never throws into a turn.
     */
    takePendingHandoff(appSessionId: string | null): { text: string; delivered: () => void } | null {
      if (!appSessionId) return null;
      try {
        const pending = deps.handoffsDb.getPendingBySessionId(appSessionId);
        if (!pending || !pending.context_text.trim()) return null;
        return {
          text: pending.context_text,
          delivered: () => {
            try {
              // A brief still being written arrives too late for this turn: say so, so the banner does not promise it.
              if (pending.summary_status === 'pending') {
                deps.handoffsDb.markSummaryFallback(appSessionId, { error: 'the first turn started before the brief was written' });
              }
              deps.handoffsDb.markDelivered(appSessionId);
            } catch (error) {
              console.warn('[session-handoff] markDelivered failed:', error instanceof Error ? error.message : error);
            }
          },
        };
      } catch (error) {
        console.warn('[session-handoff] takePendingHandoff failed:', error instanceof Error ? error.message : error);
        return null;
      }
    },

    /**
     * The first turn's handoff, after waiting (up to FIRST_TURN_WAIT_MS) for a brief still being
     * written. Claude's hook and the Codex/Gemini turn preface use this; Cursor/OpenCode take it at once.
     */
    async awaitPendingHandoff(appSessionId: string | null): Promise<{ text: string; delivered: () => void } | null> {
      if (!appSessionId) return null;
      const deadline = Date.now() + firstTurnWaitMs;
      try {
        while (deps.handoffsDb.getPendingBySessionId(appSessionId)?.summary_status === 'pending' && Date.now() < deadline) {
          const job = summaryJobs.get(appSessionId);
          const wait = new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(0, deadline - Date.now()))));
          await (job ? Promise.race([job, wait]) : wait);
        }
      } catch (error) {
        console.warn('[session-handoff] waiting for the brief failed:', error instanceof Error ? error.message : error);
      }
      return this.takePendingHandoff(appSessionId);
    },

    /** Tests: settles when the brief for this session is written or given up. */
    async waitForBrief(sessionId: string): Promise<void> {
      await summaryJobs.get(sessionId);
    },
  };
}

export const sessionHandoffService = createSessionHandoffService();

/** Claude's UserPromptSubmit hook body: injects the handoff brief once on the first turn. */
export async function sessionHandoffHook(appSessionId: string | null) {
  const handoff = await sessionHandoffService.awaitPendingHandoff(appSessionId);
  if (!handoff) return {};
  handoff.delivered();
  return {
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit' as const,
      additionalContext: handoff.text,
    },
  };
}
