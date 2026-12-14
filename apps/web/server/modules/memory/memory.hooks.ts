// naru (docs/specs/memory.md §4.2): "[기억 바뀜]" in front of the next user message.
// Claude reads it from its UserPromptSubmit hook; Codex and Gemini from naru's turn preface.
// Never throws into a turn.
import { memoryConversations } from './memory.instance.js';

/** The pending change notice (and, with layers on, the memories matching the user's message) for a conversation, or null. `delivered()` marks it as seen. */
export function takeMemoryChanges(appSessionId: string | null, userText?: string | null): { text: string; delivered: () => void } | null {
  try {
    return memoryConversations.changesFor(appSessionId, userText);
  } catch (error) {
    console.warn('[memory] change notice failed:', error instanceof Error ? error.message : error);
    return null;
  }
}

/** Claude's UserPromptSubmit hook body: the notice as additional context, seen once handed over. */
export function memoryChangesHook(appSessionId: string | null, userText?: string | null) {
  const changes = takeMemoryChanges(appSessionId, userText);
  if (!changes) return {};
  try {
    changes.delivered();
  } catch { /* offered again next turn */ }
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit' as const, additionalContext: changes.text } };
}
