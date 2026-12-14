import path from 'node:path';

import { getConnection, projectsDb, sessionsDb } from '@/modules/database/index.js';

import type { Card } from './board.service.js';

type ProjectRow = { project_id: string; project_path: string; custom_project_name: string | null; isRegistered: number; isArchived: number };
type SessionRow = { session_id: string; custom_name: string | null; provider: string | null };

function formatPresentedCard(
  card: Card,
  session: { custom_name?: string | null; provider?: string | null } | null | undefined,
  project: { project_id?: string | null; custom_project_name?: string | null } | null | undefined,
) {
  // naru (perf-lightweight): `lastRunOptions` is only used server-side when replying from
  // a card; omitting it from REST/WS keeps payloads small without losing any UI field.
  const { lastRunOptions: _omit, ...publicCard } = card;
  return {
    ...publicCard,
    sessionTitle: session?.custom_name || null,
    provider: session?.provider || 'claude',
    projectId: project?.project_id || null,
    projectName: project?.custom_project_name || (card.projectPath ? path.basename(card.projectPath) : null),
  };
}

/** A card plus what the board shows next to it (session title, project). Used by REST and `card_updated`. */
export function presentCard(card: Card) {
  const session = sessionsDb.getSessionById(card.sessionId);
  const project = card.projectPath ? projectsDb.getProjectPath(card.projectPath) : null;
  return formatPresentedCard(card, session, project);
}

/**
 * Batch-presents a list of cards in O(1) DB roundtrips instead of 2-3 queries per card.
 * When `filterRegistered` is true (default for GET /cards), filters by registered & non-archived
 * projects using the same preloaded project map.
 */
export function presentCards(
  cards: Card[],
  options: { isRegisteredProjectPath?: (projectPath: string | null | undefined) => boolean } = {},
) {
  if (cards.length === 0) return [];
  const db = getConnection();
  let projectRows: ProjectRow[] = [];
  try {
    projectRows = db.prepare(
      'SELECT project_id, project_path, custom_project_name, isRegistered, isArchived FROM projects',
    ).all() as ProjectRow[];
  } catch {
    projectRows = [];
  }
  const projectsByPath = new Map<string, ProjectRow>(projectRows.map((row) => [row.project_path, row]));

  const filtered = options.isRegisteredProjectPath
    ? cards.filter((card) => {
        if (!card.projectPath) return false;
        const known = projectsByPath.get(card.projectPath);
        if (known !== undefined) return Number(known.isRegistered) === 1 && Number(known.isArchived) === 0;
        return options.isRegisteredProjectPath!(card.projectPath);
      })
    : cards;

  if (filtered.length === 0) return [];

  const sessionsById = new Map<string, SessionRow>();
  const chunkSize = 500;
  try {
    for (let i = 0; i < filtered.length; i += chunkSize) {
      const ids = filtered.slice(i, i + chunkSize).map((card) => card.sessionId);
      const placeholders = ids.map(() => '?').join(',');
      const rows = db.prepare(
        `SELECT session_id, custom_name, provider FROM sessions WHERE session_id IN (${placeholders})`,
      ).all(...ids) as SessionRow[];
      for (const row of rows) sessionsById.set(row.session_id, row);
    }
  } catch {
    // Minimal unit tests without a sessions table fall back to default provider/title.
  }

  return filtered.map((card) =>
    formatPresentedCard(
      card,
      sessionsById.get(card.sessionId),
      card.projectPath ? projectsByPath.get(card.projectPath) : null,
    ),
  );
}
