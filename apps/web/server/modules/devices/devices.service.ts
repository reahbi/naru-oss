/**
 * naru device list, revocation on the hub and new-device codes (docs/specs/secretary.md §폰 알아보기 · 화면 보기 · 기기 — 3. 기기 ("3. devices"), `sec-devices`).
 *
 * - A device token = the existing JWT + a `dev` claim. The token of a revoked device, or of one not in the list, is refused (`gate`).
 *   An old token without `dev` still works (refused only when `NARU_REQUIRE_DEVICE=1`, once the phone, web and desktop all send a device).
 * - The phone attaches by its Tailscale identity as before, and is listed once it sends `device` in the body (it is the owner's identity, so there is
 *   no separate approval).
 * - New-device code: 8 characters, 10 minutes, one at a time, locked for an hour after five wrong tries → approved on the hub → that device receives
 *   a token once.
 * - Revoking: that device's token is void, its open sockets are closed, its phone status, app list and hands are deleted, and a Tailscale
 *   sign-in from the same device id or from that device's last tailnet address is refused (to use it again, approve it with a new-device code).
 *
 * The seat (main, secondary, test) is only a label; the permissions are the same.
 */

import crypto from 'node:crypto';

import type { DeviceRow, PairingRow } from '@/modules/database/repositories/devices.db.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';

export const ROLES = ['main', 'sub', 'test'] as const;
export type DeviceRole = (typeof ROLES)[number];
export function roleLabel(role: DeviceRole, lang: unknown = resolveOwnerLanguage()): string {
  return tr(lang, `device.role.${role}`);
}
export const PLATFORMS = ['android', 'ios', 'web', 'desktop', 'other'] as const;

export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LEN = 8;
export const CODE_TTL_MS = 10 * 60e3;
export const MAX_FAILS = 5;
export const LOCK_MS = 60 * 60e3;
const TOUCH_EVERY_MS = 60e3;
const ID = /^[A-Za-z0-9._:-]{8,80}$/;

export type DeviceStore = {
  getDevice(id: string): DeviceRow | null;
  listDevices(): DeviceRow[];
  insertDevice(row: DeviceRow): void;
  updateDevice(id: string, patch: Partial<DeviceRow>): void;
  insertPairing(row: PairingRow): void;
  getPairing(id: string): PairingRow | null;
  listPairings(states: string[]): PairingRow[];
  updatePairing(id: string, patch: Partial<PairingRow>): void;
  kvGet(key: string): string | null | undefined;
  kvSet(key: string, value: string): void;
};

export type DeviceInfo = { id: string; name: string; platform: string | null; appVersion: string | null };

export class DeviceError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

const sha = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const text = (v: unknown, n: number): string | null => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, n) : null);

/** The body's `device` field → a device (null when malformed). */
export function parseDeviceInfo(v: unknown, lang: unknown = resolveOwnerLanguage()): DeviceInfo | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const id = typeof o.id === 'string' ? o.id.trim() : '';
  if (!ID.test(id)) return null;
  const platform = (PLATFORMS as readonly string[]).includes(o.platform as string) ? (o.platform as string) : null;
  return {
    id,
    name: text(o.name, 60) ?? tr(lang, platform === 'android' ? 'device.defaultAndroidName' : 'device.defaultDeviceName'),
    platform,
    appVersion: text(o.appVersion, 40),
  };
}

/**
 * A code as a person typed it → the form to compare (upper case, no spaces or dashes; the look-alikes 0, O, 1, I and L are not corrected, they are
 * not in the alphabet).
 */
export const normalizeCode = (code: unknown): string => String(code ?? '').toUpperCase().replace(/[\s-]+/g, '');
const formatCode = (c: string) => `${c.slice(0, 4)}-${c.slice(4)}`;

export type DevicesDeps = {
  store: DeviceStore;
  now?: () => number;
  /** The hub's https address (goes into the QR code) */
  hubOrigin?: () => string | null;
  /** The token an approved device receives (its device id in the `dev` claim) */
  issueToken?: (deviceId: string) => string;
  /** Count of the sockets open now, and closing them (devices.sockets.ts) */
  sockets?: { count(deviceId: string): number; close(deviceId: string, reason: string): number };
  /** What is added to the list (secretary name, app count, hands) */
  extras?: (row: DeviceRow) => Record<string, unknown>;
  log?: (line: string) => void;
};

type Lock = { fails: number; lockedUntil: number };
const LOCK_KEY = 'naru.devices.pairLock';
const BLOCKED_KEY = 'naru.devices.blockedAddrs';

export function createDevices(deps: DevicesDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const iso = (t: number) => new Date(t).toISOString();
  /** Cache for token checks: id → revoked or not. Emptied whenever the list changes. */
  let gateCache: Map<string, boolean> | null = null;
  const touched = new Map<string, number>();
  const revokedListeners = new Set<(row: DeviceRow) => void>();

  const cache = () => {
    if (!gateCache) {
      gateCache = new Map();
      try {
        for (const r of deps.store.listDevices()) gateCache.set(r.id, !!r.revoked_at);
      } catch (error) {
        log(`[devices] could not read the device list: ${error instanceof Error ? error.message : error}`);
      }
    }
    return gateCache;
  };
  const changed = () => { gateCache = null; };

  const readLock = (): Lock => {
    try {
      const o = JSON.parse(deps.store.kvGet(LOCK_KEY) || '{}') as Partial<Lock>;
      return { fails: Number(o.fails) || 0, lockedUntil: Number(o.lockedUntil) || 0 };
    } catch {
      return { fails: 0, lockedUntil: 0 };
    }
  };
  const writeLock = (l: Lock) => deps.store.kvSet(LOCK_KEY, JSON.stringify(l));
  const blocked = (): string[] => {
    try {
      return JSON.parse(deps.store.kvGet(BLOCKED_KEY) || '[]') as string[];
    } catch {
      return [];
    }
  };
  const setBlocked = (addrs: string[]) => deps.store.kvSet(BLOCKED_KEY, JSON.stringify([...new Set(addrs)].slice(-50)));

  /** Adds a device to the list or updates it (the name only the first time, so a name a person changed is not overwritten). */
  function upsert(info: DeviceInfo, via: 'tailscale' | 'pair', extra: Partial<DeviceRow> = {}): DeviceRow {
    const t = iso(now());
    const prev = deps.store.getDevice(info.id);
    if (prev) {
      deps.store.updateDevice(info.id, { platform: info.platform ?? prev.platform, app_version: info.appVersion ?? prev.app_version, last_seen_at: t, ...extra });
    } else {
      deps.store.insertDevice({ id: info.id, name: info.name, role: null, platform: info.platform, app_version: info.appVersion, via, created_at: t, approved_at: t, last_seen_at: t, last_addr: null, revoked_at: null, secretary_name: null, ...extra });
    }
    changed();
    return deps.store.getDevice(info.id)!;
  }

  const view = (r: DeviceRow, currentId: string | null = null) => ({
    id: r.id,
    name: r.name,
    role: r.role,
    roleLabel: r.role && (ROLES as readonly string[]).includes(r.role) ? roleLabel(r.role as DeviceRole) : null,
    platform: r.platform,
    appVersion: r.app_version,
    via: r.via,
    createdAt: r.created_at,
    approvedAt: r.approved_at,
    lastSeenAt: r.last_seen_at,
    online: (deps.sockets?.count(r.id) ?? 0) > 0,
    secretaryName: r.secretary_name,
    revokedAt: r.revoked_at,
    current: currentId === r.id,
    ...(deps.extras?.(r) ?? {}),
  });

  function expireOld(): void {
    const t = now();
    for (const p of deps.store.listPairings(['open', 'claimed'])) if (Date.parse(p.expires_at) <= t) deps.store.updatePairing(p.id, { state: 'expired', decided_at: iso(t) });
  }

  return {
    /**
     * Checks a token's `dev` claim. A missing claim (an old token) is accepted unless `requireDevice`. A device not in the list or revoked is refused.
     */
    gate(dev: unknown, { requireDevice = false } = {}): { ok: true; deviceId: string | null } | { ok: false; code: 'AUTH_DEVICE_REVOKED' | 'AUTH_DEVICE_REQUIRED' } {
      if (dev === undefined || dev === null || dev === '') return requireDevice ? { ok: false, code: 'AUTH_DEVICE_REQUIRED' } : { ok: true, deviceId: null };
      const id = String(dev);
      const revoked = cache().get(id);
      if (revoked === undefined || revoked) return { ok: false, code: 'AUTH_DEVICE_REVOKED' };
      return { ok: true, deviceId: id };
    },
    /** Last seen (written at most once a minute). */
    touch(deviceId: string, addr?: string | null): void {
      const t = now();
      if ((touched.get(deviceId) ?? 0) + TOUCH_EVERY_MS > t) return;
      touched.set(deviceId, t);
      try {
        deps.store.updateDevice(deviceId, { last_seen_at: iso(t), ...(addr ? { last_addr: addr } : {}) });
      } catch { /* a record only */ }
    },
    /**
     * A device sent with a Tailscale identity sign-in (it is the owner's identity, so it is listed without approval). A revoked device, or the
     * tailnet address a revoked device used, is refused.
     */
    tailscaleLogin(raw: unknown, addr: string | null): { ok: true; device: DeviceRow } | { ok: false; code: 'DEVICE_REVOKED' | 'DEVICE_INVALID' } {
      const info = parseDeviceInfo(raw);
      if (!info) return { ok: false, code: 'DEVICE_INVALID' };
      const prev = deps.store.getDevice(info.id);
      if (prev?.revoked_at) return { ok: false, code: 'DEVICE_REVOKED' };
      if (!prev && addr && blocked().includes(addr)) return { ok: false, code: 'DEVICE_REVOKED' };
      const device = upsert(info, 'tailscale', addr ? { last_addr: addr } : {});
      return { ok: true, device };
    },
    /** The secretary device name the audio stream reported (the key for phone status, app list and hands). */
    noteSecretaryName(deviceId: string, name: string): void {
      const r = deps.store.getDevice(deviceId);
      if (r && r.secretary_name !== name) deps.store.updateDevice(deviceId, { secretary_name: name.slice(0, 64) });
    },
    list(currentId: string | null = null) {
      return deps.store.listDevices().map((r) => view(r, currentId));
    },
    get(id: string) {
      const r = deps.store.getDevice(id);
      return r ? view(r) : null;
    },
    patch(id: string, body: Record<string, unknown>) {
      const r = deps.store.getDevice(id);
      if (!r) throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.notFound'), 404, 'DEVICE_NOT_FOUND');
      const patch: Partial<DeviceRow> = {};
      if (body.name !== undefined) {
        const name = text(body.name, 60);
        if (!name) throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.badName'), 400, 'DEVICE_NAME');
        patch.name = name;
      }
      if (body.role !== undefined) {
        if (body.role !== null && !(ROLES as readonly string[]).includes(body.role as string)) throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.badRole', { roles: ROLES.join(' · ') }), 400, 'DEVICE_ROLE');
        patch.role = body.role as string | null;
      }
      deps.store.updateDevice(id, patch);
      return view(deps.store.getDevice(id)!);
    },
    /**
     * Revoking on the hub: the token is void, sockets are closed, that device's share of the secretary data is deleted, and Tailscale sign-ins from
     * the same device or address are refused.
     */
    revoke(id: string) {
      const r = deps.store.getDevice(id);
      if (!r) throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.notFound'), 404, 'DEVICE_NOT_FOUND');
      if (!r.revoked_at) {
        deps.store.updateDevice(id, { revoked_at: iso(now()) });
        if (r.last_addr) setBlocked([...blocked(), r.last_addr]);
      }
      changed();
      const closed = deps.sockets?.close(id, 'device revoked') ?? 0;
      const row = deps.store.getDevice(id)!;
      for (const fn of revokedListeners) {
        try { fn(row); } catch (error) { log(`[devices] clean-up after revoking failed: ${error instanceof Error ? error.message : error}`); }
      }
      log(`[devices] revoked ${id} (${r.name}), closed ${closed} socket(s)`);
      return { ...view(row), closedSockets: closed };
    },
    onRevoked(fn: (row: DeviceRow) => void): () => void {
      revokedListeners.add(fn);
      return () => revokedListeners.delete(fn);
    },

    // ── New-device codes ──
    /** A new code (10 minutes, one at a time: the previous code is void). Refused while locked. */
    createPairing() {
      const t = now();
      const lock = readLock();
      if (lock.lockedUntil > t) throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.pairLocked'), 423, 'PAIR_LOCKED', { lockedUntil: iso(lock.lockedUntil) });
      for (const p of deps.store.listPairings(['open'])) deps.store.updatePairing(p.id, { state: 'expired', decided_at: iso(t) });
      let code = '';
      for (let i = 0; i < CODE_LEN; i += 1) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
      const id = `pair-${crypto.randomUUID().slice(0, 12)}`;
      const expiresAt = iso(t + CODE_TTL_MS);
      deps.store.insertPairing({ id, code_hash: sha(code), created_at: iso(t), expires_at: expiresAt, state: 'open', secret_hash: null, device_id: null, device_name: null, platform: null, app_version: null, claimed_at: null, decided_at: null, role: null });
      const origin = deps.hubOrigin?.() ?? null;
      return { id, code: formatCode(code), qr: `naru://pair?${origin ? `hub=${encodeURIComponent(origin)}&` : ''}code=${code}`, expiresAt };
    },
    listPairings() {
      expireOld();
      const lock = readLock();
      return {
        pairings: deps.store.listPairings(['open', 'claimed']).map((p) => ({ id: p.id, state: p.state, createdAt: p.created_at, expiresAt: p.expires_at, device: p.device_id ? { id: p.device_id, name: p.device_name, platform: p.platform, appVersion: p.app_version } : null, claimedAt: p.claimed_at })),
        lock: lock.lockedUntil > now() ? { lockedUntil: iso(lock.lockedUntil) } : { fails: lock.fails, left: MAX_FAILS - lock.fails },
      };
    },
    /** A new device entered the code (the entry point called without a token). Five wrong tries lock it for an hour and void the current code. */
    claim(body: Record<string, unknown>) {
      const t = now();
      const lock = readLock();
      if (lock.lockedUntil > t) throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.pairLocked'), 423, 'PAIR_LOCKED', { lockedUntil: iso(lock.lockedUntil) });
      const info = parseDeviceInfo(body.device);
      if (!info) throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.invalidDevice'), 400, 'DEVICE_INVALID');
      expireOld();
      const code = normalizeCode(body.code);
      const hit = code.length === CODE_LEN ? deps.store.listPairings(['open']).find((p) => p.code_hash === sha(code)) : undefined;
      if (!hit) {
        const fails = lock.fails + 1;
        if (fails >= MAX_FAILS) {
          const until = t + LOCK_MS;
          writeLock({ fails: 0, lockedUntil: until });
          for (const p of deps.store.listPairings(['open', 'claimed'])) deps.store.updatePairing(p.id, { state: 'expired', decided_at: iso(t) });
          log(`[devices] new-device code wrong ${MAX_FAILS} times; locked until ${iso(until)}`);
          throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.pairLocked'), 423, 'PAIR_LOCKED', { lockedUntil: iso(until) });
        }
        writeLock({ fails, lockedUntil: 0 });
        throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.wrongCode'), 401, 'PAIR_CODE_WRONG', { left: MAX_FAILS - fails });
      }
      writeLock({ fails: 0, lockedUntil: 0 });
      const secret = crypto.randomBytes(24).toString('hex');
      deps.store.updatePairing(hit.id, { state: 'claimed', secret_hash: sha(secret), device_id: info.id, device_name: info.name, platform: info.platform, app_version: info.appVersion, claimed_at: iso(t), expires_at: iso(t + CODE_TTL_MS) });
      return { pairing: hit.id, secret, state: 'claimed' as const, expiresAt: iso(t + CODE_TTL_MS) };
    },
    /** Approved on the hub: the device is added to the list (a device that had been revoked is restored). */
    approve(id: string, body: Record<string, unknown> = {}) {
      expireOld();
      const p = deps.store.getPairing(id);
      if (!p || p.state !== 'claimed' || !p.device_id) throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.notClaimed'), 409, 'PAIR_NOT_CLAIMED');
      const role = body.role === undefined || body.role === null ? null : (ROLES as readonly string[]).includes(body.role as string) ? (body.role as string) : null;
      const name = text(body.name, 60);
      const info: DeviceInfo = { id: p.device_id, name: name ?? p.device_name ?? tr(resolveOwnerLanguage(), 'device.defaultDeviceName'), platform: p.platform, appVersion: p.app_version };
      const prev = deps.store.getDevice(info.id);
      upsert(info, 'pair', { revoked_at: null, approved_at: iso(now()), ...(role ? { role } : {}), ...(name || !prev ? { name: info.name } : {}) });
      if (prev?.last_addr) setBlocked(blocked().filter((a) => a !== prev.last_addr));
      deps.store.updatePairing(id, { state: 'approved', decided_at: iso(now()), role });
      return view(deps.store.getDevice(info.id)!);
    },
    deny(id: string) {
      const p = deps.store.getPairing(id);
      if (!p || (p.state !== 'claimed' && p.state !== 'open')) throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.nothingToDeny'), 409, 'PAIR_NOT_CLAIMED');
      deps.store.updatePairing(id, { state: 'denied', decided_at: iso(now()) });
      return { id, state: 'denied' };
    },
    /** A new device waits for approval (without a token). Once approved, the token is given **only once**. */
    pairStatus(body: Record<string, unknown>) {
      expireOld();
      const id = typeof body.pairing === 'string' ? body.pairing : '';
      const secret = typeof body.secret === 'string' ? body.secret : '';
      const p = id ? deps.store.getPairing(id) : null;
      const ok = !!p?.secret_hash && secret.length > 0 && crypto.timingSafeEqual(Buffer.from(p.secret_hash), Buffer.from(sha(secret)));
      if (!p || !ok) throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.pairNotFound'), 404, 'PAIR_NOT_FOUND');
      if (p.state === 'approved') {
        if (!deps.issueToken) throw new DeviceError(tr(resolveOwnerLanguage(), 'device.error.pairNoToken'), 500, 'PAIR_NO_TOKEN');
        const token = deps.issueToken(p.device_id!);
        deps.store.updatePairing(p.id, { state: 'done' });
        const d = deps.store.getDevice(p.device_id!);
        return { state: 'approved' as const, token, device: d ? view(d) : null };
      }
      return { state: p.state === 'open' ? 'claimed' : p.state };
    },
  };
}
export type Devices = ReturnType<typeof createDevices>;
