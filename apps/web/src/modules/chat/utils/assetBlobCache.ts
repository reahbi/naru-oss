/**
 * naru (specs/file-transfer.md P0): one object URL per asset, shared by every
 * card that shows it.
 *
 * Chat assets can only be read with the auth header, so a bare <img src> cannot
 * load them — they are fetched as blobs and shown through object URLs. Without
 * this cache every mount started its own download, so scrolling back through a
 * session, switching tabs or reopening it pulled each image over the network
 * again. That is the most expensive thing the phone does on a mobile
 * connection, and the bytes never change: a stored asset name is unique per
 * upload.
 *
 * Entries are keyed by whatever identifies the bytes (the stored asset name, or
 * project + workspace path), kept in insertion order, and revoked only when
 * they are evicted — never on unmount.
 */

const MAX_ENTRIES = 24;
const MAX_BYTES = 64 * 1024 * 1024;

type CacheEntry = { url: string; size: number };

// Insertion order is the LRU order: a hit re-inserts the entry at the end.
const entries = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<string>>();
let cachedBytes = 0;

function dropEntry(key: string): void {
  const entry = entries.get(key);
  if (!entry) {
    return;
  }
  entries.delete(key);
  cachedBytes -= entry.size;
  URL.revokeObjectURL(entry.url);
}

function evictOverflow(): void {
  for (const key of entries.keys()) {
    if (entries.size <= MAX_ENTRIES && cachedBytes <= MAX_BYTES) {
      return;
    }
    dropEntry(key);
  }
}

/**
 * Returns the object URL for one asset, fetching it once. Callers that race for
 * the same key share the single request, and the URL stays valid until the
 * entry is evicted, so a component may keep it across renders but must not
 * revoke it.
 */
export async function loadCachedBlobUrl(key: string, loadBlob: () => Promise<Blob>): Promise<string> {
  const cached = entries.get(key);
  if (cached) {
    entries.delete(key);
    entries.set(key, cached);
    return cached.url;
  }

  const pending = inFlight.get(key);
  if (pending) {
    return pending;
  }

  const request = (async () => {
    const blob = await loadBlob();
    const url = URL.createObjectURL(blob);
    entries.set(key, { url, size: blob.size });
    cachedBytes += blob.size;
    evictOverflow();
    return url;
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, request);
  return request;
}

/** Drops one asset (a 404 after the retention sweep, or a failed read). */
export function forgetCachedBlobUrl(key: string): void {
  dropEntry(key);
}

/** Test seam: empties the cache between cases. */
export function clearCachedBlobUrls(): void {
  for (const key of [...entries.keys()]) {
    dropEntry(key);
  }
  inFlight.clear();
}
