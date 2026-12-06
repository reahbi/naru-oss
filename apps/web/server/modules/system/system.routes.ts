import express from 'express';

import type { createSystemUpdateService } from './system.service.js';

/** Creates thin system routes that delegate update execution to the service. */
export function createSystemRouter(
  _systemUpdateService: ReturnType<typeof createSystemUpdateService>,
): express.Router {
  const router = express.Router();

  // naru: in-app update is off. It would install upstream CloudCLI over this
  // fork (`npm install -g @cloudcli-ai/cloudcli@latest`). Upstream fixes are
  // ported by hand (scripts/cloudcli-upstream.sh, docs/PORT_BASE.md).
  router.post('/update', (_request, response) => {
    response.status(403).json({
      success: false,
      error: 'In-app update is disabled in naru',
    });
  });

  return router;
}
