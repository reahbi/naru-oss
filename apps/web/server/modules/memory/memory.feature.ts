// naru (docs/specs/memory.md §4.3): the turn piece that tells the memory tools what they must
// know — the user's message this turn and whether the conversation read outside text.
import { memorySnapshotsDb } from '@/modules/database/index.js';
import type { LLMProvider, NormalizedMessage } from '@/shared/types.js';
import type { TurnContext, TurnFeature, TurnState } from '@/modules/naru-turn/naru-turn.types.js';
import { canonicalToolName } from '@/modules/naru-turn/features/tool-names.js';

import { noteToolUse, noteTurnPrompt } from './memory.turns.js';

export function createMemoryFeature(providers: Iterable<LLMProvider>): TurnFeature {
  return {
    id: 'memory',
    providers: new Set(providers),
    onTurnStart(ctx: TurnContext, turn: TurnState) {
      // A held turn (a background task reporting back) has no user message.
      noteTurnPrompt(ctx.appSessionId, turn.kind === 'held' ? null : turn.prompt);
    },
    onMessage(ctx: TurnContext, _turn: TurnState, message: NormalizedMessage) {
      // A message the user typed into a running turn (a steer, or a held process taking a new
      // message) is echoed on the run stream: it is now the user's latest word.
      if (message.kind === 'text' && message.role === 'user' && typeof message.content === 'string' && message.content.trim()) {
        noteTurnPrompt(ctx.appSessionId, message.content);
        return;
      }
      if (message.kind !== 'tool_use') return;
      noteToolUse(memorySnapshotsDb, ctx.appSessionId, canonicalToolName(message.toolName));
    },
  };
}
