import { getConnection } from '@/modules/database/connection.js';

/**
 * naru device list (docs/specs/secretary.md §폰 알아보기 · 화면 보기 · 기기 — 3. 기기 ("3. devices"), `sec-devices`).
 *
 * `naru_devices`: one row per device attached to the hub (phone, web, desktop). The seat (`role`: main, secondary, test) is only a label;
 * the permissions are the same.
 * Once `revoked_at` is set, that device's token (the JWT `dev` claim) is refused (revoked on the hub).
 * `naru_device_pairings`: one row per new-device code. Only hashes of the code and of the confirmation secret are kept.
 *
 * `naru_test_sessions` (phone-isolation, 2026-12-08): one row per session a sandbox phone made (a new session, a fork, a schedule's new
 * conversation). A sandbox phone writes only to these sessions and to those of a test project (naru-scratch) (test-device.ts).
 *
 * Additive: three new tables (migrations.ts).
 */
export const NARU_DEVICES_TABLES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS naru_devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT,
    platform TEXT,
    app_version TEXT,
    via TEXT NOT NULL,
    created_at TEXT NOT NULL,
    approved_at TEXT,
    last_seen_at TEXT,
    last_addr TEXT,
    revoked_at TEXT,
    secretary_name TEXT
);
CREATE TABLE IF NOT EXISTS naru_device_pairings (
    id TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    state TEXT NOT NULL,
    secret_hash TEXT,
    device_id TEXT,
    device_name TEXT,
    platform TEXT,
    app_version TEXT,
    claimed_at TEXT,
    decided_at TEXT,
    role TEXT
);
CREATE INDEX IF NOT EXISTS idx_naru_device_pairings_state ON naru_device_pairings(state, created_at);
CREATE TABLE IF NOT EXISTS naru_test_sessions (
    session_id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);
`;

export type DeviceRow = {
  id: string;
  name: string;
  role: string | null;
  platform: string | null;
  app_version: string | null;
  via: string;
  created_at: string;
  approved_at: string | null;
  last_seen_at: string | null;
  last_addr: string | null;
  revoked_at: string | null;
  secretary_name: string | null;
};

export type PairingRow = {
  id: string;
  code_hash: string;
  created_at: string;
  expires_at: string;
  state: string;
  secret_hash: string | null;
  device_id: string | null;
  device_name: string | null;
  platform: string | null;
  app_version: string | null;
  claimed_at: string | null;
  decided_at: string | null;
  role: string | null;
};

const DEVICE_COLS = ['name', 'role', 'platform', 'app_version', 'via', 'created_at', 'approved_at', 'last_seen_at', 'last_addr', 'revoked_at', 'secretary_name'] as const;
const PAIRING_COLS = ['code_hash', 'created_at', 'expires_at', 'state', 'secret_hash', 'device_id', 'device_name', 'platform', 'app_version', 'claimed_at', 'decided_at', 'role'] as const;

function update(table: string, cols: readonly string[], id: string, patch: Record<string, unknown>): void {
  const keys = Object.keys(patch).filter((k) => cols.includes(k));
  if (!keys.length) return;
  getConnection().prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...Object.fromEntries(keys.map((k) => [k, patch[k] ?? null])), id });
}

export const devicesDb = {
  getDevice(id: string): DeviceRow | null {
    return (getConnection().prepare('SELECT * FROM naru_devices WHERE id = ?').get(id) as DeviceRow | undefined) ?? null;
  },
  listDevices(): DeviceRow[] {
    return getConnection().prepare('SELECT * FROM naru_devices ORDER BY COALESCE(last_seen_at, created_at) DESC').all() as DeviceRow[];
  },
  insertDevice(row: DeviceRow): void {
    getConnection().prepare(`INSERT INTO naru_devices (id, ${DEVICE_COLS.join(', ')}) VALUES (@id, ${DEVICE_COLS.map((c) => `@${c}`).join(', ')})`).run(row);
  },
  updateDevice(id: string, patch: Partial<DeviceRow>): void {
    update('naru_devices', DEVICE_COLS, id, patch);
  },
  insertPairing(row: PairingRow): void {
    getConnection().prepare(`INSERT INTO naru_device_pairings (id, ${PAIRING_COLS.join(', ')}) VALUES (@id, ${PAIRING_COLS.map((c) => `@${c}`).join(', ')})`).run(row);
  },
  getPairing(id: string): PairingRow | null {
    return (getConnection().prepare('SELECT * FROM naru_device_pairings WHERE id = ?').get(id) as PairingRow | undefined) ?? null;
  },
  listPairings(states: string[]): PairingRow[] {
    if (!states.length) return [];
    return getConnection().prepare(`SELECT * FROM naru_device_pairings WHERE state IN (${states.map(() => '?').join(', ')}) ORDER BY created_at DESC LIMIT 50`).all(...states) as PairingRow[];
  },
  updatePairing(id: string, patch: Partial<PairingRow>): void {
    update('naru_device_pairings', PAIRING_COLS, id, patch);
  },
};

/** Sessions a sandbox phone made (phone-isolation). Never deleted: a session id is not used again. */
export const testSessionsDb = {
  add(sessionId: string, deviceId: string, at = new Date().toISOString()): void {
    getConnection().prepare('INSERT OR IGNORE INTO naru_test_sessions (session_id, device_id, created_at) VALUES (?, ?, ?)').run(sessionId, deviceId, at);
  },
  has(sessionId: string): boolean {
    return Boolean(getConnection().prepare('SELECT 1 FROM naru_test_sessions WHERE session_id = ?').get(sessionId));
  },
};
