import express from 'express';

import {
  archiveIdleSessions,
  readIdleArchiveDays,
  writeIdleArchiveDays,
} from './idle-archive.service.js';

/**
 * naru: Settings > Work reads and writes the idle-archive window here.
 *
 * Saving also runs a pass, so shortening the window takes effect while the
 * user is looking at the sidebar rather than at the next half-hour tick.
 */
export function createIdleArchiveRouter(): express.Router {
  const router = express.Router();

  router.get('/', (_request, response) => {
    response.json({ idleDays: readIdleArchiveDays() });
  });

  router.put('/', (request, response) => {
    const body = (request.body ?? {}) as { idleDays?: unknown };
    const idleDays = writeIdleArchiveDays(body.idleDays);
    const { archived } = archiveIdleSessions();
    response.json({ idleDays, archived: archived.length });
  });

  return router;
}
