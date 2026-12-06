import express from 'express';

/** Open-source no-op stub for the optional Android drive-log API. */
export function createTripStore(): unknown {
  return null;
}

export function defaultTripsDir(): string {
  return '';
}

export function deviceDir(_baseDir: string, _deviceId: string): string {
  return '';
}

export function createDriveLogRouter(_store?: unknown): express.Router {
  const router = express.Router();
  router.use((_req, res) => {
    res.status(404).json({ error: 'Drive log module is not enabled in this edition.' });
  });
  return router;
}
