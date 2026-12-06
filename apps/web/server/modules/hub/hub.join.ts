import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { normalizeRemoteOrigin, type RemoteComputer } from './hub.registry.js';
import { RemoteTokenError, remoteToken, type FetchLike } from './hub.tokens.js';

/**
 * naru (naru-kit §6.5 ⑧): adding a computer to the hub — ask who it is, then
 * sign in to it with this hub's Tailscale identity. A failure says, in plain
 * Korean, which step to take on the other computer; the technical text stays
 * in `detail` (and `code` lets the screen pick its own wording).
 */
export type HubJoinFailure = 'bad-address' | 'unreachable' | 'not-opened' | 'not-naru' | 'identity-refused' | 'not-owner' | 'no-account' | 'failed';

export const HUB_JOIN_MESSAGES: Record<HubJoinFailure, string> = {
  'bad-address': tr('ko', 'hubJoin.bad-address'),
  unreachable: tr('ko', 'hubJoin.unreachable'),
  'not-opened': tr('ko', 'hubJoin.not-opened'),
  'not-naru': tr('ko', 'hubJoin.not-naru'),
  'identity-refused': tr('ko', 'hubJoin.identity-refused'),
  'not-owner': tr('ko', 'hubJoin.not-owner'),
  'no-account': tr('ko', 'hubJoin.no-account'),
  failed: tr('ko', 'hubJoin.failed'),
};

export function hubJoinMessage(code: HubJoinFailure, lang = resolveOwnerLanguage()): string {
  return tr(lang, `hubJoin.${code}`);
}

export class HubJoinError extends Error {
  constructor(readonly code: HubJoinFailure, readonly detail: string, readonly httpStatus = code === 'bad-address' ? 400 : 502) {
    super(hubJoinMessage(code));
    this.name = 'HubJoinError';
  }

  toJSON() {
    return { error: this.message, code: this.code, detail: this.detail };
  }
}

function describe(error: unknown): string {
  const err = error as { message?: string; cause?: { code?: string; message?: string } };
  const cause = err?.cause?.code || err?.cause?.message;
  return [err?.message || String(error), cause].filter(Boolean).join(' — ');
}

/** Who answers at the address, and this hub's login there. Throws HubJoinError. */
export async function joinRemoteComputer(address: string, { fetchImpl = fetch, timeoutMs = 10_000 }: { fetchImpl?: FetchLike; timeoutMs?: number } = {}): Promise<RemoteComputer> {
  const origin = normalizeRemoteOrigin(address);
  if (!origin) throw new HubJoinError('bad-address', `not a tailnet name: ${address.slice(0, 200)}`);

  let response: Response;
  try {
    response = await fetchImpl(`${origin}/api/computer`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new HubJoinError('unreachable', `${origin}: ${describe(error)}`);
  }
  const identity = await response.json().catch(() => null) as { id?: unknown; name?: unknown; error?: unknown } | null;
  // naru's access guard: the server is there but its NARU_TS_HOST is not this name yet.
  if (response.status === 403 && identity?.error === 'Forbidden') throw new HubJoinError('not-opened', `${origin}/api/computer → 403 Forbidden (Host not accepted)`);
  if (!response.ok || !identity || typeof identity.id !== 'string' || !identity.id) {
    throw new HubJoinError('not-naru', `${origin}/api/computer → ${response.status}${identity ? '' : ' (not JSON)'}`);
  }

  const computer: RemoteComputer = { id: identity.id, name: String(identity.name || new URL(origin).hostname.split('.')[0]), origin };
  try {
    await remoteToken(computer, { fresh: true, fetchImpl });
  } catch (error) {
    if (error instanceof RemoteTokenError) {
      const detail = error.message;
      if (error.status === 409 && error.code === 'AUTH_NOT_SET_UP') throw new HubJoinError('no-account', detail);
      if (error.status === 403 && error.code === 'TAILSCALE_IDENTITY_REFUSED') {
        throw new HubJoinError(/not an owner/i.test(error.reason ?? '') ? 'not-owner' : 'identity-refused', detail);
      }
      if (error.status === 403 && error.reason === 'Forbidden') throw new HubJoinError('not-opened', detail);
      throw new HubJoinError('failed', detail);
    }
    throw new HubJoinError('unreachable', `${origin}/api/auth/tailscale: ${describe(error)}`);
  }
  return computer;
}
