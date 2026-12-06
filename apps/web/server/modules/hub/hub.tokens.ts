import { listRemoteComputers, normalizeRemoteOrigin, type RemoteComputer } from './hub.registry.js';

/**
 * naru (one-settings): the header the hub sends when it signs in to another
 * computer, so that computer knows where to keep the user's settings
 * (user/preferences.sync.ts learns it).
 */
export function hubIntroductionHeaders(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const origin = env.NARU_TS_HOST ? normalizeRemoteOrigin(env.NARU_TS_HOST) : null;
  return origin && listRemoteComputers().length > 0 ? { 'X-Naru-Hub-Origin': origin } : {};
}

/**
 * naru (M7): the hub's login on each other computer. The Mac server calls the
 * other computer's `POST /api/auth/tailscale` through its `tailscale serve` (no
 * Origin header, like the desktop app's main process); serve stamps the Mac's
 * owner identity on it and the other server answers with its own JWT. The token
 * stays on the hub, in memory, and is swapped into every relayed request.
 */
const tokens = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export async function exchangeRemoteToken(computer: RemoteComputer, fetchImpl: FetchLike = fetch, timeoutMs = 15_000): Promise<string> {
  const response = await fetchImpl(`${computer.origin}/api/auth/tailscale`, {
    method: 'POST',
    // naru (one-settings): the hub says where it is, so the other computer can keep its settings there.
    headers: { 'Content-Type': 'application/json', ...hubIntroductionHeaders() },
    body: '{}',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const payload = await response.json().catch(() => ({})) as { token?: string; error?: string | { code?: string; message?: string } };
  if (!response.ok || !payload.token) {
    // The other server answers `error: { code, message }` (tailscale-auth.routes.ts); older ones a string.
    const error = typeof payload.error === 'object' && payload.error ? payload.error : { message: payload.error };
    throw new RemoteTokenError(computer.name, response.status, error.code ?? null, error.message ?? null);
  }
  return payload.token;
}

/** The other computer answered the identity exchange, and said no. */
export class RemoteTokenError extends Error {
  constructor(readonly computerName: string, readonly status: number, readonly code: string | null, readonly reason: string | null) {
    super(`identity exchange with ${computerName} failed (${status}${code ? ` ${code}` : ''}${reason ? `: ${reason}` : ''})`);
    this.name = 'RemoteTokenError';
  }
}

export async function remoteToken(computer: RemoteComputer, { fresh = false, fetchImpl, timeoutMs }: { fresh?: boolean; fetchImpl?: FetchLike; timeoutMs?: number } = {}): Promise<string> {
  if (!fresh && tokens.has(computer.id)) return tokens.get(computer.id) as string;
  if (!inflight.has(computer.id)) {
    inflight.set(computer.id, exchangeRemoteToken(computer, fetchImpl, timeoutMs).then((token) => {
      tokens.set(computer.id, token);
      return token;
    }).finally(() => inflight.delete(computer.id)));
  }
  return inflight.get(computer.id) as Promise<string>;
}

/** A refreshed token the other server handed back (`X-Refreshed-Token`). */
export function rememberRemoteToken(computerId: string, token: string | null | undefined) {
  if (token) tokens.set(computerId, token);
}

export function forgetRemoteToken(computerId: string) {
  tokens.delete(computerId);
}
