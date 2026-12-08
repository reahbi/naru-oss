import { getConnection } from '@/modules/database/connection.js';

/**
 * naru 기기 목록(docs/specs/secretary.md §폰 알아보기 · 화면 보기 · 기기 — 3. 기기, `sec-devices`).
 *
 * `naru_devices`: 허브에 붙은 기기 하나에 한 줄(폰 · 웹 · 데스크톱). 자리(`role` 주 · 보조 · 시험)는 이름표뿐 — 권한은 같다.
 * `revoked_at`이 차면 그 기기 토큰(JWT `dev` 칸)은 받지 않는다(허브 쪽 폐기).
 * `naru_device_pairings`: 새 기기 코드 하나에 한 줄. 코드 · 확인 비밀은 해시만 남긴다.
 *
 * `naru_test_sessions`(phone-isolation, 2026-12-08): 시험 폰이 만든 세션(새 세션 · 갈래 · 일정 새 대화) 하나에 한 줄. 시험 폰은 이 세션과
 * 시험 프로젝트(naru-scratch)의 세션에만 쓴다(test-device.ts).
 *
 * Additive: 새 표 셋(migrations.ts).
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

/** 시험 폰이 만든 세션(phone-isolation). 지우지 않는다 — 세션 id는 다시 쓰이지 않는다. */
export const testSessionsDb = {
  add(sessionId: string, deviceId: string, at = new Date().toISOString()): void {
    getConnection().prepare('INSERT OR IGNORE INTO naru_test_sessions (session_id, device_id, created_at) VALUES (?, ?, ?)').run(sessionId, deviceId, at);
  },
  has(sessionId: string): boolean {
    return Boolean(getConnection().prepare('SELECT 1 FROM naru_test_sessions WHERE session_id = ?').get(sessionId));
  },
};
