import { getConnection, projectsDb } from '@/modules/database/index.js';
import { connectedClients, WS_OPEN_STATE } from '@/modules/websocket/services/websocket-state.service.js';

import { notifyCardReview } from '@/modules/naru-notify/index.js';

import { presentCard } from './board.present.js';
import { createBoardService, type Card } from './board.service.js';
import { createDbCardStore } from './board.store.js';

/**
 * The process-wide board: changes are pushed to every open tab as
 * `card_updated` so the kanban and the chat badge update without a reload.
 */
/** naru (M10): other modules hear about card changes here (the flow summarizer reacts to approval waits). */
export const boardChangeListeners = new Set<(card: Card, change: { from: string; cause: string } | null) => void>();
/**
 * naru voice secretary (sec-actions): a turn ended, passed with the whole text of that turn. For work the secretary sent or watches it
 * reports in a sentence or two. Not called for a turn stopped by a limit (it resumes on its own).
 */
/** pending (voice-final): this turn ended but work is still running behind it, so the job is not finished (the secretary reports at the real end). */
export type TurnSettled = { sessionId: string; outcome: 'done' | 'failed' | 'aborted'; fullText: string; startedAt: number; endedAt: number; pending?: boolean };
export const turnSettledListeners = new Set<(turn: TurnSettled) => void>();
export function notifyTurnSettled(turn: TurnSettled): void {
  for (const fn of turnSettledListeners) {
    try {
      fn(turn);
    } catch (error) {
      console.warn('[naru] turn listener failed:', (error as Error)?.message || error);
    }
  }
}

export const board = createBoardService({
  store: createDbCardStore(),
  autoCompleteFor: (projectPath) => {
    if (!projectPath) return false;
    try {
      const row = getConnection().prepare('SELECT autoCompleteCards FROM projects WHERE project_path = ?').get(projectPath) as { autoCompleteCards?: number } | undefined;
      return Number(row?.autoCompleteCards ?? 0) === 1;
    } catch {
      return false;
    }
  },
  onChanged: (card, change) => {
    for (const listener of boardChangeListeners) {
      try {
        listener(card, change);
      } catch (error) {
        console.warn('[naru] board listener failed:', (error as Error)?.message || error);
      }
    }
    // naru (M6): "needs your review" when a card enters To review.
    if (card.state === 'review' && change && change.from !== 'review') {
      try {
        notifyCardReview({ sessionId: card.sessionId, title: card.purpose || card.sessionId, detail: card.waitingFor?.detail ?? null });
      } catch (error) {
        console.warn('[naru] review notification failed:', (error as Error)?.message || error);
      }
    }
    const payload = JSON.stringify({ kind: 'card_updated', sessionId: card.sessionId, card: presentCard(card), change, timestamp: new Date().toISOString() });
    connectedClients.forEach((client) => {
      if (client.readyState === WS_OPEN_STATE) {
        client.send(payload);
      }
    });
  },
});

/** Cards are made only for sessions in projects the user registered (kanban.md §4). */
export function isRegisteredProjectPath(projectPath: string | null | undefined): boolean {
  if (!projectPath) return false;
  const row = projectsDb.getProjectPath(projectPath);
  return Boolean(row && Number(row.isRegistered) === 1 && Number(row.isArchived) === 0);
}
