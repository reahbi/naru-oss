/**
 * naru (M17): width bounds, ratio persistence, and split-percentage math for the
 * chat ↔ side-view divider. Keeping ratios in localStorage alongside the server's
 * pixel width keeps the chosen split proportion stable when the window resizes or
 * moves between monitors, while staying 100% compatible with existing server views.
 */

export const SIDE_MIN_WIDTH = 280;
export const SIDE_ABSOLUTE_MIN_WIDTH = 220;
export const CHAT_MIN_WIDTH = 260;
export const SIDE_DEFAULT_WIDTH = 500;
/** With no width or ratio saved yet, the side view takes this share of the workspace. */
export const SIDE_DEFAULT_SHARE = 0.45;
/** One-click wide toggle share. */
export const SIDE_WIDE_SHARE = 0.68;

const RATIO_STORAGE_KEY = 'naru.sideView.ratios';
const MAX_STORED_RATIOS = 100;

export function sideWidthBounds(sharedWidth: number | null): { min: number; max: number } {
  if (!sharedWidth || !Number.isFinite(sharedWidth) || sharedWidth <= 0) {
    return { min: SIDE_MIN_WIDTH, max: 4000 };
  }
  const chatFloor = Math.min(CHAT_MIN_WIDTH, Math.max(200, Math.floor(sharedWidth * 0.3)));
  const min = Math.min(SIDE_MIN_WIDTH, Math.max(SIDE_ABSOLUTE_MIN_WIDTH, Math.floor(sharedWidth * 0.35)));
  const max = Math.max(min, Math.floor(sharedWidth - chatFloor));
  return { min, max };
}

export function clampSideWidth(value: number, sharedWidth: number | null): number {
  const { min, max } = sideWidthBounds(sharedWidth);
  return Math.round(Math.max(min, Math.min(max, value)));
}

export function computeSideRatio(width: number, sharedWidth: number | null): number | null {
  if (!sharedWidth || !Number.isFinite(sharedWidth) || sharedWidth <= 0) return null;
  if (!Number.isFinite(width) || width <= 0) return null;
  const raw = width / sharedWidth;
  return Math.round(Math.max(0.15, Math.min(0.85, raw)) * 1000) / 1000;
}

export function resolveSideWidth(args: {
  sharedWidth: number | null;
  dragWidth: number | null;
  wide: boolean;
  savedRatio: number | null;
  savedWidth: number | null;
}): number {
  const { sharedWidth, dragWidth, wide, savedRatio, savedWidth } = args;
  let wanted: number;
  if (dragWidth !== null) {
    wanted = dragWidth;
  } else if (wide && sharedWidth) {
    wanted = Math.round(sharedWidth * SIDE_WIDE_SHARE);
  } else if (savedRatio !== null && sharedWidth) {
    wanted = Math.round(sharedWidth * savedRatio);
  } else if (savedWidth !== null) {
    wanted = savedWidth;
  } else if (sharedWidth) {
    wanted = Math.round(sharedWidth * SIDE_DEFAULT_SHARE);
  } else {
    wanted = SIDE_DEFAULT_WIDTH;
  }
  return clampSideWidth(wanted, sharedWidth);
}

export function splitPercents(width: number, sharedWidth: number | null): { chat: number; side: number } | null {
  if (!sharedWidth || !Number.isFinite(sharedWidth) || sharedWidth <= 0) return null;
  const side = Math.max(1, Math.min(99, Math.round((width / sharedWidth) * 100)));
  return { chat: 100 - side, side };
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readAllRatios(storage: Pick<Storage, 'getItem'> | null): Record<string, number> {
  try {
    const parsed = JSON.parse(storage?.getItem(RATIO_STORAGE_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0.1 && v <= 0.9) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function readSideRatio(sessionId: string, storage: Pick<Storage, 'getItem'> | null = safeStorage()): number | null {
  if (!sessionId) return null;
  const map = readAllRatios(storage);
  return Object.prototype.hasOwnProperty.call(map, sessionId) ? map[sessionId] : null;
}

export function writeSideRatio(
  sessionId: string,
  ratio: number | null,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage(),
): void {
  if (!sessionId || !storage) return;
  const map = readAllRatios(storage);
  delete map[sessionId];
  if (ratio !== null && Number.isFinite(ratio)) {
    map[sessionId] = Math.round(Math.max(0.15, Math.min(0.85, ratio)) * 1000) / 1000;
  }
  const keys = Object.keys(map);
  if (keys.length > MAX_STORED_RATIOS) {
    for (const oldKey of keys.slice(0, keys.length - MAX_STORED_RATIOS)) delete map[oldKey];
  }
  try {
    storage.setItem(RATIO_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Best-effort local preference; server width remains as fallback.
  }
}
