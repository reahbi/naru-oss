import type { IncomingHttpHeaders } from 'node:http';
import net from 'node:net';

import { normalizeTsHost } from '@/modules/access-guard/index.js';

/**
 * naru (M3, docs/specs/multi-machine.md §5): trade the Tailscale identity that
 * `tailscale serve` stamps on a request for this computer's JWT. Every check
 * must pass:
 *  1. Host is this computer's ts.net name (never localhost);
 *  2. X-Forwarded-Proto is https (serve sets it);
 *  3. Origin is absent or this computer's own https origin;
 *  4. Tailscale-User-Login exactly matches an owner login (serve rewrites the
 *     Tailscale-* headers, so this is the one trusted input; empty or RFC 2047
 *     encoded values are refused, as is a missing header — funnel and tagged
 *     devices carry none);
 *  5. no Tailscale-Funnel-Request header;
 *  6. X-Forwarded-For, when present, is a tailnet address.
 * Host and Origin only stop misuse through a browser (rebinding, other sites).
 */
export type TailscaleIdentityPolicy = {
  tsHost: string | null | undefined;
  owners: string[];
};

export type TailscaleIdentityDecision =
  | { ok: true; login: string }
  | { ok: false; reason: string };

function header(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  return (Array.isArray(value) ? value[0] : value)?.trim();
}

const CGNAT = { base: (100 << 24) | (64 << 16), mask: 0xffc00000 }; // 100.64.0.0/10

function isTailnetAddress(address: string): boolean {
  const ip = address.replace(/^::ffff:/i, '');
  if (net.isIPv4(ip)) {
    const value = ip.split('.').reduce((acc, part) => ((acc << 8) | Number(part)) >>> 0, 0);
    return ((value & CGNAT.mask) >>> 0) === (CGNAT.base >>> 0);
  }
  if (net.isIPv6(ip)) {
    return ip.toLowerCase().startsWith('fd7a:115c:a1e0:');
  }
  return false;
}

export function parseOwnerLogins(value: string | null | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

export function checkTailscaleIdentity(headers: IncomingHttpHeaders, policy: TailscaleIdentityPolicy): TailscaleIdentityDecision {
  const tsHost = normalizeTsHost(policy.tsHost);
  if (!tsHost) {
    return { ok: false, reason: 'this computer has no ts.net name configured (NARU_TS_HOST)' };
  }
  if (policy.owners.length === 0) {
    return { ok: false, reason: 'no owner logins configured (NARU_OWNER_LOGINS)' };
  }
  const host = header(headers, 'host')?.toLowerCase();
  if (host !== tsHost) {
    return { ok: false, reason: `Host is not ${tsHost}` };
  }
  if (header(headers, 'x-forwarded-proto')?.toLowerCase() !== 'https') {
    return { ok: false, reason: 'not forwarded by tailscale serve over https' };
  }
  const origin = header(headers, 'origin')?.toLowerCase();
  if (origin !== undefined && origin !== '' && origin !== `https://${tsHost}`) {
    return { ok: false, reason: 'Origin is another site' };
  }
  if (header(headers, 'tailscale-funnel-request') !== undefined) {
    return { ok: false, reason: 'funnel requests are refused' };
  }
  const forwardedFor = header(headers, 'x-forwarded-for');
  if (forwardedFor) {
    const first = forwardedFor.split(',')[0].trim();
    if (!isTailnetAddress(first)) {
      return { ok: false, reason: 'X-Forwarded-For is not a tailnet address' };
    }
  }
  const login = header(headers, 'tailscale-user-login');
  if (!login) {
    return { ok: false, reason: 'no Tailscale identity on the request' };
  }
  if (login.startsWith('=?')) {
    return { ok: false, reason: 'encoded identity values are refused' };
  }
  if (!policy.owners.includes(login.toLowerCase())) {
    return { ok: false, reason: 'not an owner of this computer' };
  }
  return { ok: true, login };
}
