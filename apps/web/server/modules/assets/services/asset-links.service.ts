import crypto from 'node:crypto';

import { appConfigDb } from '@/modules/database/index.js';

/**
 * naru (specs/file-transfer.md P2, decision §7 (c)): short-lived signed links
 * for downloading one stored asset.
 *
 * The chat fetches assets with an Authorization header and turns them into blob
 * URLs, which means a 100MB file is assembled in browser memory before the user
 * can save it — the thing most likely to fail on a phone. A signed URL can go
 * straight into a download attribute or a new tab, so the browser streams it to
 * disk itself, with its own progress and its own resume.
 *
 * The link stands in for the session cookie for a few minutes, so it is scoped
 * to a single asset name and expires. The session JWT is never put in a URL.
 */

/** How long a link stays valid. Long enough to start a download, not to share. */
export const ASSET_LINK_TTL_MS = 5 * 60 * 1000;

/**
 * The same secret the session tokens are signed with, resolved on first use and
 * by the same rule as auth.middleware. Looked up lazily rather than at import:
 * reading it opens the database, and a module that does that at load time drags
 * the real `~/.cloudcli/auth.db` into every test that touches an asset route.
 */
let cachedSecret: string | null = null;
const secret = (): string => (cachedSecret ??= process.env.JWT_SECRET || appConfigDb.getOrCreateJwtSecret());

const signature = (filename: string, expiresAt: number): string =>
  crypto.createHmac('sha256', secret()).update(`${filename}\n${expiresAt}`).digest('base64url');

/** The path and query a client should request, relative to the server root. */
export function signAssetLink(filename: string, now: number = Date.now()): string {
  const expiresAt = now + ASSET_LINK_TTL_MS;
  const sig = signature(filename, expiresAt);
  return `/api/assets/d/${encodeURIComponent(filename)}?exp=${expiresAt}&sig=${encodeURIComponent(sig)}`;
}

/**
 * Whether this name/expiry/signature triple is one we issued and still honour.
 * Compared in constant time so the check cannot be probed byte by byte.
 */
export function verifyAssetLink(
  filename: string,
  exp: unknown,
  sig: unknown,
  now: number = Date.now(),
): boolean {
  if (typeof exp !== 'string' || typeof sig !== 'string') {
    return false;
  }
  const expiresAt = Number(exp);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    return false;
  }
  const expected = Buffer.from(signature(filename, expiresAt));
  const given = Buffer.from(sig);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}
