import express from 'express';

import { noteDeckThemeChanged } from '@/modules/deck/deck.service.js';

import { readPreferenceApp, type createPreferenceSync } from './preferences.sync.js';
import { readPreferenceUpdates, type createUserService } from './user.service.js';

type AuthenticatedRequest = express.Request & { user?: { id?: number | string } };

function readUserId(request: express.Request): number {
  const rawUserId = (request as AuthenticatedRequest).user?.id;
  return Number(rawUserId);
}

/** Creates thin user routes that parse authenticated input and call the service. */
export function createUserRouter(
  service: ReturnType<typeof createUserService>,
  preferenceSync?: ReturnType<typeof createPreferenceSync>,
): express.Router {
  const router = express.Router();
  // naru (one-settings): the desktop app's stamp; a plain browser sends none.
  const appOf = (req: express.Request) => readPreferenceApp(req.get('x-naru-app-id'), req.get('x-naru-app-name'));

  router.get('/git-config', async (req, res, next) => {
    try {
      res.json(await service.getGitConfig(readUserId(req)));
    } catch (error) {
      next(error);
    }
  });

  router.post('/git-config', async (req, res, next) => {
    try {
      const body = req.body as { gitName?: unknown; gitEmail?: unknown };
      res.json(await service.updateGitConfig(readUserId(req), body.gitName, body.gitEmail));
    } catch (error) {
      next(error);
    }
  });

  router.post('/complete-onboarding', (req, res, next) => {
    try {
      res.json(service.completeOnboarding(readUserId(req)));
    } catch (error) {
      next(error);
    }
  });

  router.get('/onboarding-status', (req, res, next) => {
    try {
      res.json(service.getOnboardingStatus(readUserId(req)));
    } catch (error) {
      next(error);
    }
  });

  router.get('/preferences', async (req, res, next) => {
    try {
      res.json(preferenceSync
        ? await preferenceSync.get(readUserId(req), appOf(req))
        : service.getPreferences(readUserId(req)));
    } catch (error) {
      next(error);
    }
  });

  router.patch('/preferences', async (req, res, next) => {
    try {
      const updates = preferenceSync ? readPreferenceUpdates(req.body) : req.body;
      const result = preferenceSync
        ? await preferenceSync.save(readUserId(req), appOf(req), updates)
        : service.savePreferences(readUserId(req), req.body);
      if (req.body && typeof req.body === 'object' && typeof (req.body as { uiStyle?: unknown }).uiStyle === 'string') {
        noteDeckThemeChanged((req.body as { uiStyle: string }).uiStyle);
      }
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  // naru (one-settings): this desktop app keeps its own settings, or goes back to the shared ones.
  router.post('/preferences/separate', async (req, res, next) => {
    try {
      if (!preferenceSync) {
        res.status(404).json({ success: false, error: 'Not available' });
        return;
      }
      const separate = (req.body as { separate?: unknown } | undefined)?.separate === true;
      res.json(await preferenceSync.setSeparate(readUserId(req), appOf(req), separate));
    } catch (error) {
      const statusCode = (error as { statusCode?: number }).statusCode;
      if (statusCode) {
        res.status(statusCode).json({ success: false, error: (error as Error).message });
        return;
      }
      next(error);
    }
  });

  router.get('/drafts', (req, res, next) => {
    try {
      res.json(service.getDrafts(readUserId(req)));
    } catch (error) {
      next(error);
    }
  });

  // The scope is a session id or `project:<id>`, so it is read from the body
  // rather than the path: neither form is guaranteed to be URL-path-safe.
  router.put('/drafts', (req, res, next) => {
    try {
      const body = req.body as { scope?: unknown };
      res.json(service.saveDraft(readUserId(req), body?.scope, req.body));
    } catch (error) {
      next(error);
    }
  });

  router.delete('/drafts', (req, res, next) => {
    try {
      const body = req.body as { scope?: unknown };
      res.json(service.deleteDraft(readUserId(req), body?.scope));
    } catch (error) {
      next(error);
    }
  });

  // Queueing appends to the scope's queued message on the server, so the merge
  // is made against what is stored rather than against a page's possibly stale
  // copy of it.
  router.post('/drafts/queued-message', (req, res, next) => {
    try {
      const body = req.body as { scope?: unknown; queuedMessage?: unknown };
      res.json(service.appendQueuedMessage(readUserId(req), body?.scope, body?.queuedMessage));
    } catch (error) {
      next(error);
    }
  });

  router.delete('/drafts/queued-message', (req, res, next) => {
    try {
      const body = req.body as { scope?: unknown };
      res.json(service.clearQueuedMessage(readUserId(req), body?.scope));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
