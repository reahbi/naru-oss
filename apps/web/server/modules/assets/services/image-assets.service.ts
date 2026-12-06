import fsSync, { promises as fs } from 'node:fs';
import path from 'node:path';

import { getGlobalImageAssetsDir, toPosixPath } from '@/shared/image-attachments.js';
import { mediaTypeFor } from '@/shared/media-type.js';

/**
 * Image mime types accepted for chat attachment uploads. SVG is allowed for
 * storage/preview even though some providers (Claude API) skip it at send time.
 */
const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/svg+xml',
]);

// Used only by this service and the assets routes via the barrel file.
type StoredImageAsset = {
  /** Original upload filename, for display. */
  name: string;
  /** Absolute posix-normalized path inside the global assets folder. */
  path: string;
  size: number;
  mimeType: string;
};

// Shape of one multer-stored file; kept local because only this module reads it.
type UploadedImageFile = {
  originalname: string;
  filename: string;
  size: number;
  mimetype: string;
};

type UploadedAttachmentFile = UploadedImageFile;

/** Returns whether one uploaded mime type may be stored as a chat image asset. */
export function isAllowedImageMimeType(mimeType: string): boolean {
  return ALLOWED_IMAGE_MIME_TYPES.has(mimeType);
}

/** Creates the global `~/.cloudcli/assets` folder if needed and returns it. */
export async function ensureImageAssetsDir(): Promise<string> {
  const assetsDir = getGlobalImageAssetsDir();
  await fs.mkdir(assetsDir, { recursive: true });
  return assetsDir;
}

/**
 * Maps multer-stored upload files to the attachment records returned to the
 * chat composer. The absolute path is what providers receive and what session
 * history carries back to the UI.
 */
export function buildStoredImageRecords(files: UploadedImageFile[]): StoredImageAsset[] {
  const assetsDir = getGlobalImageAssetsDir();
  return files.map((file) => ({
    name: file.originalname,
    path: toPosixPath(path.join(assetsDir, file.filename)),
    size: file.size,
    mimeType: file.mimetype,
  }));
}

/**
 * Maps multer-stored files to provider-neutral attachment records for the
 * assets route. The shared storage format intentionally matches image records
 * so one uploaded file can move through queueing and provider dispatch.
 */
export function buildStoredAttachmentRecords(files: UploadedAttachmentFile[]): StoredImageAsset[] {
  return buildStoredImageRecords(files);
}

/**
 * Resolves one asset filename to its absolute path inside the global assets
 * folder, or null when the name is empty, contains path separators/traversal,
 * or would escape the folder. This is the only lookup the serving route uses,
 * so nothing outside `~/.cloudcli/assets` can ever be read through it.
 */
export function resolveImageAssetFile(filename: string): string | null {
  const trimmed = typeof filename === 'string' ? filename.trim() : '';
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    return null;
  }

  const assetsDir = path.resolve(getGlobalImageAssetsDir());
  const resolved = path.resolve(assetsDir, trimmed);
  if (!resolved.startsWith(assetsDir + path.sep)) {
    return null;
  }

  return resolved;
}

/**
 * Resolves a general chat attachment for the assets serving route. It shares
 * the image resolver's strict direct-child containment boundary.
 */
export function resolveAttachmentAssetFile(filename: string): string | null {
  return resolveImageAssetFile(filename);
}

/** One stored asset as the serving route sees it (naru, specs/file-transfer.md). */
export type StoredAssetInfo =
  | { status: 'invalid' }
  | { status: 'missing' }
  | {
      status: 'found';
      /** Absolute path of the direct child inside the assets folder. */
      path: string;
      contentType: string;
      size: number;
      mtimeMs: number;
      /** Strong validator for conditional requests. */
      etag: string;
    };

/**
 * Looks up one stored chat asset for the assets route without exposing
 * arbitrary filesystem reads, and without opening the file: the route needs the
 * size and timestamp to answer a conditional or ranged request, and only opens
 * a stream when it is actually going to send bytes.
 *
 * Stored names carry a uuid or timestamp prefix, so the bytes behind one name
 * never change. The etag is therefore only a cheap revalidation token.
 */
export async function statStoredAttachmentAsset(filename: string): Promise<StoredAssetInfo> {
  const resolved = resolveAttachmentAssetFile(filename);
  if (!resolved) {
    return { status: 'invalid' };
  }

  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    return { status: 'missing' };
  }
  if (!stat.isFile()) {
    return { status: 'missing' };
  }

  return {
    status: 'found',
    path: resolved,
    contentType: mediaTypeFor(resolved),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    etag: `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`,
  };
}

/**
 * Opens a stored asset — or one byte range of it — for streaming to the client.
 * The path always comes from {@link statStoredAttachmentAsset}, so containment
 * has already been checked.
 */
export function openStoredAssetStream(assetPath: string, range?: { start: number; end: number }) {
  return fsSync.createReadStream(assetPath, range);
}
