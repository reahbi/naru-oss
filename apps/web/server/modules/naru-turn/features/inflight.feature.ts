import crypto from 'node:crypto';

import { inflightTurnsDb } from '@/modules/database/index.js';
import type { LLMProvider } from '@/shared/types.js';

import type { TurnContext, TurnFeature } from '../naru-turn.types.js';

type InflightStore = Pick<typeof inflightTurnsDb, 'start' | 'finish'>;

/**
 * naru (M2 turn recovery, docs/specs/naru-turn.md §4): the run's first turn is
 * recorded while it runs; a row a server stop leaves behind is resumed with
 * "이어서" at the next startup (`recoverInterruptedTurns`, already
 * runtime-neutral). Cleared when the first turn ends — work it left running in
 * the background is not something a restart should resume — or when the run
 * ends without one.
 */
export function createInflightFeature(
  providers: Iterable<LLMProvider>,
  store: InflightStore = inflightTurnsDb,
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
