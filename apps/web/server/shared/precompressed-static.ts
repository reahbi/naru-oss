/**
 * naru (startup-speed S4, 2026-12-02): sends the `.br`/`.gz` copy that the
 * build wrote next to a client asset (scripts/precompress-assets.mjs) when the
 * browser accepts it. The first screen's 5.5 MB of JS and CSS went out raw;
 * Brotli makes it about 1.2 MB. Anything this cannot answer — no copy, a copy
 * older than the file, a browser that takes neither encoding, a Range request —
 * falls through to `express.static` exactly as before.
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';

import type { NextFunction, Request, RequestHandler, Response } from 'express';

const ENCODINGS = [
  { token: 'br', suffix: '.br' },
  { token: 'gzip', suffix: '.gz' },
] as const;

/** Must match scripts/precompress-assets.mjs. */
const COMPRESSED_EXTENSIONS = new Set(['.js', '.mjs', '.css', '.svg', '.json', '.ttf', '.otf', '.eot', '.html', '.txt']);

/** Encodings the request accepts, `q=0` excluded. */
export function acceptedEncodings(header: string | undefined): Set<string> {
  const accepted = new Set<string>();
  for (const part of String(header || '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    if (q && Number(q.slice(2)) === 0) continue;
    accepted.add(name);
  }
  return accepted;
}

/**
 * `root` is the folder `urlPrefix` maps to (the build's `dist/assets`).
 * Responses carry the same immutable caching `express.static` gives hashed assets.
 */
export function precompressedStatic(root: string): RequestHandler {
  const resolvedRoot = path.resolve(root);
  return (request: Request, response: Response, next: NextFunction) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return next();
    if (request.headers.range) return next();
    let relative: string;
    try {
      relative = decodeURIComponent(request.path);
    } catch {
      return next();
    }
    const extension = path.extname(relative).toLowerCase();
    if (!COMPRESSED_EXTENSIONS.has(extension)) return next();
    const filePath = path.resolve(resolvedRoot, `.${path.sep}${relative}`);
    if (!filePath.startsWith(resolvedRoot + path.sep)) return next();
    const accepted = acceptedEncodings(request.headers['accept-encoding']);
    const choices = ENCODINGS.filter((encoding) => accepted.has(encoding.token));
    if (choices.length === 0) return next();

    void (async () => {
      const original = await stat(filePath).catch(() => null);
      if (!original?.isFile()) return next();
      for (const encoding of choices) {
        const compressedPath = filePath + encoding.suffix;
        const compressed = await stat(compressedPath).catch(() => null);
        // A copy older than its file is from another build: never send it.
        if (!compressed?.isFile() || compressed.mtimeMs < original.mtimeMs) continue;
        response.setHeader('Content-Type', contentTypeFor(extension));
        response.setHeader('Content-Encoding', encoding.token);
        response.setHeader('Vary', 'Accept-Encoding');
        response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        response.sendFile(compressedPath, { acceptRanges: false, cacheControl: false, lastModified: true, etag: true }, (error) => {
          if (error && !response.headersSent) next();
        });
        return;
      }
      next();
    })().catch(() => next());
  };
}

function contentTypeFor(extension: string): string {
  switch (extension) {
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.ttf':
      return 'font/ttf';
    case '.otf':
      return 'font/otf';
    case '.eot':
      return 'application/vnd.ms-fontobject';
    case '.html':
      return 'text/html; charset=utf-8';
    default:
      return 'text/plain; charset=utf-8';
  }
}
