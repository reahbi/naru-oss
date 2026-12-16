import { api } from '@/shared/api';
import { CODE_EDITOR_STORAGE_KEYS } from '@/shared/constants';

/**
 * The one reader and writer for the settings that used to live in browser
 * localStorage and now live in `auth.db`.
 *
 * The server is the source of truth — that is what makes a setting follow the
 * user from a laptop to a phone. localStorage keeps a mirror of the last known
 * server state purely so the very first paint is synchronous: without it the
 * app would flash the default light theme, the default language and a
 * collapsed sidebar on every load while the fetch was in flight.
 *
 * Reads are therefore synchronous against the mirror, and writes go to the
 * mirror immediately and to the server on a short debounce.
 */

/** Every setting the server stores for a user. */
export type UserPreferences = {
  theme: 'light' | 'dark';
  userLanguage: string;
  tasksEnabled: boolean;
  projectSortOrder: 'name' | 'date';
  claudePermissions: unknown;
  cursorPermissions: unknown;
  codexPermissions: unknown;
  opencodePermissions: unknown;
  geminiPermissions: unknown;
  codeEditorSettings: unknown;
  uiPreferences: unknown;
  chatAppearance: unknown;
  uiStyle: unknown;
  /** naru (theming P1): the looks worn before, newest first (Settings › 테마 › 바꾼 기록, undo). */
  themeHistory: unknown;
  /** naru (2026-12-01): the theme's picture behind the chat — 'off' (default), 'faint', 'soft'. */
  chatBackdrop: unknown;
  /** naru (2026-12-16): animated token-velocity runner above the composer (boolean, default true). */
  tokenRunnerEnabled: boolean;
  /** naru (2026-12-16): per-session/new-session override map for the token runner (`Record<scopeKey, boolean>`). */
  tokenRunnerByScope: unknown;
  /** naru (2026-12-16): chosen runner variant id per theme pack (`Record<packId, variantId>`). */
  tokenRunnerVariants: unknown;
  /** naru (2026-12-01): fonts picked for body / heading / brush (Settings › 테마 › 글씨체). */
  fontChoice: unknown;
  selectedProvider: string;
  /** naru (2026-11-29): the AI a new chat starts on (Settings > Models & agents). Opening a chat never changes it. */
  newChatProvider: string;
  quickAsk: unknown;
  shortcuts: unknown;
  shellTerminalLook: unknown;
  /** naru (one-settings): how a message sent during a running turn goes in (queue / steer / interrupt). */
  composerSendMode: 'queue' | 'steer' | 'interrupt';
  /** naru (one-settings): reasoning effort last picked per provider (src/shared/composerDefaults.ts). */
  effortDefaults: unknown;
  /** naru (one-settings): permission mode last picked per provider (src/shared/composerDefaults.ts). */
  permissionModeDefaults: unknown;
  /** naru (2026-12-03): models starred as "자주 찾는 모델", per provider (src/shared/favoriteModels.ts). */
  favoriteModels: unknown;
  /** naru (2026-12-07): where each AI model compacts a conversation, picked in the context meter (src/shared/autoCompactOverrides.ts). */
  autoCompactOverrides: unknown;
  /** naru (one-settings): shrink photos before uploading (chat/utils/attachmentUpload.ts). */
  shrinkImageUploads: boolean;
  /** naru (2026-11-28): the first-run tour — 'pending' after the first setup, 'seen' once closed (modules/welcome-tour). */
  welcomeTour: string;
};

/**
 * naru (one-settings): where these settings live. Every computer's screen uses
 * the hub's one copy; a desktop app that chose "이 앱만 따로" has its own copy.
 * Mirrors server/modules/user/preferences.sync.ts `PreferenceSync`.
 */
export type PreferenceSync = {
  mode: 'shared' | 'app';
  app: { id: string; name: string; separate: boolean } | null;
  where: 'this' | 'hub';
  offline?: boolean;
};

export type UserPreferenceKey = keyof UserPreferences;

/** Fired after any preference changes, from a local write or from a hydrate. */
export const USER_PREFERENCES_CHANGED_EVENT = 'user-preferences:changed';

/** The single localStorage blob mirroring the server's copy. */
const MIRROR_STORAGE_KEY = 'user-preferences';

/**
 * Long enough to collapse a burst of edits (dragging the font-size select,
 * toggling several switches) into one request, short enough that closing the
 * tab right after a change almost never loses it.
 */
const SERVER_WRITE_DEBOUNCE_MS = 400;

/**
 * The localStorage keys each preference was read from before this module.
 *
 * Kept so an existing install does not lose its settings on upgrade: on the
 * first hydrate, any key the server has never seen is seeded from its legacy
 * location and pushed up. Removing an entry here silently resets that setting
 * for every user who has not opened the app since the migration.
 */
const LEGACY_STORAGE_KEYS: Record<UserPreferenceKey, string> = {
  theme: 'theme',
  userLanguage: 'userLanguage',
  tasksEnabled: 'tasks-enabled',
  projectSortOrder: 'claude-settings',
  claudePermissions: 'claude-settings',
  cursorPermissions: 'cursor-tools-settings',
  codexPermissions: 'codex-settings',
  opencodePermissions: 'opencode-settings',
  geminiPermissions: 'gemini-settings',
  // Unused: the four code-editor settings never shared one key, so they are
  // read by readLegacyCodeEditorSettings instead.
  codeEditorSettings: '',
  uiPreferences: 'uiPreferences',
  // Unused: the chat column's width and text size are naru's own setting and
  // have never lived anywhere but the preference store.
  chatAppearance: '',
  // Unused: naru's own setting (2026-10-30), never stored elsewhere.
  uiStyle: '',
  // Unused: naru's own setting (2026-11-30), never stored elsewhere.
  themeHistory: '',
  // Unused: naru's own setting (2026-12-01), never stored elsewhere.
  chatBackdrop: '',
  // Unused: naru's own setting (2026-12-16), never stored elsewhere.
  tokenRunnerEnabled: '',
  tokenRunnerByScope: '',
  tokenRunnerVariants: '',
  // Unused: naru's own setting (2026-12-01), never stored elsewhere.
  fontChoice: '',
  selectedProvider: 'selected-provider',
  // Unused: naru's own setting (2026-11-29), never stored elsewhere.
  newChatProvider: '',
  // Unused: naru's own setting (2026-11-06, the desktop Alt+Space target), never stored elsewhere.
  quickAsk: '',
  // Unused: naru's own setting (2026-11-11, Settings > Shortcuts), never stored elsewhere.
  shortcuts: '',
  // Unused: naru's own setting (2026-11-11, the Shell tab's colour button), never stored elsewhere.
  shellTerminalLook: '',
  // Was a key of its own (useChatComposerState); only a non-default choice is carried over.
  composerSendMode: 'chat.composerSendMode',
  // Were one key per provider; read by readLegacyPerProvider instead.
  effortDefaults: '',
  permissionModeDefaults: '',
  // Unused: naru's own setting (2026-12-03), never stored elsewhere.
  favoriteModels: '',
  // Unused: naru's own setting (2026-12-07), never stored elsewhere.
  autoCompactOverrides: '',
  shrinkImageUploads: 'naru-shrink-image-uploads',
  // Unused: naru's own setting (2026-11-28), never stored elsewhere.
  welcomeTour: '',
};

/** Providers whose per-provider localStorage keys are carried over. */
const LEGACY_PROVIDERS = ['claude', 'cursor', 'codex', 'opencode', 'gemini'];

/** `<provider>-effort` / `permissionMode-last-<provider>` → one `{ provider: value }` record. */
function readLegacyPerProvider(keyFor: (provider: string) => string): unknown {
  const values: Record<string, string> = {};
  try {
    for (const provider of LEGACY_PROVIDERS) {
      const raw = localStorage.getItem(keyFor(provider));
      if (raw) values[provider] = raw;
    }
  } catch {
    return undefined;
  }
  return Object.keys(values).length > 0 ? values : undefined;
}

const PREFERENCE_KEYS = Object.keys(LEGACY_STORAGE_KEYS) as UserPreferenceKey[];

type PreferenceRecord = Partial<Record<UserPreferenceKey, unknown>>;

const listeners = new Set<() => void>();

let preferences: PreferenceRecord = {};
let pendingServerWrites: PreferenceRecord = {};
let serverWriteTimer: ReturnType<typeof setTimeout> | null = null;
let hasHydrated = false;
let sync: PreferenceSync | null = null;
let lastHydrateAt = 0;

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
);

function readMirror(): PreferenceRecord {
  try {
    const raw = localStorage.getItem(MIRROR_STORAGE_KEY);
    if (!raw) {
      return {};
    }

    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? (parsed as PreferenceRecord) : {};
  } catch {
    return {};
  }
}

function writeMirror(): void {
  try {
    localStorage.setItem(MIRROR_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // A full or unavailable localStorage costs the first-paint optimization,
    // not the setting itself — the server copy is authoritative.
  }
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(USER_PREFERENCES_CHANGED_EVENT));
  }
}

function flushServerWrites(): void {
  serverWriteTimer = null;
  const updates = pendingServerWrites;
  pendingServerWrites = {};

  if (Object.keys(updates).length === 0) {
    return;
  }

  // naru (2026-11-28): before sign-in (the language picker on the welcome screen)
  // there is no account to save to. Sending anyway is refused, and that refusal
  // ends the "session" — which clears this very choice. Hold the change instead;
  // the first hydrate after sign-in carries it up.
  if (!hasSignIn()) {
    pendingServerWrites = { ...updates, ...pendingServerWrites };
    return;
  }

  // A save that fails must never surface as an unhandled rejection out of a
  // timer callback: the mirror already holds the value, and the next write
  // re-sends it.
  try {
    void api.user.savePreferences(updates as Record<string, unknown>).catch((error: unknown) => {
      console.error('Failed to save user preferences:', error);
    });
  } catch (error) {
    console.error('Failed to save user preferences:', error);
  }
}

function hasSignIn(): boolean {
  try {
    return Boolean(localStorage.getItem('auth-token'));
  } catch {
    return true;
  }
}

function queueServerWrite(updates: PreferenceRecord): void {
  pendingServerWrites = { ...pendingServerWrites, ...updates };

  if (serverWriteTimer !== null) {
    clearTimeout(serverWriteTimer);
  }
  serverWriteTimer = setTimeout(flushServerWrites, SERVER_WRITE_DEBOUNCE_MS);
}

/**
 * Reads one preference, or `fallback` when the user has never set it.
 *
 * Synchronous by design: callers include module-level initializers and
 * `useState` initial values that run before any fetch could resolve.
 */
export function readUserPreference<T>(key: UserPreferenceKey, fallback: T): T {
  const value = preferences[key];
  return value === undefined || value === null ? fallback : (value as T);
}

/** Writes one preference through to the mirror, the listeners and the server. */
export function writeUserPreference(key: UserPreferenceKey, value: unknown): void {
  if (JSON.stringify(preferences[key]) === JSON.stringify(value)) {
    return;
  }

  preferences = { ...preferences, [key]: value };
  writeMirror();
  queueServerWrite({ [key]: value });
  notifyListeners();
}

/** Writes several preferences as one change, so listeners re-render once. */
export function writeUserPreferences(updates: PreferenceRecord): void {
  const changed: PreferenceRecord = {};
  for (const [key, value] of Object.entries(updates) as Array<[UserPreferenceKey, unknown]>) {
    if (JSON.stringify(preferences[key]) !== JSON.stringify(value)) {
      changed[key] = value;
    }
  }

  if (Object.keys(changed).length === 0) {
    return;
  }

  preferences = { ...preferences, ...changed };
  writeMirror();
  queueServerWrite(changed);
  notifyListeners();
}

/** Subscribes to any preference change; returns the unsubscribe function. */
export function subscribeToUserPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Reads what a preference was stored under before this module existed.
 *
 * `claude-settings` held four settings in one blob, so `projectSortOrder` and
 * `claudePermissions` are pulled out of it separately.
 */
function readLegacyPreference(key: UserPreferenceKey): unknown {
  if (key === 'effortDefaults') {
    return readLegacyPerProvider((provider) => `${provider}-effort`);
  }
  if (key === 'permissionModeDefaults') {
    return readLegacyPerProvider((provider) => `permissionMode-last-${provider}`);
  }
  if (!LEGACY_STORAGE_KEYS[key]) {
    return undefined;
  }

  let raw: string | null = null;
  try {
    raw = localStorage.getItem(LEGACY_STORAGE_KEYS[key]);
  } catch {
    return undefined;
  }

  if (raw === null) {
    return undefined;
  }

  if (key === 'theme' || key === 'userLanguage' || key === 'selectedProvider') {
    return raw;
  }

  if (key === 'shrinkImageUploads') {
    return raw === 'off' ? false : undefined;
  }

  if (key === 'composerSendMode') {
    // 'queue' is the default anyway; carrying it over could only overwrite a
    // steer/interrupt choice another computer's screen already sent up.
    return raw === 'steer' || raw === 'interrupt' ? raw : undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }

  if (key === 'projectSortOrder') {
    return isRecord(parsed) ? parsed.projectSortOrder : undefined;
  }

  if (key === 'claudePermissions') {
    if (!isRecord(parsed)) {
      return undefined;
    }
    // The sort order rides along in the same legacy blob but is its own
    // preference now, so it is deliberately not copied into the permissions.
    const { allowedTools, disallowedTools, skipPermissions } = parsed;
    return { allowedTools, disallowedTools, skipPermissions };
  }

  return parsed;
}

/**
 * Reads the four code-editor settings, which never shared a single key.
 *
 * They were stored as four separate strings, so unlike every other legacy
 * value there is nothing to `JSON.parse` — hence the dedicated reader.
 */
function readLegacyCodeEditorSettings(): unknown {
  try {
    const wordWrap = localStorage.getItem(CODE_EDITOR_STORAGE_KEYS.wordWrap);
    const showMinimap = localStorage.getItem(CODE_EDITOR_STORAGE_KEYS.showMinimap);
    const lineNumbers = localStorage.getItem(CODE_EDITOR_STORAGE_KEYS.lineNumbers);
    const fontSize = localStorage.getItem(CODE_EDITOR_STORAGE_KEYS.fontSize);

    if (wordWrap === null && showMinimap === null && lineNumbers === null && fontSize === null) {
      return undefined;
    }

    const settings: Record<string, unknown> = {};
    if (wordWrap !== null) settings.wordWrap = wordWrap !== 'false';
    if (showMinimap !== null) settings.showMinimap = showMinimap !== 'false';
    if (lineNumbers !== null) settings.lineNumbers = lineNumbers !== 'false';
    if (fontSize !== null) settings.fontSize = fontSize;
    return settings;
  } catch {
    return undefined;
  }
}

/** Reads `sync` out of a preferences answer (older servers send none). */
function readSync(payload: { sync?: unknown }): PreferenceSync | null {
  const value = payload.sync;
  if (!isRecord(value) || (value.mode !== 'shared' && value.mode !== 'app')) {
    return null;
  }
  return value as PreferenceSync;
}

/**
 * Loads the server's copy and adopts it as the source of truth.
 *
 * Called once the user is authenticated, and again (`refresh`) when the window
 * comes back to the front: the copy lives on the hub and another computer's
 * screen may have changed it meanwhile (naru one-settings). On the first load,
 * any key the server has never seen is seeded from wherever it used to live in
 * localStorage and pushed up, so the settings an existing install already had
 * survive the move. A refresh never seeds and never drops this screen's own
 * unsent changes.
 */
export async function hydrateUserPreferences({ refresh = false }: { refresh?: boolean } = {}): Promise<void> {
  let serverPreferences: PreferenceRecord = {};
  lastHydrateAt = Date.now();

  try {
    const response = await api.user.preferences();
    if (!response.ok) {
      return;
    }
    const payload = (await response.json()) as { preferences?: unknown; sync?: unknown };
    if (isRecord(payload.preferences)) {
      serverPreferences = payload.preferences as PreferenceRecord;
    }
    sync = readSync(payload);
  } catch (error) {
    // Keep whatever the mirror holds; an offline load must still render the
    // user's own theme and language rather than snapping back to defaults.
    console.error('Failed to load user preferences:', error);
    return;
  }

  adoptServerPreferences(serverPreferences, { seedLegacy: !refresh });
}

function adoptServerPreferences(serverPreferences: PreferenceRecord, { seedLegacy }: { seedLegacy: boolean }): void {
  const migrated: PreferenceRecord = {};
  if (seedLegacy) {
    for (const key of PREFERENCE_KEYS) {
      if (serverPreferences[key] !== undefined) {
        continue;
      }

      const legacyValue = key === 'codeEditorSettings'
        ? readLegacyCodeEditorSettings()
        : readLegacyPreference(key);

      if (legacyValue !== undefined) {
        migrated[key] = legacyValue;
      }
    }

    // naru (2026-11-28): the language picker on the welcome screen writes before
    // there is an account, so that save never reached the server. Carry it up
    // unless the account already has a language of its own.
    if (serverPreferences.userLanguage === undefined && migrated.userLanguage === undefined && preferences.userLanguage !== undefined) {
      migrated.userLanguage = preferences.userLanguage;
    }

    // Anything still queued for a key the server just answered for was computed
    // from pre-hydrate state and is now stale. Letting it flush would push this
    // device's start-up value over the one that was just fetched — the exact
    // shape of a preference silently resetting itself on a second device.
    for (const key of Object.keys(serverPreferences) as UserPreferenceKey[]) {
      delete pendingServerWrites[key];
    }
  }

  // A refresh keeps what this screen changed but has not sent yet.
  const unsent = seedLegacy ? {} : pendingServerWrites;
  const next = { ...serverPreferences, ...migrated, ...unsent };
  const changed = JSON.stringify(next) !== JSON.stringify(preferences);
  preferences = next;
  hasHydrated = true;
  writeMirror();

  if (Object.keys(migrated).length > 0) {
    queueServerWrite(migrated);
  }

  if (changed || seedLegacy) {
    notifyListeners();
  }
}

/** Where these settings live (null before the first load, or from an older server). */
export function readPreferenceSync(): PreferenceSync | null {
  return sync;
}

/**
 * naru (one-settings): this desktop app keeps its own settings ("이 앱만 따로",
 * starting from the shared ones) or goes back to the shared copy. Throws with
 * the server's message when the hub cannot be reached.
 */
export async function setPreferencesSeparate(separate: boolean): Promise<void> {
  // Unsent changes belong to the copy being left; send them first.
  if (serverWriteTimer !== null) {
    clearTimeout(serverWriteTimer);
    serverWriteTimer = null;
    const updates = pendingServerWrites;
    pendingServerWrites = {};
    if (Object.keys(updates).length > 0) {
      await api.user.savePreferences(updates as Record<string, unknown>).catch(() => undefined);
    }
  }
  const response = await api.user.separatePreferences(separate);
  const payload = (await response.json().catch(() => ({}))) as { preferences?: unknown; sync?: unknown; error?: unknown };
  if (!response.ok) {
    throw new Error(typeof payload.error === 'string' ? payload.error : `HTTP ${response.status}`);
  }
  sync = readSync(payload);
  adoptServerPreferences(isRecord(payload.preferences) ? (payload.preferences as PreferenceRecord) : {}, { seedLegacy: false });
  notifyListeners();
}

/** Re-reads the hub's copy when the window comes back, at most this often. */
const REFRESH_MIN_GAP_MS = 5000;

function refreshOnReturn(): void {
  if (!hasHydrated || Date.now() - lastHydrateAt < REFRESH_MIN_GAP_MS) {
    return;
  }
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    return;
  }
  void hydrateUserPreferences({ refresh: true });
}

if (typeof window !== 'undefined') {
  window.addEventListener('focus', refreshOnReturn);
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', refreshOnReturn);
}

/** True once the server's copy has been read at least one time this session. */
export function hasHydratedUserPreferences(): boolean {
  return hasHydrated;
}

/**
 * Drops the in-memory and mirrored copies on sign-out, so the next user on
 * this device does not start out looking at the previous user's settings.
 */
export function resetUserPreferences(): void {
  preferences = {};
  pendingServerWrites = {};
  hasHydrated = false;
  sync = null;
  if (serverWriteTimer !== null) {
    clearTimeout(serverWriteTimer);
    serverWriteTimer = null;
  }
  try {
    localStorage.removeItem(MIRROR_STORAGE_KEY);
  } catch {
    // Nothing to do: the in-memory copy is already cleared.
  }
  notifyListeners();
}

// The mirror is read at module load rather than on first use because the theme
// and language readers run during module initialization, before any component
// has mounted.
if (typeof localStorage !== 'undefined') {
  preferences = readMirror();
}
