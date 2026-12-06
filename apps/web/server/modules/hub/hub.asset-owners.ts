import type { RemoteComputer } from './hub.registry.js';

/**
 * naru (specs/file-transfer.md P3): which computer holds a given stored asset.
 *
 * Finding that out used to cost a HEAD to every computer in turn, each with an
 * eight-second timeout, before the real request — and once per photo, because
 * nothing was remembered. One sleeping computer delayed every image queued
 * behind it. The probes now run together and the answer is kept, so the common
 * case is a single relayed request with no probing at all.
 *
 * The probe itself is passed in, which keeps the network and the token exchange
 * out of this file and lets the policy be tested on its own.
 */

/** Long enough to cross a tailnet, short enough that a dead computer is not felt. */
export const PROBE_TIMEOUT_MS = 2000;
/** A stored asset does not move between computers; this only ages out the dead. */
export const OWNER_TTL_MS = 10 * 60 * 1000;
export const OWNER_MAX_ENTRIES = 500;

type OwnerEntry = { computerId: string; at: number };

// Insertion-ordered, so the oldest entry is the first key.
const owners = new Map<string, OwnerEntry>();

/** The computer last known to hold this asset, if that is still worth believing. */
export function rememberedOwner(
  asset: string,
  computers: RemoteComputer[],
  now: number = Date.now(),
): RemoteComputer | null {
  const entry = owners.get(asset);
  if (!entry) {
    return null;
  }
  if (now - entry.at > OWNER_TTL_MS) {
    owners.delete(asset);
    return null;
  }
  const computer = computers.find((candidate) => candidate.id === entry.computerId);
  if (!computer) {
    // It was removed from the hub; forget it rather than keep a dead pointer.
    owners.delete(asset);
    return null;
  }
  return computer;
}

export function rememberOwner(asset: string, computerId: string, now: number = Date.now()): void {
  // Re-insert so a hit moves to the back and the oldest stays at the front.
  owners.delete(asset);
  owners.set(asset, { computerId, at: now });
  while (owners.size > OWNER_MAX_ENTRIES) {
    const oldest = owners.keys().next();
    if (oldest.done) {
      break;
    }
    owners.delete(oldest.value);
  }
}

export function forgetAssetOwner(asset: string): void {
  owners.delete(asset);
}

/** Test seam: the map lives for the life of the process. */
export function forgetAssetOwners(): void {
  owners.clear();
}

/**
 * Asks every computer at once and resolves with the first that answers yes.
 * `Promise.any` ignores the ones that fail, so a computer that is off or slow
 * costs the timeout rather than the whole wait.
 */
export async function findAssetOwner(
  computers: RemoteComputer[],
  probe: (computer: RemoteComputer) => Promise<boolean>,
): Promise<RemoteComputer | null> {
  try {
    return await Promise.any(computers.map(async (computer) => {
      if (!(await probe(computer))) {
        throw new Error(`not here: ${computer.id}`);
      }
      return computer;
    }));
  } catch {
    // AggregateError: nobody has it.
    return null;
  }
}
