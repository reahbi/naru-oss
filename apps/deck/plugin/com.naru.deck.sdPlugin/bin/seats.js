'use strict';
// naru deck (M15, docs/specs/deck.md §5): which sessions sit on the 8 keys.
//
// Who gets a key, settings.order (§20.1, 2026-12-07):
//   recent (default) = latest finished first, left to right; working sessions after them.
//   urgent = 정할 것 (to decide) → 끝남·안 봄 (done, unseen) → 멈춤·예약 (stopped, scheduled) → 하는 중 (working) → 끝남·봄 (done, seen).
// 끝남·봄 stays only for `seenHours` after it ended. Where: with keepSeats, a session keeps its key while it stays in the
// top; a newcomer takes an empty key, or the key of the least urgent one it pushed out.
// More than fit: the last key becomes "+N" and knob 1 pages through the rest.

const KEYS = 8;
const PRIORITY = { wait: 0, new: 1, stop: 2, limit: 2, run: 3, seen: 4 };

/** Rows the deck may show at all (§5, §10 scope / seenHours). */
function eligible(rows, settings, now, localComputerId) {
  const seenMs = (settings?.seenHours ?? 3) * 60 * 60 * 1000;
  return rows.filter((row) => {
    if (!(row.state in PRIORITY)) return false;
    if (settings?.scope === 'local' && localComputerId && row.computerId !== localComputerId) return false;
    if (row.state === 'seen') return now - Date.parse(row.since) <= seenMs;
    return true;
  });
}

/** The order the keys follow (§20.1): 'recent' unless the settings say 'urgent'. */
const orderOf = (settings) => (settings?.order === 'urgent' ? 'urgent' : 'recent');

/**
 * order 'urgent': most urgent first (waiting ones: longest wait first; the rest: most recent first).
 * order 'recent': the latest finished turn first, whatever its state (a question also ends a turn);
 * working sessions after them, latest started first — the moment one ends it comes to the front.
 */
function rank(rows, order = 'urgent') {
  if (order === 'recent') {
    return [...rows].sort((a, b) => {
      const ra = a.state === 'run' ? 1 : 0;
      const rb = b.state === 'run' ? 1 : 0;
      if (ra !== rb) return ra - rb;
      return (Date.parse(b.since) || 0) - (Date.parse(a.since) || 0);
    });
  }
  return [...rows].sort((a, b) => {
    const p = PRIORITY[a.state] - PRIORITY[b.state];
    if (p !== 0) return p;
    const ta = Date.parse(a.since) || 0;
    const tb = Date.parse(b.since) || 0;
    return a.state === 'wait' ? ta - tb : tb - ta;
  });
}

const keyOf = (row) => `${row.computerId ?? ''}/${row.sessionId}`;

/**
 * @param {Array<string|null>} previous last seats (keys of rows), length `keys`
 * @param {object[]} ranked rows, most urgent first
 * @param {{ keepSeats?: boolean, page?: number, keys?: number }} opts
 * @returns {{ seats: Array<string|null>, more: number, pages: number, page: number }}
 *   seats[i] = row key or null (empty key); with `more` > 0 the last key is the "+N" key.
 */
function assignSeats(previous, ranked, { keepSeats = true, page = 0, keys = KEYS } = {}) {
  const total = Math.max(1, Math.floor(Number(keys) || KEYS));
  const prev = Array.isArray(previous) ? previous : [];
  const overflow = total > 1 && ranked.length > total;
  const capacity = overflow ? total - 1 : total;
  const pages = overflow ? Math.ceil(ranked.length / capacity) : 1;
  const pageIndex = Math.min(Math.max(page, 0), pages - 1);
  const seats = new Array(total).fill(null);
  if (pageIndex > 0 || !keepSeats) {
    // A later page (or no seat keeping) is simply the ranked order.
    ranked.slice(pageIndex * capacity, pageIndex * capacity + capacity).forEach((row, i) => { seats[i] = keyOf(row); });
  } else {
    const top = ranked.slice(0, capacity).map(keyOf);
    const wanted = new Set(top);
    prev.slice(0, capacity).forEach((key, i) => { if (key && wanted.has(key)) { seats[i] = key; wanted.delete(key); } });
    for (const key of top) {
      if (!wanted.has(key)) continue;
      const free = seats.findIndex((seat, i) => i < capacity && seat === null);
      if (free < 0) break;
      seats[free] = key;
      wanted.delete(key);
    }
  }
  const shown = seats.filter(Boolean).length;
  return { seats, more: overflow ? ranked.length - shown : 0, pages, page: pageIndex };
}

module.exports = { KEYS, PRIORITY, eligible, rank, orderOf, assignSeats, keyOf };
