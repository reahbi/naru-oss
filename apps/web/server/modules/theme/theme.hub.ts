/**
 * naru (docs/specs/theming.md, P1): the theme copy's link to the hub — the same
 * address and login a computer already uses for the shared preferences
 * (user/preferences.sync.ts). Kept apart from theme.sync.ts so its tests need no database.
 */
import { forgetRemoteToken, rememberRemoteToken, remoteToken } from '@/modules/hub/index.js';
import type { RemoteComputer } from '@/modules/hub/index.js';
import { hubOrigin } from '@/modules/user/index.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';

import { themesDir } from './theme.packs.js';
import { createThemeMirror } from './theme.sync.js';
import type { HubCall } from './theme.sync.js';

const HUB_TIMEOUT_MS = 20 * 1000;

/** A GET to the hub's /api/theme, or null when this computer is the hub. */
export function hubThemeCall(): HubCall | null {
  const origin = hubOrigin();
  if (!origin) return null;
  const hub: RemoteComputer = { id: `naru-hub:${origin}`, name: 'hub', origin };
  return async (pathAndQuery) => {
    const send = async (fresh: boolean) => {
      const token = await remoteToken(hub, { fresh });
      return fetch(`${origin}/api/theme${pathAndQuery}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(HUB_TIMEOUT_MS) });
    };
    let response = await send(false);
    if (response.status === 401) {
      forgetRemoteToken(hub.id);
      response = await send(true);
    }
    rememberRemoteToken(hub.id, response.headers.get('x-refreshed-token'));
    return response;
  };
}

export const themeMirror = createThemeMirror({ dir: () => themesDir(), hub: hubThemeCall });

/**
 * Not the hub: pass a board request (/drafts…, /generation) to the hub as it is
 * and answer with its reply (§3.7: drafts live on the hub). False on the hub.
 * When the hub does not answer, the board says so instead of opening a local draft.
 */
export async function forwardToHub(request: import('express').Request, response: import('express').Response): Promise<boolean> {
  const origin = hubOrigin();
  if (!origin) return false;
  const hub: RemoteComputer = { id: `naru-hub:${origin}`, name: 'hub', origin };
  const pathAndQuery = request.originalUrl.replace(/^\/api\/theme/, '');
  const hasBody = !['GET', 'HEAD'].includes(request.method);
  const send = async (fresh: boolean) => fetch(`${origin}/api/theme${pathAndQuery}`, {
    method: request.method,
    headers: { Authorization: `Bearer ${await remoteToken(hub, { fresh })}`, ...(hasBody ? { 'Content-Type': 'application/json' } : {}) },
    body: hasBody ? JSON.stringify(request.body ?? {}) : undefined,
    signal: AbortSignal.timeout(120 * 1000),
  });
  try {
    let answer = await send(false);
    if (answer.status === 401) {
      forgetRemoteToken(hub.id);
      answer = await send(true);
    }
    rememberRemoteToken(hub.id, answer.headers.get('x-refreshed-token'));
    response.status(answer.status);
    const type = answer.headers.get('content-type');
    if (type) response.type(type);
    response.send(Buffer.from(await answer.arrayBuffer()));
  } catch {
    response.status(503).json({ error: tr(resolveOwnerLanguage(), 'theme.hubOffline'), hubOffline: true });
  }
  return true;
}
