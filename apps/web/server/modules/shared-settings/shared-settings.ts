import { appConfigDb } from '@/modules/database/index.js';
import type { RemoteComputer } from '@/modules/hub/hub.registry.js';
import { forgetRemoteToken, rememberRemoteToken, remoteToken, type FetchLike } from '@/modules/hub/hub.tokens.js';
import { hubOrigin, isHubComputer } from '@/modules/user/preferences.sync.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';

/**
 * naru (one-settings §2, 2026-12-01): the settings a computer's own server runs on —
 * default model, idle archive, resume after the weekly limit, flow summaries, browser
 * use, schedule models — follow the hub, like the screen settings already do. A computer can keep its
 * own value for one of them ("이 컴퓨터만 다르게"); the hub keeps that exception too.
 *
 * Nothing that reads these settings changes: each computer keeps them in its own
 * app_config as before, and a sync (start, every 30 s, after a switch) makes them the
 * hub's — a value changed here goes up, a value changed on the hub comes down. The hub
 * keeps the shared values in its own app_config (so the hub's screen edits the shared
 * set) and each computer's exceptions in `naru_shared_override:<computerId>`.
 */

export type SharedGroup = { id: string; keys: readonly string[]; prefix?: string; prefixes?: readonly string[] };

/** The groups a person sees as one setting each. Briefing is left out: only the hub makes it. */
export const SHARED_GROUPS: readonly SharedGroup[] = [
  {
    id: 'default-model',
    keys: [],
    prefixes: ['provider_default_model:', 'provider_default_effort:', 'provider_default_speed:'],
  },
  { id: 'auto-archive', keys: ['naru_auto_archive_idle_days'] },
  { id: 'limit-resume', keys: ['naru_resume_after_weekly_limit'] },
  { id: 'flow-summary', keys: ['flow.summarizer'] },
  { id: 'browser-use', keys: ['browser_use_settings'] },
  // naru (2026-12-10): Settings › Schedules › 1st and 2nd model (scheduled-messages/schedule-models.ts).
  { id: 'schedule-model', keys: ['naru_schedule_models'] },
];

export type Values = Record<string, string | null>;
export type HubGroups = Record<string, { override: boolean; values: Values }>;
export type SharedStatus = {
  /** this: this computer is the hub (its values are everyone's). hub: follows the hub. none: no hub known. */
  where: 'this' | 'hub' | 'none';
  overrides: Record<string, boolean>;
  offline?: boolean;
  syncedAt?: string | null;
};

const OVERRIDE_PREFIX = 'naru_shared_override:';
const STATE_KEY = 'naru_shared_state';
const COMPUTER_ID_KEY = 'naru_computer_id';
const HUB_TIMEOUT_MS = 5000;

const groupPrefixes = (group: SharedGroup): readonly string[] => (
  group.prefixes ?? (group.prefix ? [group.prefix] : [])
);

export const groupOf = (key: string): SharedGroup | null =>
  SHARED_GROUPS.find((group) => (
    group.keys.includes(key)
    || groupPrefixes(group).some((prefix) => key.startsWith(prefix) && key.length > prefix.length)
  )) ?? null;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = appConfigDb.get(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** This computer's own values for one group (missing keys are left out). */
export function readLocalGroup(group: SharedGroup): Values {
  const values: Values = {};
  for (const key of group.keys) {
    const value = appConfigDb.get(key);
    if (value !== null) values[key] = value;
  }
  for (const prefix of groupPrefixes(group)) {
    for (const row of appConfigDb.listByPrefix(prefix)) values[row.key] = row.value;
  }
  return values;
}

function writeLocal(key: string, value: string | null): void {
  if (!groupOf(key)) return;
  if (value === null) appConfigDb.delete(key);
  else appConfigDb.set(key, value);
}

// ── on the hub ───────────────────────────────────────────────────────────

type Overrides = Record<string, Values>;
const overrideKey = (computerId: string) => `${OVERRIDE_PREFIX}${computerId}`;
const readOverrides = (computerId: string): Overrides => readJson<Overrides>(overrideKey(computerId), {});
const writeOverrides = (computerId: string, overrides: Overrides) => appConfigDb.set(overrideKey(computerId), JSON.stringify(overrides));

const COMPUTER_ID = /^[A-Za-z0-9-]{8,64}$/;
export const validComputerId = (id: unknown): id is string => typeof id === 'string' && COMPUTER_ID.test(id);

/** What one computer should run on: its exception where it has one, else the hub's own value. */
export function hubGroupsFor(computerId: string): HubGroups {
  const overrides = readOverrides(computerId);
  const groups: HubGroups = {};
  for (const group of SHARED_GROUPS) {
    const own = overrides[group.id];
    groups[group.id] = own ? { override: true, values: { ...own } } : { override: false, values: readLocalGroup(group) };
  }
  return groups;
}

/** A change from one computer: into its exception when it keeps one for that group, else the shared value. */
export function hubApply(computerId: string, changes: Values): void {
  const overrides = readOverrides(computerId);
  let dirty = false;
  for (const [key, value] of Object.entries(changes)) {
    const group = groupOf(key);
    if (!group || (value !== null && typeof value !== 'string')) continue;
    const own = overrides[group.id];
    if (own) {
      if (value === null) delete own[key];
      else own[key] = value;
      dirty = true;
    } else {
      writeLocal(key, value);
    }
  }
  if (dirty) writeOverrides(computerId, overrides);
}

/** Turns one computer's exception on (starting from the shared values) or off (back to the shared values). */
export function hubSetOverride(computerId: string, groupId: string, on: boolean): void {
  const group = SHARED_GROUPS.find((entry) => entry.id === groupId);
  if (!group) throw Object.assign(new Error(`Unknown setting ${groupId}`), { statusCode: 400 });
  const overrides = readOverrides(computerId);
  if (on && !overrides[groupId]) overrides[groupId] = readLocalGroup(group);
  if (!on) delete overrides[groupId];
  writeOverrides(computerId, overrides);
}

// ── on another computer: follow the hub ──────────────────────────────────

/**
 * One key at a time: L this computer's value, P the value both agreed on at the last
 * sync, H the hub's. Changed here (L ≠ P) goes up; else changed on the hub (H ≠ P)
 * comes down. The first sync ever takes the hub's values (the hub is the default).
 */
export function decideSync(local: Values, last: Values | null, hub: Values): { push: Values; pull: Values } {
  const push: Values = {};
  const pull: Values = {};
  const keys = new Set([...Object.keys(local), ...Object.keys(last ?? {}), ...Object.keys(hub)]);
  for (const key of keys) {
    const L = local[key] ?? null;
    const H = hub[key] ?? null;
    if (last === null) {
      if (L !== H) pull[key] = H;
      continue;
    }
    const P = last[key] ?? null;
    if (L !== P) push[key] = L;
    else if (H !== P) pull[key] = H;
  }
  return { push, pull };
}

const sameValues = (a: Values, b: Values) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => (a[key] ?? null) === (b[key] ?? null));
};

/** Groups this computer has values for that differ from what the hub would give it. */
export function keepOwnOnFirstSync(hubGroups: HubGroups): string[] {
  return SHARED_GROUPS
    .filter((group) => {
      const mine = readLocalGroup(group);
      return Object.keys(mine).length > 0 && !hubGroups[group.id]?.override && !sameValues(mine, hubGroups[group.id]?.values ?? {});
    })
    .map((group) => group.id);
}

type SyncState = { last: Values | null; overrides: Record<string, boolean>; syncedAt: string | null; offline?: boolean };
const readState = (): SyncState => ({ last: null, overrides: {}, syncedAt: null, ...readJson<Partial<SyncState>>(STATE_KEY, {}) });
const writeState = (state: SyncState) => appConfigDb.set(STATE_KEY, JSON.stringify(state));

const allLocal = (): Values => Object.assign({}, ...SHARED_GROUPS.map(readLocalGroup));

export function createSharedSettingsSync({ fetchImpl = fetch }: { fetchImpl?: FetchLike } = {}) {
  const call = async (origin: string, method: string, path: string, body?: unknown) => {
    const hub: RemoteComputer = { id: `naru-hub:${origin}`, name: 'hub', origin };
    const send = async (fresh: boolean) => {
      const token = await remoteToken(hub, { fresh, fetchImpl });
      return fetchImpl(`${origin}/api/shared-settings/hub${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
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
    const payload = await response.json().catch(() => null) as { groups?: HubGroups; error?: string } | null;
    if (!response.ok || !payload) throw Object.assign(new Error(payload?.error || `hub answered ${response.status}`), { statusCode: response.status });
    return payload;
  };

  const computerId = () => appConfigDb.get(COMPUTER_ID_KEY);
  let running: Promise<SharedStatus> | null = null;

  const once = async (): Promise<SharedStatus> => {
    const origin = hubOrigin();
    if (!origin) return { where: isHubComputer() ? 'this' : 'none', overrides: {} };
    const id = computerId();
    const state = readState();
    if (!id) return { where: 'hub', overrides: state.overrides, offline: true, syncedAt: state.syncedAt };
    try {
      let { groups = {} } = await call(origin, 'GET', `?computer=${encodeURIComponent(id)}`);
      if (state.last === null) {
        // First sync: a group this computer set on purpose to something else stays its own
        // (an exception), so nothing that works today breaks (one computer may run on a model
        // the hub does not use). Groups it never set follow the hub.
        for (const gid of keepOwnOnFirstSync(groups)) {
          const group = SHARED_GROUPS.find((entry) => entry.id === gid) as SharedGroup;
          const mine = readLocalGroup(group);
          await call(origin, 'PUT', '/override', { computer: id, group: gid, on: true });
          const changes: Values = { ...Object.fromEntries(Object.keys(groups[gid]?.values ?? {}).map((key) => [key, null])), ...mine };
          ({ groups = {} } = await call(origin, 'PUT', '', { computer: id, changes }));
        }
      }
      const hubValues: Values = Object.assign({}, ...Object.values(groups).map((group) => group.values ?? {}));
      const { push, pull } = decideSync(allLocal(), state.last, hubValues);
      for (const [key, value] of Object.entries(pull)) writeLocal(key, value);
      if (Object.keys(push).length) await call(origin, 'PUT', '', { computer: id, changes: push });
      // What both sides now hold: the hub's values, with what just went up.
      const last: Values = Object.fromEntries(Object.entries({ ...hubValues, ...push }).filter(([, value]) => value !== null));
      const overrides = Object.fromEntries(Object.entries(groups).map(([gid, group]) => [gid, Boolean(group.override)]));
      const next: SyncState = { last, overrides, syncedAt: new Date().toISOString() };
      writeState(next);
      return { where: 'hub', overrides, syncedAt: next.syncedAt };
    } catch {
      writeState({ ...state, offline: true });
      return { where: 'hub', overrides: state.overrides, offline: true, syncedAt: state.syncedAt };
    }
  };

  const sync = (): Promise<SharedStatus> => {
    running ??= once().finally(() => { running = null; });
    return running;
  };

  return {
    sync,
    /** What the screen shows, without waiting for the hub. */
    status(): SharedStatus {
      if (!hubOrigin()) return { where: isHubComputer() ? 'this' : 'none', overrides: {} };
      const state = readState();
      return { where: 'hub', overrides: state.overrides, offline: Boolean(state.offline), syncedAt: state.syncedAt };
    },
    /** "이 컴퓨터만 다르게" for one group, kept on the hub; then follow at once. */
    async setOverride(groupId: string, on: boolean): Promise<SharedStatus> {
      const origin = hubOrigin();
      const id = computerId();
      if (!origin || !id) throw Object.assign(new Error('This computer has no hub to follow.'), { statusCode: 400 });
      // Changes made here go up first, so the exception starts from them.
      await sync();
      try {
        await call(origin, 'PUT', '/override', { computer: id, group: groupId, on });
      } catch (error) {
        throw Object.assign(new Error(tr(resolveOwnerLanguage(), 'sharedSettings.hubUnreachable')), { statusCode: (error as { statusCode?: number }).statusCode === 400 ? 400 : 503 });
      }
      return sync();
    },
  };
}
