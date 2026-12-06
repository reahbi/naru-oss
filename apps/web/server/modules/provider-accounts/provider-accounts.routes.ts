import express from 'express';

import { isManagedProviderId, type ManagedProviderId, type RotationPolicy } from './account-pool.types.js';
import type { ProviderAccountsService } from './account-rotation.service.js';

function parseProviderParam(raw: unknown): ManagedProviderId | null {
  return isManagedProviderId(raw) ? raw : null;
}

export function createProviderAccountsRouter(service: ProviderAccountsService): express.Router {
  const router = express.Router();

  /** GET / — returns sanitized account pools (never tokens) for all or one managed provider. */
  router.get('/', (request, response) => {
    const rawProvider = typeof request.query.provider === 'string'
      ? request.query.provider.trim().toLowerCase()
      : '';
    if (rawProvider) {
      const provider = parseProviderParam(rawProvider);
      if (!provider) {
        response.status(400).json({ error: `Unsupported multi-account provider: ${rawProvider}` });
        return;
      }
      response.json({ pool: service.getPoolView(provider) });
      return;
    }
    response.json({ pools: service.getAllPoolViews() });
  });

  /** POST /:provider/capture — snapshots the currently signed-in OS account into the encrypted vault. */
  router.post('/:provider/capture', async (request, response) => {
    const provider = parseProviderParam(request.params.provider);
    if (!provider) {
      response.status(400).json({ error: 'Unsupported provider' });
      return;
    }
    try {
      const alias = typeof request.body?.alias === 'string' ? request.body.alias : undefined;
      const result = await service.captureCurrentAccount(provider, { alias });
      response.json({
        success: true,
        ...result,
        pool: service.getPoolView(provider),
      });
    } catch (error) {
      response.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to capture current login',
      });
    }
  });

  /** POST /:provider/prepare-add — backs up the active login and detaches local credentials (no server logout) for fresh login. */
  router.post('/:provider/prepare-add', async (request, response) => {
    const provider = parseProviderParam(request.params.provider);
    if (!provider) {
      response.status(400).json({ error: 'Unsupported provider' });
      return;
    }
    try {
      const result = await service.prepareAddAnotherAccount(provider);
      response.json({ success: true, ...result });
    } catch (error) {
      response.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to prepare fresh login',
      });
    }
  });

  /** POST /:provider/finish-add — captures newly logged-in account or restores backed-up account if cancelled. */
  router.post('/:provider/finish-add', async (request, response) => {
    const provider = parseProviderParam(request.params.provider);
    if (!provider) {
      response.status(400).json({ error: 'Unsupported provider' });
      return;
    }
    try {
      const previousAccountId = typeof request.body?.previousAccountId === 'string'
        ? request.body.previousAccountId
        : null;
      const alias = typeof request.body?.alias === 'string' ? request.body.alias : undefined;
      const result = await service.finishAddAnotherAccount(provider, { previousAccountId, alias });
      response.json({ success: true, ...result });
    } catch (error) {
      response.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to complete account addition',
      });
    }
  });

  /** POST /:provider/switch — switches active credentials to target accountId (or queues if a turn is running). */
  router.post('/:provider/switch', async (request, response) => {
    const provider = parseProviderParam(request.params.provider);
    if (!provider) {
      response.status(400).json({ error: 'Unsupported provider' });
      return;
    }
    const accountId = typeof request.body?.accountId === 'string' ? request.body.accountId.trim() : '';
    if (!accountId) {
      response.status(400).json({ error: 'accountId is required' });
      return;
    }
    try {
      const result = await service.switchAccount(provider, accountId);
      response.json({
        success: true,
        ...result,
        pool: service.getPoolView(provider),
      });
    } catch (error) {
      response.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to switch account',
      });
    }
  });

  /** PATCH /:provider/accounts/:id — updates alias, enabled flag, or priority order. */
  router.patch('/:provider/accounts/:id', (request, response) => {
    const provider = parseProviderParam(request.params.provider);
    if (!provider) {
      response.status(400).json({ error: 'Unsupported provider' });
      return;
    }
    try {
      const account = service.updateAccount(provider, request.params.id, {
        alias: typeof request.body?.alias === 'string' ? request.body.alias : undefined,
        enabled: typeof request.body?.enabled === 'boolean' ? request.body.enabled : undefined,
        priority: typeof request.body?.priority === 'number' ? request.body.priority : undefined,
      });
      response.json({ success: true, account, pool: service.getPoolView(provider) });
    } catch (error) {
      response.status(404).json({
        success: false,
        error: error instanceof Error ? error.message : 'Account not found',
      });
    }
  });

  /** DELETE /:provider/accounts/:id — removes an account from the pool and vault. */
  router.delete('/:provider/accounts/:id', (request, response) => {
    const provider = parseProviderParam(request.params.provider);
    if (!provider) {
      response.status(400).json({ error: 'Unsupported provider' });
      return;
    }
    const removed = service.removeAccount(provider, request.params.id);
    if (!removed) {
      response.status(404).json({ success: false, error: 'Account not found' });
      return;
    }
    response.json({ success: true, pool: service.getPoolView(provider) });
  });

  /** PUT /:provider/policy — updates rotation & multi-session policy. */
  router.put('/:provider/policy', (request, response) => {
    const provider = parseProviderParam(request.params.provider);
    if (!provider) {
      response.status(400).json({ error: 'Unsupported provider' });
      return;
    }
    const patch = (request.body && typeof request.body === 'object' ? request.body : {}) as Partial<RotationPolicy>;
    const policy = service.updatePolicy(provider, patch);
    response.json({ success: true, policy, pool: service.getPoolView(provider) });
  });

  /** POST /:provider/refresh — probes quota & reset times across all stored accounts. */
  router.post('/:provider/refresh', async (request, response) => {
    const provider = parseProviderParam(request.params.provider);
    if (!provider) {
      response.status(400).json({ error: 'Unsupported provider' });
      return;
    }
    const accountId = typeof request.body?.accountId === 'string' && request.body.accountId.trim()
      ? request.body.accountId.trim()
      : undefined;
    try {
      const result = await service.refreshAccountsUsage(provider, { accountId });
      response.json({
        success: true,
        pool: result.pool,
        throttled: result.throttled,
        retryAfterSec: result.retryAfterSec,
      });
    } catch (error) {
      response.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to refresh accounts usage',
      });
    }
  });

  return router;
}
