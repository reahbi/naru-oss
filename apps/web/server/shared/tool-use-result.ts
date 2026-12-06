/**
 * naru (history-loading P2): what of a tool's structured result
 * (`toolUseResult`) history carries.
 *
 * Claude Code stores a structured copy of every tool result beside its text:
 * a command's whole stdout (the same text as the result), the full file before
 * an edit, a written file's whole body (the same as its input). History used
 * to ship all of it — about a fifth of a long session's payload — while the
 * screen reads a handful of small keys and the phone app none. Only those keys
 * are kept; everything else is the duplicate the result text already holds.
 *
 * Applied after the transcript pass (`prepareTranscriptMessages`), which reads
 * more of the structure (question answers, task lists) on the server.
 *
 * When a screen starts reading another key, add it here.
 */
import type { NormalizedMessage } from '@/shared/types.js';

/** Keys the web screen reads, with where. */
const KEPT_KEYS = new Set([
  'filenames', // Grep/Glob result title and file list (toolConfigs.ts)
  'numFiles', // same
  'bashEditDiff', // Bash edit diff (BashEditDiff.tsx)
  'isAsync', // agent card / agent rail: a background launch (SubagentPanel.tsx, agentRail.ts)
  'runId', // workflow card (WorkflowPanel.tsx)
  'backgroundTaskId', // background command strip (BackgroundTasksStrip.tsx, backgroundTasks.ts)
  'taskId', // background task links (backgroundTasks.ts, useChatMessages.ts)
  'agentId', // same
]);

/** Tools whose `content` key is the agent's own clean answer (agentRail.ts), not a file body. */
const CONTENT_KEPT_FOR = new Set(['Agent', 'Task']);

export function slimToolUseResult(toolName: string | undefined, value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const kept: Record<string, unknown> = {};
  let any = false;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (KEPT_KEYS.has(key) || (key === 'content' && CONTENT_KEPT_FOR.has(toolName ?? ''))) {
      kept[key] = entry;
      any = true;
    }
  }
  return any ? kept : undefined;
}

/** Slims every tool result of a transcript in place and returns it. */
export function slimTranscriptToolUseResults(messages: NormalizedMessage[]): NormalizedMessage[] {
  for (const message of messages) {
    const result = message.toolResult;
    if (result && result.toolUseResult !== undefined) {
      const slim = slimToolUseResult(message.toolName, result.toolUseResult);
      if (slim === undefined) {
        delete result.toolUseResult;
      } else {
        result.toolUseResult = slim;
      }
    }
    if (message.toolUseResult !== undefined) {
      const slim = slimToolUseResult(message.toolName, message.toolUseResult);
      if (slim === undefined) {
        delete message.toolUseResult;
      } else {
        message.toolUseResult = slim;
      }
    }
  }
  return messages;
}
