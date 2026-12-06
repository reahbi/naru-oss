import express from 'express';

import type { BoardSnapshot } from '@/modules/flow/index.js';

import { buildDeckSessions, deckStatus, noteDeckSeen, readDeckSettings, writeDeckSettings } from './deck.service.js';

/**
 * naru (M15, docs/specs/deck.md §4): mounted at /api/deck.
 * GET /sessions — this computer's deck rows (the hub merges every computer's, hub.aggregate.ts).
 * GET/PUT /settings — the deck's look and seating rules (§10).
 * GET /status — is the deck plugin installed here, and is a deck connected now (the settings screen shows only then).
 */
export function createDeckRouter(dependencies: {
  boardSnapshot: (sessionId: string) => BoardSnapshot;
  /** Sessions still working here, background agents included (the sidebar's running list). */
  busySessions?: () => Promise<Iterable<string>>;
  now?: () => number;
}): express.Router {
  const router = express.Router();
  const now = dependencies.now ?? Date.now;

  router.get('/sessions', async (_request, response) => {
    let busy: Set<string> | undefined;
    try {
      busy = dependencies.busySessions ? new Set(await dependencies.busySessions()) : undefined;
    } catch {
      busy = undefined; // the rows without it are still right for every session without background work
    }
    response.json({ generatedAt: new Date(now()).toISOString(), sessions: buildDeckSessions({ boardSnapshot: dependencies.boardSnapshot, now: now(), busy }) });
  });

  router.get('/settings', (request, response) => {
    if (request.get('x-naru-deck') === '1') noteDeckSeen(now());
    response.json(readDeckSettings());
  });

  router.put('/settings', express.json(), (request, response) => {
    response.json(writeDeckSettings(request.body && typeof request.body === 'object' ? request.body : {}));
  });

  router.get('/status', (_request, response) => {
    response.json(deckStatus(now()));
  });

  return router;
}
