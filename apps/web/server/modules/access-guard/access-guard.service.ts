import type { IncomingHttpHeaders } from 'node:http';

/**
 * naru: Host/Origin allow-list applied to every HTTP and WebSocket request.
 *
 * The server only listens on 127.0.0.1 and is reached from other devices through
 * `tailscale serve`, so the Host header tells us which name the browser used.
 * Anything other than loopback or this machine's own ts.net name is a DNS
 * rebinding attempt; any Origin other than our own is another web page.
 * See docs/PLAN.md §8 and docs/specs/multi-machine.md §5.
 */
export type AccessPolicyOptions = {
  serverPort: number | string;
  vitePort?: number | string | null;
  /** This machine's MagicDNS name, e.g. `mac.tailnet.ts.net` (env NARU_TS_HOST). */
  tsHost?: string | null;
};

export type AccessDecision =
  | { allowed: true }
  | { allowed: false; reason: string };

const LOOPBACK_NAMES = ['localhost', '127.0.0.1'];

export function normalizeTsHost(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
    .replace(/\.$/, '');
  return normalized.length > 0 ? normalized : null;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function createAccessPolicy(options: AccessPolicyOptions) {
  const ports = [options.serverPort, options.vitePort]
    .filter((port) => port !== undefined && port !== null && String(port).length > 0)
    .map((port) => String(port));
  const tsHost = normalizeTsHost(options.tsHost);

  const loopbackHosts = new Set<string>();
  const loopbackOrigins = new Set<string>();
  for (const port of ports) {
    for (const name of LOOPBACK_NAMES) {
      loopbackHosts.add(`${name}:${port}`);
      loopbackOrigins.add(`http://${name}:${port}`);
    }
  }
  const tsOrigin = tsHost ? `https://${tsHost}` : null;

  /** Origins that may receive CORS headers (every origin the guard can let through). */
  const allowedOrigins = [...loopbackOrigins, ...(tsOrigin ? [tsOrigin] : [])];

  function check(headers: IncomingHttpHeaders): AccessDecision {
    const host = firstHeader(headers.host)?.trim().toLowerCase();
    if (!host) {
      return { allowed: false, reason: 'missing Host' };
    }

    const isLoopbackHost = loopbackHosts.has(host);
    const isTsHost = tsHost !== null && host === tsHost;
    if (!isLoopbackHost && !isTsHost) {
      return { allowed: false, reason: `Host not allowed: ${host}` };
    }

    const origin = firstHeader(headers.origin)?.trim().toLowerCase();
    // Non-browser clients (curl, Electron main process) send no Origin.
    if (origin === undefined || origin === '') {
      return { allowed: true };
    }
    if (origin === 'null') {
      return { allowed: false, reason: 'Origin null' };
    }
    // A localhost page may only call the server through a localhost Host, so a
    // page on another device's localhost cannot reach the ts.net API.
    if (isLoopbackHost && loopbackOrigins.has(origin)) {
      return { allowed: true };
    }
    if (isTsHost && origin === tsOrigin) {
      return { allowed: true };
    }
    return { allowed: false, reason: `Origin not allowed: ${origin}` };
  }

  return { check, allowedOrigins, tsHost };
}

export type AccessPolicy = ReturnType<typeof createAccessPolicy>;
