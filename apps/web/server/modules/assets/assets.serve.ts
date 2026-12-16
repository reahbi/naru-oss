import type express from 'express';

import {
  openStoredAssetStream,
  statStoredAttachmentAsset,
  type StoredAssetInfo,
} from '@/modules/assets/services/image-assets.service.js';

/**
 * naru (specs/file-transfer.md P0/P2): everything about handing one stored
 * asset to a client — caching, conditional requests, byte ranges, and HEAD.
 *
 * Kept out of assets.routes.ts, which is CloudCLI's own file, so the upstream
 * upload routes stay close to the original and a later upstream change to them
 * is easy to take.
 */

/**
 * A stored name is unique per upload, so the bytes behind it never change. The
 * browser may keep them for a year, and a revalidation costs a 304 instead of
 * the whole file.
 */
const ASSET_CACHE_CONTROL = 'private, max-age=31536000, immutable';

type FoundAsset = Extract<StoredAssetInfo, { status: 'found' }>;
type ByteRange = { start: number; end: number };

/** Whether the client already holds this exact asset (ETag first, date fallback). */
function clientHasAsset(req: express.Request, asset: { etag: string; mtimeMs: number }): boolean {
  const ifNoneMatch = req.headers['if-none-match'];
  if (typeof ifNoneMatch === 'string') {
    return ifNoneMatch
      .split(',')
      .map((candidate) => candidate.trim())
      .some((candidate) => candidate === '*' || candidate === asset.etag || candidate === `W/${asset.etag}`);
  }
  const ifModifiedSince = req.headers['if-modified-since'];
  if (typeof ifModifiedSince === 'string') {
    const since = Date.parse(ifModifiedSince);
    // Last-Modified only carries whole seconds, so compare at that resolution.
    return Number.isFinite(since) && Math.floor(asset.mtimeMs / 1000) * 1000 <= since;
  }
  return false;
}

/**
 * Reads a single byte range. Returns null when the client asked for the whole
 * file and 'unsatisfiable' when it asked for something this file cannot answer,
 * which is a 416 rather than a silent full response.
 *
 * Only one range is supported: multi-range replies need a multipart body, and
 * nothing here — resuming a download, seeking audio — asks for more than one.
 */
export function parseByteRange(header: string | undefined, size: number): ByteRange | null | 'unsatisfiable' {
  if (!header) {
    return null;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) {
    return 'unsatisfiable';
  }
  const [, rawStart, rawEnd] = match;
  let start: number;
  let end: number;
  if (rawStart === '') {
    // `bytes=-N`: the last N bytes.
    const suffix = Number(rawEnd);
    if (rawEnd === '' || !Number.isInteger(suffix) || suffix <= 0) {
      return 'unsatisfiable';
    }
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Number(rawEnd);
    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      return 'unsatisfiable';
    }
    // A range that runs past the end is clamped, not rejected.
    end = Math.min(end, size - 1);
  }
  if (size === 0 || start > end || start >= size) {
    return 'unsatisfiable';
  }
  return { start, end };
}

/** Caching, type and disposition headers for one stored asset. */
function setAssetHeaders(
  res: express.Response,
  asset: FoundAsset,
  options: { inline: boolean; filename: string },
): void {
  res.setHeader('Content-Type', asset.contentType);
  // Stored-XSS hardening: never let the browser sniff a different type, and
  // force SVGs (which can carry scripts when rendered as a document) to
  // download instead of rendering inline. The chat UI is unaffected — it
  // fetches assets as blobs and shows them through <img>, where SVG scripts
  // never execute.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', ASSET_CACHE_CONTROL);
  // The browser stores the response headers with the body for a year, and a
  // replayed `X-Refreshed-Token` would hand back a long-expired token. The
  // refresh is delivered by every other authenticated call anyway.
  res.removeHeader('X-Refreshed-Token');
  res.setHeader('ETag', asset.etag);
  res.setHeader('Last-Modified', new Date(asset.mtimeMs).toUTCString());
  // Lets a download resume and lets audio and video seek without the whole file.
  res.setHeader('Accept-Ranges', 'bytes');
  if (!options.inline) {
    // A header may only carry Latin-1, so a Korean name threw here and took
    // the whole server down. Plain ASCII fallback plus the RFC 5987 UTF-8 form.
    const fallback = options.filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(options.filename)}`,
    );
  } else if (asset.contentType === 'image/svg+xml') {
    res.setHeader('Content-Disposition', 'attachment');
  }
}

/** Looks the asset up and answers 400/404 itself; null means it already replied. */
async function findAsset(
  req: express.Request,
  res: express.Response,
): Promise<{ asset: FoundAsset; filename: string } | null> {
  const rawFilename = req.params.filename;
  const filename = Array.isArray(rawFilename) ? (rawFilename[0] ?? '') : rawFilename;
  const asset = await statStoredAttachmentAsset(filename);
  if (asset.status === 'invalid') {
    res.status(400).json({ error: 'Invalid asset filename' });
    return null;
  }
  if (asset.status === 'missing') {
    res.status(404).json({ error: 'Asset not found' });
    return null;
  }
  return { asset, filename };
}

/**
 * Answers a HEAD without opening the file. The hub probes every computer with
 * HEAD to find which one holds an asset; before this, each probe ran the GET
 * handler, opened a read stream on the remote disk and threw it away.
 */
export async function headStoredAsset(
  req: express.Request,
  res: express.Response,
  options: { inline: boolean },
): Promise<void> {
  const found = await findAsset(req, res);
  if (!found) {
    return;
  }
  setAssetHeaders(res, found.asset, { inline: options.inline, filename: found.filename });
  res.setHeader('Content-Length', String(found.asset.size));
  res.status(200).end();
}

/**
 * Serves one stored asset by filename. Only files directly inside the global
 * assets folder are reachable; traversal attempts resolve to null. `inline`
 * keeps images viewable in chat, while the files route always downloads so
 * uploaded HTML or other active formats never render in the application.
 */
export async function serveStoredAsset(
  req: express.Request,
  res: express.Response,
  options: { inline: boolean },
): Promise<void> {
  const found = await findAsset(req, res);
  if (!found) {
    return;
  }
  const { asset, filename } = found;
  setAssetHeaders(res, asset, { inline: options.inline, filename });

  const range = parseByteRange(req.headers.range, asset.size);
  if (range === 'unsatisfiable') {
    res.setHeader('Content-Range', `bytes */${asset.size}`);
    res.status(416).json({ error: 'Requested range not satisfiable' });
    return;
  }

  // A conditional request is only answered with 304 when the client wants the
  // whole thing; a ranged request is a resume, and it wants its bytes. The name
  // is unique per upload, so If-Range can be taken as always matching.
  if (!range && clientHasAsset(req, asset)) {
    res.status(304).end();
    return;
  }

  if (range) {
    res.status(206);
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${asset.size}`);
    res.setHeader('Content-Length', String(range.end - range.start + 1));
  } else {
    res.setHeader('Content-Length', String(asset.size));
  }

  const stream = openStoredAssetStream(asset.path, range ?? undefined);
  req.on('close', () => stream.destroy());
  stream.on('error', (error) => {
    console.error('Error streaming asset:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Error reading asset' });
    } else {
      res.end();
    }
  });
  stream.pipe(res);
}
