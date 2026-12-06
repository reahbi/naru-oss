import type { NormalizedMessage } from '@/shared/types.js';

/**
 * Collects one turn's assistant text from the live messages (docs/specs/naru-turn.md §4).
 *
 * Runtimes send it differently: Gemini only `stream_delta`, Codex only `text`,
 * Claude a run of `stream_delta` and then the same span again as `text`. So a
 * `text` replaces the deltas gathered since the last `text`, and deltas alone
 * are the text. User rows and subagent rows are left out.
 */
export function createTurnText() {
  const done: string[] = [];
  let pending = '';
  return {
    push(message: NormalizedMessage): void {
      if (message.role === 'user') return;
      if ((message as { parentToolUseId?: unknown }).parentToolUseId) return;
      if (message.kind === 'stream_delta') {
        pending += typeof message.content === 'string' ? message.content : '';
        return;
      }
      if (message.kind === 'text' && typeof message.content === 'string') {
        pending = '';
        if (message.content.trim()) done.push(message.content);
      }
    },
    text(): string {
      return [...done, pending].filter((part) => part.trim()).join('\n').trim();
    },
  };
}
