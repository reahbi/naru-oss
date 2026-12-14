// naru (docs/specs/memory.md §4.3): what the memory tools must know about the conversation,
// seen from naru's turn skeleton (the same for Claude, Codex and Gemini):
//  - the user's own message this turn (did the user ask to remember / forget?)
//  - whether the conversation ever used a tool that returns outside text (then the AI may not
//    save on its own). Kept in the database: it outlives a restart.
import { EventEmitter } from 'node:events';

import { isOutsideTool } from './memory.policy.js';

type OutsideStore = { markOutside(sessionId: string, tool: string): void; outside(sessionId: string): string | null };

const prompts = new Map<string, { prompt: string | null; at: number }>();
const PROMPT_KEEP_MS = 6 * 60 * 60e3;

/** A user turn began: remember its text (null for a turn the user did not write, e.g. a background report). */
export function noteTurnPrompt(appSessionId: string, prompt: string | null): void {
  prompts.set(appSessionId, { prompt, at: Date.now() });
  if (prompts.size > 500) {
    const cutoff = Date.now() - PROMPT_KEEP_MS;
    for (const [id, entry] of prompts) if (entry.at < cutoff) prompts.delete(id);
  }
}

/** The user's message of this conversation's current turn, or null. */
export function currentTurnPrompt(appSessionId: string | null): string | null {
  if (!appSessionId) return null;
  return prompts.get(appSessionId)?.prompt ?? null;
}

/** A tool ran: an outside one marks the conversation for good. Returns true when it marked. */
export function noteToolUse(outside: OutsideStore, appSessionId: string, canonicalToolName: string): boolean {
  if (!isOutsideTool(canonicalToolName)) return false;
  try {
    outside.markOutside(appSessionId, canonicalToolName);
    return true;
  } catch (error) {
    console.warn('[memory] could not mark outside content:', error instanceof Error ? error.message : error);
    return false;
  }
}

/** What happened to memories in a conversation, for the chips (§4.6, stage 1e). */
export type MemoryEvent = {
  appSessionId: string;
  /** The naru project for project memories; null for global ones. */
  projectId: string | null;
  kind: 'saved' | 'forgotten' | 'read' | 'cited' | 'not_saved';
  scope: 'project' | 'global';
  name: string;
  description?: string;
};

export const memoryEvents = new EventEmitter();
memoryEvents.setMaxListeners(50);

export function emitMemoryEvent(event: MemoryEvent): void {
  try {
    memoryEvents.emit('event', event);
  } catch { /* a listener failing never fails a tool */ }
}
