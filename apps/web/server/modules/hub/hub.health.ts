import type { RemoteComputer } from './hub.registry.js';
import type { FetchLike } from './hub.tokens.js';

/**
 * naru: computers that did not answer a moment ago.
 *
 * Gathering a list (projects, status, work cards) asks every computer and waits
 * for all of them, so one switched-off computer made each of those requests sit
 * out the whole 10 s timeout — the phone refreshes three of them in a row and
 * took about a minute (2026-11-01: the MacBook Air was asleep).
 *
 * A computer that fails to answer is skipped for DOWN_MS instead. While it is
 * skipped, a cheap probe (at most one at a time, at most every PROBE_GAP_MS)
 * checks whether it is back, so it reappears on its own and nobody waits for it.
 * Any HTTP answer counts as back; only no answer (timeout, refused, no route)
 * counts as down.
 */
export const DOWN_MS = 60_000;
export const PROBE_GAP_MS = 10_000;
export const PROBE_TIMEOUT_MS = 5_000;

const downUntil = new Map<string, number>();
const probedAt = new Map<string, number>();
const probing = new Set<string>();

export function isDown(computerId: string, now = Date.now()): boolean {
  return (downUntil.get(computerId) ?? 0) > now;
}

export function markDown(computerId: string, now = Date.now()): void {
  downUntil.set(computerId, now + DOWN_MS);
}

export function markUp(computerId: string): void {
  downUntil.delete(computerId);
}

/** The computers worth waiting for right now; the skipped ones get a background probe. */
export function answering(computers: RemoteComputer[], fetchImpl: FetchLike = fetch, now = Date.now()): RemoteComputer[] {
  return computers.filter((computer) => {
    if (!isDown(computer.id, now)) return true;
    probe(computer, fetchImpl, now);
    return false;
  });
}

function probe(computer: RemoteComputer, fetchImpl: FetchLike, now: number): void {
  if (probing.has(computer.id) || now - (probedAt.get(computer.id) ?? 0) < PROBE_GAP_MS) return;
  probing.add(computer.id);
  probedAt.set(computer.id, now);
  void fetchImpl(`${computer.origin}/api/auth/status`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
    .then(() => markUp(computer.id), () => markDown(computer.id))
    .finally(() => probing.delete(computer.id));
}

/** Tests only. */
export function resetHubHealth(): void {
  downUntil.clear();
  probedAt.clear();
  probing.clear();
}
