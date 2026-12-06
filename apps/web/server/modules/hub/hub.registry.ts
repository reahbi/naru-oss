import { appConfigDb } from '@/modules/database/index.js';

/**
 * naru (M7, specs/multi-machine.md §8): the other computers this hub (the Mac)
 * relays. Kept in app_config so the list survives restarts; each entry is the
 * other computer's tailnet origin (its own `tailscale serve`, https).
 */
export type RemoteComputer = { id: string; name: string; origin: string };

const KEY = 'naru_hub_computers';
/** Computers that only get Settings > Update from this hub: not merged into its lists, no relay, no notifications. */
const UPDATE_ONLY_KEY = 'naru_update_only_computers';

function read(key: string): RemoteComputer[] {
  try {
    const parsed = JSON.parse(appConfigDb.get(key) || '[]');
    return Array.isArray(parsed) ? parsed.filter((c) => c && typeof c.id === 'string' && typeof c.origin === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * naru (2026-12-01): told after either list is saved, so the screens refetch their
 * projects and the desktop app's computer button learns the computer just added
 * (only that one) without a reload — whether Settings, the AI's devices_add or the
 * hub script added it.
 */
let changeListener: ((change: { added: RemoteComputer[] }) => void) | null = null;
export function setRemoteComputersListener(listener: ((change: { added: RemoteComputer[] }) => void) | null): void {
  changeListener = listener;
}
/** `added`: the computers this save put on the list that were not on it before (removals add none). */
function changed(before: RemoteComputer[], after: RemoteComputer[]): void {
  const added = after.filter((computer) => !before.some((known) => known.id === computer.id));
  try {
    changeListener?.({ added });
  } catch (error) {
    console.warn('[naru] hub: computers listener failed:', (error as Error)?.message || error);
  }
}

export function listRemoteComputers(): RemoteComputer[] {
  return read(KEY);
}

export function saveRemoteComputers(computers: RemoteComputer[]): void {
  const before = read(KEY);
  appConfigDb.set(KEY, JSON.stringify(computers));
  changed(before, computers);
}

export function listUpdateOnlyComputers(): RemoteComputer[] {
  return read(UPDATE_ONLY_KEY);
}

export function saveUpdateOnlyComputers(computers: RemoteComputer[]): void {
  const before = read(UPDATE_ONLY_KEY);
  appConfigDb.set(UPDATE_ONLY_KEY, JSON.stringify(computers));
  changed(before, computers);
}

/** Every computer Settings > Update on this hub shows: the relayed ones, then the update-only ones. */
export function listUpdateComputers(): RemoteComputer[] {
  const relayed = listRemoteComputers();
  return [...relayed, ...listUpdateOnlyComputers().filter((c) => !relayed.some((r) => r.id === c.id))];
}

/** Only https tailnet names (`<host>.<tailnet>.ts.net`): the hub never relays anywhere else. */
export function normalizeRemoteOrigin(input: string): string | null {
  const raw = input.trim().replace(/\/+$/, '');
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'https:' || !/\.ts\.net$/i.test(url.hostname) || url.pathname !== '/' || url.search || url.username) return null;
    return url.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function findRemoteComputer(id: string): RemoteComputer | null {
  return listRemoteComputers().find((computer) => computer.id === id) ?? null;
}

type NameFetch = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * naru (one-list, 2026-12-01): a computer renamed on its own (Settings › Computer) is
 * renamed on the hub too, so every list and every app shows the new name. The hub only
 * took the name when the computer joined. Asks each listed computer who it is (no login)
 * and saves a list only when a name changed — that save tells the screens and apps.
 */
export async function refreshRemoteNames(fetchImpl: NameFetch = fetch): Promise<number> {
  let renamed = 0;
  const lists: Array<[() => RemoteComputer[], (computers: RemoteComputer[]) => void]> = [
    [listRemoteComputers, saveRemoteComputers],
    [listUpdateOnlyComputers, saveUpdateOnlyComputers],
  ];
  for (const [list, save] of lists) {
    const names = new Map<string, string>();
    await Promise.all(list().map(async (computer) => {
      try {
        const response = await fetchImpl(`${computer.origin}/api/computer`, { signal: AbortSignal.timeout(5000) });
        if (!response.ok) return;
        const body = (await response.json()) as { id?: unknown; name?: unknown };
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (body.id === computer.id && name && name !== computer.name) names.set(computer.id, name);
      } catch {
        // off or unreachable: keep the name it had
      }
    }));
    if (!names.size) continue;
    // Read again: the list may have changed while the computers answered.
    save(list().map((computer) => (names.has(computer.id) ? { ...computer, name: names.get(computer.id)! } : computer)));
    renamed += names.size;
  }
  return renamed;
}
