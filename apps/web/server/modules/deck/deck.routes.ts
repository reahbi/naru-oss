import express from 'express';

import type { BoardSnapshot } from '@/modules/flow/index.js';

import {
  detectLocalDeck,
  installLocalDeckPlugin,
  listInstalledApps,
  readDeckLocalSettings,
  removeDeckCustomKey,
  upsertDeckCustomKey,
  writeDeckLocalSettings,
} from './deck.local.js';
import { buildDeckSessions, deckStatus, getDeckThemeVersion, noteDeckSeen, readDeckSettings, writeDeckSettings } from './deck.service.js';
import { normalizePreviewDevice, normalizePreviewState, renderDeckPreview, resolveDeckTheme } from './deck.theme.js';

/**
 * naru (M15, docs/specs/deck.md §4): mounted at /api/deck.
 * GET /sessions — this computer's deck rows (the hub merges every computer's, hub.aggregate.ts).
 * GET/PUT /settings — the deck's look and seating rules (§10).
 * GET /status — is the deck plugin installed here, and is a deck connected now (the settings screen shows only then).
 * GET /theme — the deck's colours for the theme this user wears (§21); the desktop app asks the hub.
 */
export function createDeckRouter(dependencies: {
  boardSnapshot: (sessionId: string) => BoardSnapshot;
  /** Sessions still working here, background agents included (the sidebar's running list). */
  busySessions?: () => Promise<Iterable<string>>;
  /** The look this request's user wears (the `uiStyle` preference), for GET /theme. */
  currentLook?: (request: express.Request) => Promise<string | null>;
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
    response.json({ generatedAt: new Date(now()).toISOString(), themeVersion: getDeckThemeVersion(), sessions: buildDeckSessions({ boardSnapshot: dependencies.boardSnapshot, now: now(), busy }) });
  });

  router.get('/settings', (request, response) => {
    if (request.get('x-naru-deck') === '1') noteDeckSeen(now());
    response.setHeader('x-naru-theme-version', getDeckThemeVersion());
    response.json(readDeckSettings());
  });

  router.put('/settings', express.json(), (request, response) => {
    response.json(writeDeckSettings(request.body && typeof request.body === 'object' ? request.body : {}));
  });

  router.get('/status', (_request, response) => {
    response.json(deckStatus(now()));
  });

  router.get('/theme', async (request, response) => {
    const look = dependencies.currentLook ? await dependencies.currentLook(request).catch(() => null) : null;
    response.json(await resolveDeckTheme(look));
  });

  // D4: Hardware/host diagnostics, installed-app whitelist, per-device local settings, preview, and setup.
  router.get('/detect', (_request, response) => {
    response.json(detectLocalDeck(now()));
  });

  router.get('/apps', (_request, response) => {
    response.json({ apps: listInstalledApps() });
  });

  router.get('/local/:deviceId', (request, response) => {
    response.json(readDeckLocalSettings(String(request.params.deviceId || 'default')));
  });

  router.put('/local/:deviceId', express.json(), (request, response) => {
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    response.json(writeDeckLocalSettings(String(request.params.deviceId || 'default'), body));
  });

  router.post('/local/:deviceId/keys', express.json(), (request, response) => {
    try {
      const result = upsertDeckCustomKey(String(request.params.deviceId || 'default'), request.body);
      response.status(201).json(result);
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.delete('/local/:deviceId/keys/:keyId', (request, response) => {
    response.json(removeDeckCustomKey(String(request.params.deviceId || 'default'), String(request.params.keyId || '')));
  });

  router.post('/setup', async (_request, response) => {
    try {
      response.json(await installLocalDeckPlugin());
    } catch (error) {
      response.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/preview', async (request, response) => {
    try {
      const look = dependencies.currentLook ? await dependencies.currentLook(request).catch(() => null) : null;
      const theme = await resolveDeckTheme(look);
      const device = normalizePreviewDevice(request.query.device);
      const state = normalizePreviewState(request.query.state);
      const page = Number.parseInt(String(request.query.page ?? '-1'), 10);
      const lang = request.query.lang === 'en' ? 'en' : 'ko';
      response.json({
        theme,
        ...renderDeckPreview(theme, {
          night: request.query.night === '1',
          usagePage: Number.isInteger(page) ? page : -1,
          lang,
          device,
          state,
        }),
      });
    } catch (error) {
      response.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  return router;
}
