import crypto from 'node:crypto';
import os from 'node:os';

/**
 * naru (M3, docs/specs/multi-machine.md §3): who this computer is, for the
 * desktop app's computer rail and for adding a computer by its ts.net name.
 */
export type ComputerInfo = {
  id: string;
  name: string;
  icon: string;
  platform: NodeJS.Platform;
  version: string;
  /** This computer's MagicDNS name (NARU_TS_HOST), so the desktop app can open it over tailscale serve. */
  tsHost: string | null;
  /** Syllables set by right-clicking a computer on the desktop rail, by computer name. Kept on the hub for every app. */
  seals: Record<string, string>;
};

export type ComputerConfigStore = {
  get(key: string): string | null | undefined;
  set(key: string, value: string): void;
};

const ID_KEY = 'naru_computer_id';
const NAME_KEY = 'naru_computer_name';
const ICON_KEY = 'naru_computer_icon';
const SEALS_KEY = 'naru_computer_seals';

function readSeals(store: ComputerConfigStore): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(store.get(SEALS_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed as Record<string, string> : {};
  } catch {
    return {};
  }
}

const isOneCharacter = (text: string) => [...new Intl.Segmenter().segment(text)].length === 1;

export function defaultIconFor(platform: NodeJS.Platform): string {
  return platform === 'darwin' ? 'apple' : platform === 'win32' ? 'monitor' : 'server';
}

export function readComputerInfo(store: ComputerConfigStore, version: string, platform: NodeJS.Platform = process.platform): ComputerInfo {
  let id = store.get(ID_KEY);
  if (!id) {
    id = crypto.randomUUID();
    store.set(ID_KEY, id);
  }
  return {
    id,
    name: store.get(NAME_KEY) || os.hostname().replace(/\.local$/i, ''),
    icon: store.get(ICON_KEY) || defaultIconFor(platform),
    platform,
    version,
    tsHost: (process.env.NARU_TS_HOST || '').trim().replace(/\.$/, '') || null,
    seals: readSeals(store),
  };
}

export function updateComputerInfo(store: ComputerConfigStore, patch: { name?: unknown; icon?: unknown; seal?: unknown }): void {
  if (typeof patch.name === 'string' && patch.name.trim()) {
    store.set(NAME_KEY, patch.name.trim().slice(0, 60));
  }
  if (typeof patch.icon === 'string' && patch.icon.trim()) {
    store.set(ICON_KEY, patch.icon.trim().slice(0, 40));
  }
  const { computer, value } = (patch.seal ?? {}) as { computer?: unknown; value?: unknown };
  if (typeof computer === 'string' && computer && typeof value === 'string') {
    const seal = value.trim();
    if (seal && !isOneCharacter(seal)) return;
    const seals = { ...readSeals(store), [computer]: seal };
    if (!seal) delete seals[computer];
    store.set(SEALS_KEY, JSON.stringify(seals));
  }
}
