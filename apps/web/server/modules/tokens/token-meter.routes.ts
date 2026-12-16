import { Router, type Request, type Response } from 'express';

import type { TokenMeterService } from '@/modules/tokens/token-meter.service.js';

/**
 * naru (token-meter): lightweight read-only snapshot of today's cumulative tokens
 * and real-time combined burn rate across all providers/sessions on this computer.
 */
export function createTokenMeterRouter(service: TokenMeterService): Router {
  const router = Router();

  router.get('/live', (_req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    res.json(service.getLiveSnapshot());
  });

  return router;
}
