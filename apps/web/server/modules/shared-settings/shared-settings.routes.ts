import express from 'express';

import { isHubComputer } from '@/modules/user/preferences.sync.js';

import { hubApply, hubGroupsFor, hubSetOverride, validComputerId, type createSharedSettingsSync, type Values } from './shared-settings.js';

type Sync = ReturnType<typeof createSharedSettingsSync>;

/**
 * /api/shared-settings            this computer: follows the hub or is it, and which settings it keeps its own
 * /api/shared-settings/sync       follow the hub now (the screen asks after saving one of these settings)
 * /api/shared-settings/override   { group, on }: "이 컴퓨터만 다르게" for one group
 * /api/shared-settings/hub        on the hub, for the other computers: their values, their changes, their exceptions
 */
export function createSharedSettingsRouter(sync: Sync): express.Router {
  const router = express.Router();
  const fail = (response: express.Response, error: unknown) => {
    const statusCode = (error as { statusCode?: number }).statusCode;
    response.status(statusCode && statusCode >= 400 && statusCode < 600 ? statusCode : 500).json({ error: (error as Error).message });
  };

  router.get('/', (_request, response) => {
    response.json(sync.status());
  });
  router.post('/sync', async (_request, response) => {
    response.json(await sync.sync());
  });
  router.put('/override', async (request, response) => {
    try {
      response.json(await sync.setOverride(String(request.body?.group ?? ''), request.body?.on === true));
    } catch (error) {
      fail(response, error);
    }
  });

  // ── the hub's side ─────────────────────────────────────────────────────
  const onHub = (request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (!isHubComputer()) {
      response.status(409).json({ error: 'This computer is not the hub.' });
      return;
    }
    const computer = request.method === 'GET' ? request.query.computer : request.body?.computer;
    if (!validComputerId(computer)) {
      response.status(400).json({ error: 'computer id required' });
      return;
    }
    next();
  };
  router.get('/hub', onHub, (request, response) => {
    response.json({ groups: hubGroupsFor(String(request.query.computer)) });
  });
  router.put('/hub', onHub, (request, response) => {
    const changes = request.body?.changes;
    if (!changes || typeof changes !== 'object') {
      response.status(400).json({ error: 'changes required' });
      return;
    }
    hubApply(String(request.body.computer), changes as Values);
    response.json({ groups: hubGroupsFor(String(request.body.computer)) });
  });
  router.put('/hub/override', onHub, (request, response) => {
    try {
      hubSetOverride(String(request.body.computer), String(request.body?.group ?? ''), request.body?.on === true);
      response.json({ groups: hubGroupsFor(String(request.body.computer)) });
    } catch (error) {
      fail(response, error);
    }
  });
  return router;
}
