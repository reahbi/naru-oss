import express from 'express';

import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { DeviceError, type Devices } from './devices.service.js';

type Req = express.Request & { deviceId?: string | null };

const fail = (res: express.Response, error: unknown) => {
  if (error instanceof DeviceError) return res.status(error.status).json({ error: error.message, code: error.code, ...error.extra });
  console.warn('[devices] failed:', error instanceof Error ? error.message : error);
  return res.status(500).json({ error: tr(resolveOwnerLanguage(), 'device.error.genericFailed') });
};

/**
 * /api/devices — the hub's device list (docs/specs/secretary.md §기기, "devices"). Needs a token (index.ts mounts it behind authenticateToken).
 */
export function createDevicesRouter(devices: Devices): express.Router {
  const router = express.Router();
  router.get('/', (req: Req, res) => {
    res.json({ devices: devices.list(req.deviceId ?? null) });
  });
  router.post('/pairings', (_req, res) => {
    try { res.json(devices.createPairing()); } catch (error) { fail(res, error); }
  });
  router.get('/pairings', (_req, res) => {
    res.json(devices.listPairings());
  });
  router.post('/pairings/:id/approve', (req, res) => {
    try { res.json({ ok: true, device: devices.approve(req.params.id, (req.body ?? {}) as Record<string, unknown>) }); } catch (error) { fail(res, error); }
  });
  router.post('/pairings/:id/deny', (req, res) => {
    try { res.json({ ok: true, ...devices.deny(req.params.id) }); } catch (error) { fail(res, error); }
  });
  router.patch('/:id', (req, res) => {
    try { res.json({ ok: true, device: devices.patch(req.params.id, (req.body ?? {}) as Record<string, unknown>) }); } catch (error) { fail(res, error); }
  });
  router.post('/:id/revoke', (req, res) => {
    try { res.json({ ok: true, device: devices.revoke(req.params.id) }); } catch (error) { fail(res, error); }
  });
  return router;
}

/**
 * /api/devices/pair — the two calls a new device makes without a token (entering the code, waiting for approval). The access guard
 * (Host, Origin, tailnet) still applies. Five wrong tries lock it for an hour (the service counts).
 */
export function createDevicePairRouter(devices: Devices): express.Router {
  const router = express.Router();
  router.post('/claim', (req, res) => {
    try { res.json(devices.claim((req.body ?? {}) as Record<string, unknown>)); } catch (error) { fail(res, error); }
  });
  router.post('/status', (req, res) => {
    try { res.json(devices.pairStatus((req.body ?? {}) as Record<string, unknown>)); } catch (error) { fail(res, error); }
  });
  return router;
}
