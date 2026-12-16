import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';

import { normalizeProjectPath } from '@/shared/utils.js';

import { board, isRegisteredProjectPath, notifyTurnSettled } from './board.instance.js';
import { checklistFromTodoWrite, createTaskChecklist } from './board.service.js';

/**
 * naru (M4, docs/specs/kanban.md §3): the session's events move its card.
 * Claude itself neither sees nor writes the card (2026-11-02: an update_card
 * call at the end of every turn sometimes replaced the reply, and the kanban
 * is being rebuilt) — the card follows the turn from the outside:
 *  - TodoWrite / TaskCreate calls become the card checklist;
 *  - approvals, questions, limits and the turn's end move the card.
 * Only sessions in registered projects get a card.
 */
type CardTurnInput = {
  sessionId: string | null | undefined;
  cwd: string | null | undefined;
  command: string;
  runOptions: Record<string, unknown>;
};

export type CardTurn = ReturnType<typeof startCardTurn>;

// TaskCreate/TaskUpdate lists per session, kept across turns while the server runs (bounded to prevent unbounded growth).
const MAX_TASK_CHECKLISTS = 500;
const taskChecklists = new Map<string, ReturnType<typeof createTaskChecklist>>();
const taskChecklistFor = (sessionId: string) => {
  let tracker = taskChecklists.get(sessionId);
  if (tracker) {
    // Refresh insertion order for LRU eviction.
    taskChecklists.delete(sessionId);
    taskChecklists.set(sessionId, tracker);
    return tracker;
  }
  if (taskChecklists.size >= MAX_TASK_CHECKLISTS) {
    const oldest = taskChecklists.keys().next().value;
    if (oldest !== undefined) taskChecklists.delete(oldest);
  }
  tracker = createTaskChecklist();
  taskChecklists.set(sessionId, tracker);
  return tracker;
};

export function startCardTurn({ sessionId, cwd, command, runOptions, reportTurns = true }: CardTurnInput & { reportTurns?: boolean }) {
  const projectPath = cwd ? normalizeProjectPath(cwd) : null;
  let registered = false;
  try {
    registered = Boolean(sessionId) && isRegisteredProjectPath(projectPath);
  } catch (error) {
    // A card lookup must never stop the turn.
    console.warn('[naru] card lookup failed:', (error as Error)?.message || error);
  }
  const cardSessionId = registered ? (sessionId as string) : null;
  let turnText = '';
  let turnStartedAt = Date.now();

  if (cardSessionId) {
    try {
      board.onTurnStarted(cardSessionId, { projectPath, firstLine: command, runOptions });
    } catch (error) {
      console.warn('[naru] card update failed (turn start):', (error as Error)?.message || error);
    }
  }

  const safely = (what: string, fn: () => unknown) => {
    if (!cardSessionId) return;
    try {
      fn();
    } catch (error) {
      console.warn(`[naru] card update failed (${what}):`, (error as Error)?.message || error);
    }
  };

  return {
    active: Boolean(cardSessionId),

    /**
     * Adds this turn's in-process `naru` MCP server with the `extra` tools every
     * naru turn gets (send_file) and their instructions. They run without approval.
     */
    applySdkOptions(sdkOptions: Record<string, any>, extra: { tools?: any[]; toolNames?: string[]; instructions?: string[] } = {}) {
      const tools = [...(extra.tools ?? [])];
      const toolNames = [...(extra.toolNames ?? [])];
      const instructions = [...(extra.instructions ?? [])];
      if (tools.length === 0) return;
      sdkOptions.mcpServers = {
        ...(sdkOptions.mcpServers || {}),
        naru: createSdkMcpServer({ name: 'naru', version: '1.0.0', tools }),
      };
      sdkOptions.allowedTools = [...(sdkOptions.allowedTools || []), ...toolNames];
      if (instructions.length) {
        const systemPrompt = sdkOptions.systemPrompt && typeof sdkOptions.systemPrompt === 'object' ? sdkOptions.systemPrompt : { type: 'preset', preset: 'claude_code' };
        sdkOptions.systemPrompt = { ...systemPrompt, append: [systemPrompt.append, ...instructions].filter(Boolean).join('\n\n') };
      }
    },

    /** The turn is waiting on the user: a question (any mode) or a tool approval. */
    onPermissionAsked(toolName: string, input: unknown, requiresInteraction: boolean) {
      safely('permission asked', () => {
        if (requiresInteraction) {
          const questions = (input as { questions?: Array<{ question?: string }> } | null)?.questions;
          board.onQuestionPending(cardSessionId as string, questions?.[0]?.question || (toolName === 'ExitPlanMode' ? 'Plan ready for review' : ''));
        } else {
          const command = (input as { command?: string; file_path?: string } | null)?.command || (input as { file_path?: string } | null)?.file_path || '';
          board.onApprovalPending(cardSessionId as string, `${toolName}${command ? `: ${String(command).slice(0, 100)}` : ''}`);
        }
      });
    },

    onPermissionResolved() {
      safely('permission resolved', () => board.onWaitResolved(cardSessionId as string));
    },

    /** Every SDK message: TodoWrite / TaskCreate / TaskUpdate become the checklist; assistant text is kept for PR detection. */
    onMessage(message: Record<string, any>) {
      if (!cardSessionId || message.parent_tool_use_id) return;
      const content = Array.isArray(message.message?.content) ? message.message.content : [];
      if (message?.type === 'user') {
        for (const block of content) {
          if (block?.type !== 'tool_result') continue;
          const checklist = taskChecklistFor(cardSessionId).onToolResult(block, message.tool_use_result);
          if (checklist) safely('checklist', () => board.onChecklist(cardSessionId, checklist));
        }
        return;
      }
      if (message?.type !== 'assistant') return;
      for (const block of content) {
        if (block?.type === 'text' && typeof block.text === 'string') {
          turnText += `${block.text}\n`;
        } else if (block?.type === 'tool_use') {
          const checklist = block.name === 'TodoWrite' ? checklistFromTodoWrite(block.input) : taskChecklistFor(cardSessionId).onToolUse(block);
          if (checklist) safely('checklist', () => board.onChecklist(cardSessionId, checklist));
        }
      }
    },

    onResult(isError: boolean, limit: { limitHit: boolean; resetsAtMs: number | null }, extra: { pending?: boolean } = {}) {
      const outcome = isError && !limit.limitHit ? 'failed' : 'done';
      safely('turn settled', () => board.onTurnSettled(cardSessionId as string, outcome, {
        fullText: turnText,
        limitHit: limit.limitHit,
        resetsAt: limit.resetsAtMs ? new Date(limit.resetsAtMs).toISOString() : null,
      }));
      // Voice secretary (sec-actions): report the finished turn (not a limit stop, which resumes on its own)
      // naru-turn T5: the turn skeleton reports Claude's turns too (reportTurns false).
      if (!limit.limitHit && reportTurns) safely('turn listeners', () => notifyTurnSettled({ sessionId: cardSessionId as string, outcome, fullText: turnText, startedAt: turnStartedAt, endedAt: Date.now(), ...(extra.pending ? { pending: true } : {}) }));
      turnText = '';
      // The next turn of the same process (a background-work notice) starts now
      turnStartedAt = Date.now();
    },

    onError(aborted: boolean) {
      safely('turn failed', () => board.onTurnSettled(cardSessionId as string, aborted ? 'aborted' : 'failed'));
      if (reportTurns) safely('turn listeners', () => notifyTurnSettled({ sessionId: cardSessionId as string, outcome: aborted ? 'aborted' : 'failed', fullText: turnText, startedAt: turnStartedAt, endedAt: Date.now() }));
    },

    /** naru (perf-lightweight stage 3): warm-reused turn on the same live Claude process. */
    onFollowUpTurn(nextCommand = '') {
      turnText = '';
      turnStartedAt = Date.now();
      safely('follow-up turn start', () => board.onTurnStarted(cardSessionId as string, { projectPath, firstLine: nextCommand, runOptions }));
    },
  };
}
