import express from 'express';

/**
 * Settings > Agents tab for a model gateway — not set up in this repository.
 *
 * The settings screen asks this router whether a gateway is set up and, when
 * one is, shows a tab for signing in to it. Here there is none, so the status
 * answers "not available" and the tab never appears.
 */
export async function readGatewayPlanUsage(): Promise<null> {
  return null;
}

export function createClaudeGatewayRouter(): express.Router {
  const router = express.Router();
  router.get('/status', (_request, response) => {
    response.json({ available: false });
  });
  router.use((_request, response) => {
    response.status(404).json({ error: 'No model gateway is set up on this computer.' });
  });
  return router;
}
