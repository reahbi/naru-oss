import { appConfigDb, userPreferencesDb } from '@/modules/database/index.js';
import { listRemoteComputers, normalizeRemoteOrigin, type RemoteComputer } from '@/modules/hub/hub.registry.js';
import { forgetRemoteToken, rememberRemoteToken, remoteToken, type FetchLike } from '@/modules/hub/hub.tokens.js';

/**
 * naru (one-settings): one set of settings for every computer.
 *
 * The desktop app opens each computer's screen at that computer's own address,
 * so the screen's settings used to live wherever it happened to be opened — the
 * Mac app on the hub and the Windows app on an office PC saw different values for the
 * same switch. Now the hub (the always-on Mac) keeps the only copy: the hub
 * answers from its own database, and every other computer passes the request
 * on to the hub and keeps the last answer for when the hub is off.
 *
 * A desktop app may opt out ("이 앱만 따로"): the app stamps its own id on
 * these requests (electron/naru/prefsIdentity.js), and the hub then keeps a
 * separate copy for that app — the same copy whichever computer the app shows.
 */

export type PreferenceApp = { id: string; name: string } | null;

export type PreferenceSync = {
  /** `shared`: the one copy every computer uses. `app`: this desktop app's own copy. */
  mode: 'shared' | 'app';
  /** The desktop app this screen runs in; null in a plain browser. */
  app: { id: string; name: string; separate: boolean } | null;
  /** Where the copy lives: this computer (it is the hub, or there is no hub) or the hub. */
  where: 'this' | 'hub';
  /** The hub could not be reached: these are the last values this computer saw. */
  offline?: boolean;
};

export type PreferencesAnswer = { success: true; preferences: Record<string, unknown>; sync: PreferenceSync };

type Updates = Record<string, unknown>;

const APPS_KEY = 'naru_pref_apps';
const APP_VALUES_PREFIX = 'naru_pref_app:';
const HUB_ORIGIN_KEY = 'naru_hub_origin';
const CACHE_PREFIX = 'naru_pref_cache:';
const PENDING_PREFIX = 'naru_pref_pending:';
const HUB_TIMEOUT_MS = 4000;

const APP_ID = /^[A-Za-z0-9-]{8,64}$/;

/** The app id/name an Electron app stamps on its requests (`X-Naru-App-Id`, `X-Naru-App-Name`). */
export function readPreferenceApp(id: unknown, name: unknown): PreferenceApp {
  if (typeof id !== 'string' || !APP_ID.test(id)) return null;
  let decoded = '';
  try {
    decoded = typeof name === 'string' ? decodeURIComponent(name) : '';
  } catch {
    decoded = '';
  }
  const clean = decoded.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64);
  return { id, name: clean || 'naru' };
}

type AppEntry = { name: string; separate: boolean; seenAt: string };

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = appConfigDb.get(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  appConfigDb.set(key, JSON.stringify(value));
}

function mergeUpdates(base: Updates, updates: Updates): Updates {
  const next = { ...base };
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined || value === null) delete next[key];
    else next[key] = value;
  }
  return next;
}

// ── the hub's own copy ────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;

function readApps(): Record<string, AppEntry> {
  const apps = readJson<Record<string, AppEntry>>(APPS_KEY, {});
  return apps && typeof apps === 'object' ? apps : {};
}

/** Remembers the app (name, last seen) without rewriting the row on every read. */
function noteApp(app: NonNullable<PreferenceApp>, now: Date): AppEntry {
  const apps = readApps();
  const known = apps[app.id];
  const stale = !known || known.name !== app.name || now.getTime() - Date.parse(known.seenAt || '') > DAY_MS;
  const entry: AppEntry = { name: app.name, separate: Boolean(known?.separate), seenAt: stale ? now.toISOString() : known.seenAt };
  if (stale) writeJson(APPS_KEY, { ...apps, [app.id]: entry });
  return entry;
}

export function createLocalPreferenceStore({ now = () => new Date() }: { now?: () => Date } = {}) {
  const answer = (userId: number, app: PreferenceApp): PreferencesAnswer => {
    const entry = app ? noteApp(app, now()) : null;
    const separate = Boolean(entry?.separate);
    const preferences = separate && app
      ? readJson<Updates>(`${APP_VALUES_PREFIX}${app.id}`, {})
      : userPreferencesDb.getPreferences(userId);
    return {
      success: true,
      preferences,
      sync: { mode: separate ? 'app' : 'shared', app: app ? { ...app, separate } : null, where: 'this' },
    };
  };

  return {
    get: (userId: number, app: PreferenceApp) => answer(userId, app),

    save(userId: number, app: PreferenceApp, updates: Updates): PreferencesAnswer {
      const separate = Boolean(app && readApps()[app.id]?.separate);
      if (separate && app) {
        const key = `${APP_VALUES_PREFIX}${app.id}`;
        writeJson(key, mergeUpdates(readJson<Updates>(key, {}), updates));
      } else {
        userPreferencesDb.savePreferences(userId, updates);
      }
      return answer(userId, app);
    },

    /** Splits this app off (starting from the shared values) or puts it back on the shared copy. */
    setSeparate(userId: number, app: PreferenceApp, separate: boolean): PreferencesAnswer {
      if (!app) throw Object.assign(new Error('Only the desktop app can keep its own settings.'), { statusCode: 400 });
      const apps = readApps();
      const known = apps[app.id];
      if (separate && !known?.separate) {
        writeJson(`${APP_VALUES_PREFIX}${app.id}`, userPreferencesDb.getPreferences(userId));
      }
      if (!separate && known?.separate) appConfigDb.set(`${APP_VALUES_PREFIX}${app.id}`, '{}');
      writeJson(APPS_KEY, { ...apps, [app.id]: { name: app.name, separate, seenAt: now().toISOString() } });
      return answer(userId, app);
    },
  };
}

// ── which computer is the hub ─────────────────────────────────────────────

/** This computer's own tailnet address (`https://<NARU_TS_HOST>`), or null. */
export function ownOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.NARU_TS_HOST ? normalizeRemoteOrigin(env.NARU_TS_HOST) : null;
}

/** True while this computer relays others (it is the hub). */
export const isHubComputer = () => listRemoteComputers().length > 0;

/**
 * The hub's address as seen from here, or null when this computer is the hub
 * (or no hub has ever introduced itself). `NARU_HUB_ORIGIN` overrides what was learned.
 */
export function hubOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  if (isHubComputer()) return null;
  const origin = normalizeRemoteOrigin(env.NARU_HUB_ORIGIN || appConfigDb.get(HUB_ORIGIN_KEY) || '');
  if (!origin || origin === ownOrigin(env)) return null;
  return origin;
}

/**
 * The hub introduces itself when it signs in here (`X-Naru-Hub-Origin` on the
 * Tailscale-identity login, which has already checked that the caller is the owner).
 */
export function learnHubOrigin(raw: unknown, env: NodeJS.ProcessEnv = process.env): void {
  if (typeof raw !== 'string' || isHubComputer()) return;
  const origin = normalizeRemoteOrigin(raw);
  if (!origin || origin === ownOrigin(env)) return;
  if (appConfigDb.get(HUB_ORIGIN_KEY) !== origin) appConfigDb.set(HUB_ORIGIN_KEY, origin);
}

// ── another computer: the hub's copy, with the last answer kept here ──────

type HubStoreDeps = {
  origin: string;
  fetchImpl?: FetchLike;
  local: ReturnType<typeof createLocalPreferenceStore>;
};

const cacheKey = (app: PreferenceApp) => `${CACHE_PREFIX}${app?.id ?? 'browser'}`;
const pendingKey = (app: PreferenceApp) => `${PENDING_PREFIX}${app?.id ?? 'browser'}`;

export function createHubPreferenceStore({ origin, fetchImpl = fetch, local }: HubStoreDeps) {
  const hub: RemoteComputer = { id: `naru-hub:${origin}`, name: 'hub', origin };

  const call = async (method: string, path: string, app: PreferenceApp, body?: unknown): Promise<PreferencesAnswer> => {
    const send = async (fresh: boolean) => {
      const token = await remoteToken(hub, { fresh, fetchImpl });
      const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (app) {
        headers['X-Naru-App-Id'] = app.id;
        headers['X-Naru-App-Name'] = encodeURIComponent(app.name);
      }
      return fetchImpl(`${origin}/api/user${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
      });
    };
    let response = await send(false);
    if (response.status === 401) {
      forgetRemoteToken(hub.id);
      response = await send(true);
    }
    rememberRemoteToken(hub.id, response.headers.get('x-refreshed-token'));
    const payload = await response.json().catch(() => null) as PreferencesAnswer | null;
    if (!response.ok || !payload || typeof payload.preferences !== 'object') {
      throw Object.assign(new Error(`hub answered ${response.status}`), { hubStatus: response.status });
    }
    const answer: PreferencesAnswer = {
      success: true,
      preferences: payload.preferences ?? {},
      sync: { ...(payload.sync ?? { mode: 'shared', app: null }), where: 'hub' },
    };
    writeJson(cacheKey(app), answer);
    return answer;
  };

  /** The last answer from the hub, or this computer's own values when it never had one. */
  const offline = (userId: number, app: PreferenceApp): PreferencesAnswer => {
    const cached = readJson<PreferencesAnswer | null>(cacheKey(app), null);
    const base = cached ?? local.get(userId, app);
    const pending = readJson<Updates>(pendingKey(app), {});
    return { ...base, preferences: mergeUpdates(base.preferences, pending), sync: { ...base.sync, where: 'hub', offline: true } };
  };

  /** Changes made while the hub was off go up before anything is read back. */
  const flushPending = async (app: PreferenceApp) => {
    const pending = readJson<Updates>(pendingKey(app), {});
    if (Object.keys(pending).length === 0) return;
    await call('PATCH', '/preferences', app, pending);
    appConfigDb.set(pendingKey(app), '{}');
  };

  return {
    async get(userId: number, app: PreferenceApp): Promise<PreferencesAnswer> {
      try {
        await flushPending(app);
        return await call('GET', '/preferences', app);
      } catch {
        return offline(userId, app);
      }
    },

    async save(userId: number, app: PreferenceApp, updates: Updates): Promise<PreferencesAnswer> {
      try {
        await flushPending(app);
        return await call('PATCH', '/preferences', app, updates);
      } catch {
        // Kept here and sent up when the hub answers again.
        writeJson(pendingKey(app), mergeUpdates(readJson<Updates>(pendingKey(app), {}), updates));
        return offline(userId, app);
      }
    },

    async setSeparate(_userId: number, app: PreferenceApp, separate: boolean): Promise<PreferencesAnswer> {
      try {
        await flushPending(app);
        return await call('POST', '/preferences/separate', app, { separate });
      } catch (error) {
        throw Object.assign(new Error('The hub (Mac) is not answering, so this cannot be changed now.'), {
          statusCode: (error as { hubStatus?: number }).hubStatus === 400 ? 400 : 503,
        });
      }
    },
  };
}

/** Reads the hub-cached preference values kept on a non-hub computer (with pending offline updates overlaid). */
export function readCachedPreferences(appId?: string | null): Record<string, unknown> | null {
  const keySuffix = appId && APP_ID.test(appId) ? appId : 'browser';
  const cached = readJson<PreferencesAnswer | null>(`${CACHE_PREFIX}${keySuffix}`, null)
    ?? (keySuffix !== 'browser' ? readJson<PreferencesAnswer | null>(`${CACHE_PREFIX}browser`, null) : null);
  const pending = readJson<Updates>(`${PENDING_PREFIX}${keySuffix}`, {});
  if (!cached && Object.keys(pending).length === 0) return null;
  return mergeUpdates(cached?.preferences ?? {}, pending);
}

/** Reads per-app separate preferences on the hub when that desktop app opted out of shared settings. */
export function readSeparateAppPreferences(appId?: string | null): Record<string, unknown> | null {
  if (!appId || !APP_ID.test(appId)) return null;
  const entry = readApps()[appId];
  if (!entry?.separate) return null;
  return readJson<Updates>(`${APP_VALUES_PREFIX}${appId}`, {});
}

/** The store for this request: the hub's own copy here, or the hub's copy through the hub. */
export function createPreferenceSync({ fetchImpl = fetch }: { fetchImpl?: FetchLike } = {}) {
  const local = createLocalPreferenceStore();
  const hubStores = new Map<string, ReturnType<typeof createHubPreferenceStore>>();
  const storeFor = () => {
    const origin = hubOrigin();
    if (!origin) return local;
    if (!hubStores.has(origin)) hubStores.set(origin, createHubPreferenceStore({ origin, fetchImpl, local }));
    return hubStores.get(origin) as ReturnType<typeof createHubPreferenceStore>;
  };
  return {
    get: async (userId: number, app: PreferenceApp) => storeFor().get(userId, app),
    save: async (userId: number, app: PreferenceApp, updates: Updates) => storeFor().save(userId, app, updates),
    setSeparate: async (userId: number, app: PreferenceApp, separate: boolean) => storeFor().setSeparate(userId, app, separate),
  };
}
