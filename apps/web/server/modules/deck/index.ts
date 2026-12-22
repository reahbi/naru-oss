// naru (M15, docs/specs/deck.md): the Mirabox deck's server side — rows and settings.
export { createDeckRouter } from './deck.routes.js';
export {
  createDeckTools,
  DECK_INSTRUCTIONS_CLAUDE,
  DECK_INSTRUCTIONS_OTHER,
  DECK_PLUGIN_DIR,
  DECK_READ_TOOL_NAMES,
  DECK_SKILL_FILE,
  DECK_TOOL_NAMES,
  DECK_WRITE_TOOL_NAMES,
  isDeckActiveOnHost,
  isExternalDeckConversation,
  resolveDeckTarget,
} from './deck.tool.js';
export type { DeckTargetResolution, DeckToolDeps } from './deck.tool.js';
export { startDeckPluginSync, syncDeckPlugin } from './deck-plugin-sync.js';
export {
  bundledDeckPluginSource,
  defaultLocalSettings,
  detectLocalDeck,
  installLocalDeckPlugin,
  isForbiddenExecutable,
  listInstalledApps,
  normalizeDeckLocalSettings,
  readDeckLocalSettings,
  removeDeckCustomKey,
  sanitizeDeviceId,
  upsertDeckCustomKey,
  validateCustomKey,
  writeDeckLocalSettings,
} from './deck.local.js';
export type { DeckCustomKey, DeckCustomKeyKind, DeckDetectResult, DeckKnobAction, DeckLocalSettings, InstalledApp, SummaryMode } from './deck.local.js';
export { buildDeckSessions, deckPluginDir, deckStateOf, deckStatus, getDeckThemeVersion, noteDeckSeen, noteDeckThemeChanged, DEFAULT_DECK_SETTINGS, DECK_WINDOW_MS, normalizeDeckSettings, readDeckSettings, writeDeckSettings } from './deck.service.js';
export type { DeckSession, DeckSettings, DeckState, DeckTurn } from './deck.service.js';
export { deckThemeOf, deckThemeOfPack, deriveDeckArt, normalizePreviewDevice, normalizePreviewState, renderDeckPreview, resolveDeckTheme, resolveDeckThemeOfPack, setDeckAppRoot } from './deck.theme.js';
export type { DeckLocaleWords, DeckPalette, DeckTheme, DeckThemeArt, PreviewDeviceId, PreviewState } from './deck.theme.js';
