// naru (M15, docs/specs/deck.md): the Mirabox deck's server side — rows and settings.
export { createDeckRouter } from './deck.routes.js';
export { startDeckPluginSync, syncDeckPlugin } from './deck-plugin-sync.js';
export { buildDeckSessions, deckPluginDir, deckStateOf, deckStatus, noteDeckSeen, DEFAULT_DECK_SETTINGS, DECK_WINDOW_MS, normalizeDeckSettings, readDeckSettings, writeDeckSettings } from './deck.service.js';
export type { DeckSession, DeckSettings, DeckState, DeckTurn } from './deck.service.js';
