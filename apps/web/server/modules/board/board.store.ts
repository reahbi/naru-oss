import { boardDb } from '@/modules/database/index.js';

import type { Card, CardStore } from './board.service.js';

/** naru (M4): cards in auth.db (board_cards / board_transitions). */
export function createDbCardStore(): CardStore {
  const read = (data: string): Card | null => {
    try {
      return JSON.parse(data) as Card;
    } catch {
      return null;
    }
  };
  return {
    getCard(sessionId) {
      const row = boardDb.getCard(sessionId);
      return row ? read(row.data) : null;
    },
    saveCard(card) {
      boardDb.saveCard({
        session_id: card.sessionId,
        project_path: card.projectPath,
        state: card.state,
        data: JSON.stringify(card),
        last_activity_at: card.lastActivityAt,
        created_at: card.createdAt,
      });
      return card;
    },
    listCards(projectPath, options) {
      return boardDb.listCards(projectPath ?? null, options).map((row) => read(row.data)).filter((card): card is Card => card !== null);
    },
    dropCard(sessionId) {
      boardDb.deleteCard(sessionId);
    },
    recordTransition(sessionId, from, to, cause, at) {
      boardDb.recordTransition(sessionId, from, to, cause, at);
    },
  };
}
