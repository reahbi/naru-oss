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
 * naru 음성 비서(sec-actions): 턴이 끝났다 — 그 턴의 글 전부와 함께. 비서가 보낸 · 지켜보는 작업이면 한두 문장으로 보고한다.
 * 한도로 멈춘 턴(혼자 이어진다)은 안 부른다.
 */
/** pending(voice-final): 이 턴은 끝났지만 뒤에서 도는 일이 남았다 — 작업은 아직 안 끝났다(비서는 진짜 끝에 보고한다). */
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
