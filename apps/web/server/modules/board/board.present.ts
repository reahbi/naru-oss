import path from 'node:path';

import { projectsDb, sessionsDb } from '@/modules/database/index.js';

import type { Card } from './board.service.js';

/** A card plus what the board shows next to it (session title, project). Used by REST and `card_updated`. */
export function presentCard(card: Card) {
  const session = sessionsDb.getSessionById(card.sessionId);
  const project = card.projectPath ? projectsDb.getProjectPath(card.projectPath) : null;
  return {
    ...card,
    sessionTitle: session?.custom_name || null,
    provider: session?.provider || 'claude',
    projectId: project?.project_id || null,
    projectName: project?.custom_project_name || (card.projectPath ? path.basename(card.projectPath) : null),
  };
}
