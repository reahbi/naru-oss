import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

/**
 * naru (2026-12-04): optional local password lock policy.
 *
 * A fresh install starts with no password on localhost (`mode: 'none'`).
 * Existing installs that already have a real password keep `mode: 'manual'`
 * until the user changes it in Settings > Security, so upgrades never weaken
 * existing protection.
 */
export type LockMode = 'none' | 'on_open' | 'on_boot' | 'idle' | 'manual';
export type IdleMinutes = 15 | 30 | 60;

export type LockPolicy = {
  mode: LockMode;
  idleMinutes: IdleMinutes;
  allowTailscaleBypass: boolean;
  hasPassword: boolean;
};

/** Stored in `users.password_hash` when local lock is off; bcrypt.compare always returns false. */
export const NO_PASSWORD_HASH = '!naru-no-password!';
export const LOCK_POLICY_CONFIG_KEY = 'naru_lock_policy';

/** Fresh on every server start, used by `on_boot` lock mode to require one unlock per boot. */
export const SERVER_BOOT_ID = crypto.randomUUID();

const VALID_MODES = new Set<LockMode>(['none', 'on_open', 'on_boot', 'idle', 'manual']);
const VALID_IDLE_MINUTES = new Set<IdleMinutes>([15, 30, 60]);

const PROXY_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-forwarded-host',
  'forwarded',
  'tailscale-user-login',
  'tailscale-funnel-request',
] as const;

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/i;
const LOOPBACK_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

/**
 * True only when the HTTP request came directly from this computer's loopback
 * interface — never through tailscale serve, a reverse proxy, or another site.
 */
export function isDirectLocalhostRequest(headers?: IncomingHttpHeaders): boolean {
  if (!headers) {
    return false;
  }
  const host = firstHeader(headers.host)?.trim();
  if (!host || !LOOPBACK_HOST.test(host)) {
    return false;
  }
  for (const name of PROXY_HEADERS) {
    const val = firstHeader(headers[name]);
    if (val !== undefined && val.trim() !== '') {
      return false;
    }
  }
  const origin = firstHeader(headers.origin)?.trim();
  if (origin !== undefined && origin !== '') {
    if (origin === 'null' || !LOOPBACK_ORIGIN.test(origin)) {
      return false;
    }
  }
  return true;
}

export function isLockMode(value: unknown): value is LockMode {
  return typeof value === 'string' && VALID_MODES.has(value as LockMode);
}

export function normalizeIdleMinutes(value: unknown): IdleMinutes {
  const num = Number(value);
  return VALID_IDLE_MINUTES.has(num as IdleMinutes) ? (num as IdleMinutes) : 30;
}

export function hasRealPasswordHash(hash: string | null | undefined): boolean {
  return Boolean(hash && hash !== NO_PASSWORD_HASH);
}

export function readLockPolicy(
  rawConfig: string | null | undefined,
  firstUserPasswordHash: string | null | undefined,
): LockPolicy {
  const realPassword = hasRealPasswordHash(firstUserPasswordHash);

  if (!rawConfig) {
    // Existing installs with a user + password keep password protection on upgrade.
    if (realPassword) {
      return {
        mode: 'manual',
        idleMinutes: 30,
        allowTailscaleBypass: true,
        hasPassword: true,
      };
    }
    return {
      mode: 'none',
      idleMinutes: 30,
      allowTailscaleBypass: true,
      hasPassword: false,
    };
  }

  try {
    const parsed = JSON.parse(rawConfig) as Partial<LockPolicy>;
    const parsedMode = isLockMode(parsed.mode) ? parsed.mode : (realPassword ? 'manual' : 'none');
    const mode: LockMode = realPassword ? (parsedMode === 'none' ? 'manual' : parsedMode) : 'none';
    return {
      mode,
      idleMinutes: normalizeIdleMinutes(parsed.idleMinutes),
      allowTailscaleBypass: parsed.allowTailscaleBypass !== false,
      hasPassword: realPassword,
    };
  } catch {
    return {
      mode: realPassword ? 'manual' : 'none',
      idleMinutes: 30,
      allowTailscaleBypass: true,
      hasPassword: realPassword,
    };
  }
}

export function serializeLockPolicy(policy: LockPolicy): string {
  return JSON.stringify({
    mode: policy.mode,
    idleMinutes: policy.idleMinutes,
    allowTailscaleBypass: policy.allowTailscaleBypass,
  });
}
