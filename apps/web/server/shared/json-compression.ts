import { gzip } from 'node:zlib';

import type { RequestHandler } from 'express';

const MIN_GZIP_BYTES = 1024;

/**
 * naru (perf-lightweight): compresses JSON GET responses >= 1 KiB using Node's
 * built-in async zlib (no extra dependency, never touches SSE, streams, media,
 * Range requests or routes that already set Content-Encoding).
 *
 * Mount before `createHubAggregateMiddleware` so hub-merged lists (/api/projects,
 * /api/board/cards, /api/flow/day, /api/providers/sessions/recent, etc.) are
 * compressed once after merging.
 */
export function createJsonCompressionMiddleware(minBytes = MIN_GZIP_BYTES): RequestHandler {
  return (req, res, next) => {
    if (req.method !== 'GET' || req.headers.range || req.headers['if-range']) {
      next();
      return;
    }
    if (req.acceptsEncodings('gzip') !== 'gzip') {
      next();
      return;
    }

    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.headersSent || res.statusCode >= 400 || res.getHeader('Content-Encoding')) {
        return originalJson(body);
      }

      let json: string | undefined;
      try {
        json = JSON.stringify(body, res.app?.get('json replacer'), res.app?.get('json spaces'));
      } catch {
        return originalJson(body);
      }
      if (json === undefined) {
        return originalJson(body);
      }
      if (res.app?.get('json escape')) {
        json = json.replace(/[<>&]/g, (character) => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character]!);
      }

      const bytes = Buffer.from(json, 'utf8');
      res.vary('Accept-Encoding');
      if (bytes.length < minBytes) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.send(bytes);
      }

      gzip(bytes, { level: 6 }, (error, compressed) => {
        if (res.headersSent) return;
        if (error || !compressed) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.send(bytes);
          return;
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.send(compressed);
      });
      return res;
    }) as typeof res.json;

    next();
  };
}
