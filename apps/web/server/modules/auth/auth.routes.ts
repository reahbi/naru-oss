import express from 'express';
import type { RequestHandler } from 'express';

import type { createAuthService } from './auth.service.js';

type AuthenticatedRequest = express.Request & { user?: unknown };

/**
 * Creates the Auth transport adapter. Handlers only parse request data and
 * delegate authentication behavior to the injected application service.
 */
export function createAuthRouter(
  service: ReturnType<typeof createAuthService>,
  authenticateToken: RequestHandler,
): express.Router {
  const router = express.Router();

  router.get('/status', (req, res, next) => {
    try {
      res.json(service.getStatus(req.headers));
    } catch (error) {
      next(error);
    }
  });

  router.post('/local', (req, res, next) => {
    try {
      res.json(service.localAutoLogin(req.headers));
    } catch (error) {
      next(error);
    }
  });

  router.post('/unlock', async (req, res, next) => {
    try {
      const body = req.body as { password?: unknown };
      res.json(await service.unlock(body?.password));
    } catch (error) {
      next(error);
    }
  });

  router.get('/lock', authenticateToken, (_req, res, next) => {
    try {
      res.json(service.getLockSettings());
    } catch (error) {
      next(error);
    }
  });

  router.put('/lock', authenticateToken, async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      res.json(await service.updateLockSettings(body));
    } catch (error) {
      next(error);
    }
  });

  router.post('/register', async (req, res, next) => {
    try {
      const body = req.body as { username?: unknown; password?: unknown };
      res.json(await service.register(body.username, body.password));
    } catch (error) {
      next(error);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const body = req.body as { username?: unknown; password?: unknown };
      res.json(await service.login(body.username, body.password));
    } catch (error) {
      next(error);
    }
  });

  router.get('/user', authenticateToken, (req, res) => {
    res.json(service.getCurrentUser((req as AuthenticatedRequest).user));
  });

  router.post('/refresh', authenticateToken, (req, res) => {
    res.json(service.refreshSession((req as AuthenticatedRequest).user));
  });

  router.post('/logout', authenticateToken, (_req, res) => {
    res.json(service.logout());
  });

  return router;
}
