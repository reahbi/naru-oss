'use strict';
// naru deck (docs/specs/deck-universal.md §4, D2):
// Four finished-work summary modes across all device form factors + 400 ms misclick guard.

const SUMMARY_MODES = new Set(['physical-strip', 'virtual-strip', 'infobar-overlay', 'full-overlay']);
/** Misclick guard after an overlay opens or closes (Fable review: 300–500 ms). */
const OVERLAY_GUARD_MS = 400;

/**
 * Picks the active summary mode for a device geometry and settings.
 * Prevents assigning 'physical-strip' to a device without a wide touch strip.
 */
function resolveSummaryMode(geometry, settings) {
  const wanted = settings?.summaryMode;
  const fallback = geometry?.defaultSummaryMode || 'physical-strip';
  if (!SUMMARY_MODES.has(wanted)) return fallback;
  if (wanted === 'physical-strip' && geometry?.strip?.kind !== 'wide-touch') return fallback;
  if (wanted === 'infobar-overlay' && geometry?.strip?.kind !== 'infobar') return fallback;
  if (wanted === 'virtual-strip' && (geometry?.grid?.rows || 0) < 3) return fallback;
  return wanted;
}

/**
 * In 'virtual-strip' mode on devices with >= 3 rows (MK.2 5x3, XL 8x4, HSV293, Ulanzi D200),
 * reserves the leftmost 3–5 keys of the bottom row as the virtual summary strip and leaves
 * the remaining keys as regular session seats — no profile edit or restart required.
 *
 * @param {Map<string, { col: number, row: number }>} allSeatCoords
 * @param {object} geometry
 * @param {string} summaryMode
 * @returns {{ seatCoords: Map<string, { col: number, row: number }>, virtualStrip: Array<{ context: string, col: number, row: number }> }}
 */
function splitVirtualStripCoords(allSeatCoords, geometry, summaryMode) {
  if (summaryMode !== 'virtual-strip') {
    return { seatCoords: new Map(allSeatCoords), virtualStrip: [] };
  }
  const rows = Number(geometry?.grid?.rows) || 0;
  if (rows < 3) {
    return { seatCoords: new Map(allSeatCoords), virtualStrip: [] };
  }
  const bottomRow = rows - 1;
  const bottomKeys = [];
  for (const [context, pos] of allSeatCoords) {
    if (pos.row === bottomRow) bottomKeys.push({ context, col: pos.col, row: pos.row });
  }
  bottomKeys.sort((a, b) => a.col - b.col);
  if (bottomKeys.length < 3) {
    return { seatCoords: new Map(allSeatCoords), virtualStrip: [] };
  }
  const take = Math.min(5, bottomKeys.length);
  const virtualStrip = bottomKeys.slice(0, take);
  const takenSet = new Set(virtualStrip.map((v) => v.context));
  const seatCoords = new Map();
  for (const [context, pos] of allSeatCoords) {
    if (!takenSet.has(context)) seatCoords.set(context, pos);
  }
  return { seatCoords, virtualStrip };
}

/**
 * Builds the key-by-key layout for full-screen temporary overlays ('full-overlay' and
 * 'infobar-overlay' detail view).
 *
 * Safety invariant (deck-universal §4 Mode D):
 * - When `userPicked` is false (auto-opened on finished/question notification),
 *   destructive actions ('hide', 'archive') are NEVER placed on any key.
 * - Destructive actions appear ONLY when the user explicitly pressed a session key.
 *
 * @param {object} stripView - model.view().strip
 * @param {{ summaryMode: string, slotCount: number, userPicked: boolean }} opts
 * @returns {{ active: boolean, kind: 'auto' | 'detail' | null, row: object | null, slots: Array<{ role: string, row: object | null }> }}
 */
function overlayPlan(stripView, { summaryMode = 'physical-strip', slotCount = 6, userPicked = false } = {}) {
  const none = { active: false, kind: null, row: null, slots: [] };
  if (!stripView || !stripView.row) return none;
  const isDetail = stripView.kind === 'detail' && userPicked;
  const isAutoBanner = summaryMode === 'full-overlay' && stripView.kind === 'banner';

  if (summaryMode !== 'full-overlay' && summaryMode !== 'infobar-overlay') return none;
  if (!isDetail && !isAutoBanner) return none;

  const row = stripView.row;
  const count = Math.max(4, Math.floor(Number(slotCount) || 6));
  const roles = [];

  if (isDetail) {
    // User explicitly picked a session: status/title + summary + hide + archive + close + open
    if (count >= 6) {
      roles.push('statusTitle', 'summary1', 'hide', 'archive', 'close', 'open');
      while (roles.length < count) roles.splice(2, 0, 'summary2');
    } else if (count === 5) {
      roles.push('statusTitle', 'hide', 'archive', 'close', 'open');
    } else {
      roles.push('statusTitle', 'summary1', 'close', 'open');
    }
    return { active: true, kind: 'detail', row, slots: roles.map((role) => ({ role, row })) };
  }

  // Auto notification overlay: NEVER includes 'hide' or 'archive'
  if (count >= 6) {
    roles.push('status', 'title', 'close', 'summary1', 'summary2', 'open');
    while (roles.length < count) roles.splice(5, 0, 'blank');
  } else if (count === 5) {
    roles.push('statusTitle', 'summary1', 'summary2', 'close', 'open');
  } else {
    roles.push('statusTitle', 'summary1', 'close', 'open');
  }
  return { active: true, kind: 'auto', row, slots: roles.map((role) => ({ role, row })) };
}

module.exports = {
  SUMMARY_MODES,
  OVERLAY_GUARD_MS,
  resolveSummaryMode,
  splitVirtualStripCoords,
  overlayPlan,
};
