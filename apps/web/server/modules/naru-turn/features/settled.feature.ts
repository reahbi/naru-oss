import { notifyTurnSettled } from '@/modules/board/board.instance.js';
import type { LLMProvider } from '@/shared/types.js';

import type { TurnFeature } from '../naru-turn.types.js';

/**
 * naru (sec-actions, docs/specs/naru-turn.md §4): the secretary hears that a
 * turn ended, with all of its text, and reports the work it sent or watches.
 * The same scope Claude's card turn has: registered projects only. A turn the
 * plan limit stopped resumes on its own, and a silent one (superseded) has
 * nothing to report, so neither is announced.
 */
export function createSettledFeature(
  providers: Iterable<LLMProvider>,
  notify: typeof notifyTurnSettled = notifyTurnSettled,
): TurnFeature {
  return {
    id: 'settled',
    providers: new Set(providers),
    onTurnSettled(ctx, turn, info) {
      if (!ctx.projectRegistered || info.limit?.stopped || info.outcome === 'silent') return;
      notify({
        sessionId: ctx.appSessionId,
        outcome: info.outcome,
        fullText: turn.text(),
        startedAt: turn.startedAt,
        endedAt: Date.now(),
        ...(info.pending ? { pending: true } : {}),
      });
    },
  };
}
