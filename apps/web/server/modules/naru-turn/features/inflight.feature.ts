import crypto from 'node:crypto';

import { inflightTurnsDb } from '@/modules/database/index.js';
import { RECOVERY_MARKER } from '@/modules/rate-limit-resume/index.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';
import type { LLMProvider } from '@/shared/types.js';

import type { TurnContext, TurnFeature } from '../naru-turn.types.js';

type InflightStore = Pick<typeof inflightTurnsDb, 'start' | 'finish'>;
/** Cancels the session's pending turn-recovery "이어서"; returns how many. */
type CancelRecovery = (sessionId: string) => number;

/**
 * naru (M2 turn recovery, docs/specs/naru-turn.md §4): the run's first turn is
 * recorded while it runs; a row a server stop leaves behind is resumed with
 * "이어서" at the next startup (`recoverInterruptedTurns`, already
 * runtime-neutral). Cleared when the first turn ends — work it left running in
 * the background is not something a restart should resume — or when the run
 * ends without one.
 *
 * naru (2026-12-16): a run that is not itself that recovery — a queued or
 * steered message that went first after the restart — has already continued
 * the session, so the waiting "이어서" is cancelled when it starts.
 */
export function createInflightFeature(
  providers: Iterable<LLMProvider>,
  store: InflightStore = inflightTurnsDb,
  cancelRecovery: CancelRecovery = (sessionId) => scheduledMessagesService.cancelRecoveryResumes(sessionId),
): TurnFeature {
  const runIds = new WeakMap<TurnContext, string>();
  const finish = (ctx: TurnContext) => {
    const runId = runIds.get(ctx);
    if (!runId) return;
    runIds.delete(ctx);
    try {
      store.finish(ctx.appSessionId, runId);
    } catch (error) {
      console.warn('[naru-turn] Could not clear the in-flight turn record:', (error as Error)?.message || error);
    }
  };
  return {
    id: 'inflight',
    providers: new Set(providers),
    onTurnStart(ctx, turn) {
      if (turn.index !== 0 || ctx.userId === null) return;
      if (ctx.runOptions.naruAuto !== RECOVERY_MARKER) {
        try {
          const cancelled = cancelRecovery(ctx.appSessionId);
          if (cancelled > 0) console.log('[naru-turn] A new turn continued the session; its turn-recovery resume is cancelled', { sessionId: ctx.appSessionId, cancelled });
        } catch (error) {
          console.warn('[naru-turn] Could not cancel the turn-recovery resume:', (error as Error)?.message || error);
        }
      }
      const runId = crypto.randomUUID();
      try {
        store.start({ sessionId: ctx.appSessionId, userId: ctx.userId, runId, options: ctx.runOptions });
        runIds.set(ctx, runId);
      } catch (error) {
        console.warn('[naru-turn] Could not record the in-flight turn:', (error as Error)?.message || error);
      }
    },
    onTurnSettled(ctx, turn) {
      if (turn.index === 0) finish(ctx);
    },
    onRunEnd(ctx) {
      finish(ctx);
    },
  };
}
