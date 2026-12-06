import express from 'express';

import { browserReadiness, lastScene, navigateBrowserTab, openBrowserTab, prepareBrowser, readSideView, readSideViewChecked, writeSideView } from './side-view.service.js';

/**
 * naru (M17, docs/specs/side-view.md §5.1): the side view's state per session. The
 * path names the session, so the hub relays a request about another computer's
 * session there (hub.routing.ts).
 *
 *   GET /api/side-view/sessions/:sessionId          { view, tabs, lastScene }  (closed tabs noticed first)
 *   GET /api/side-view/sessions/:sessionId/last-scene   image/jpeg — the last still of the worked-on tab (memory only)
 *   PUT /api/side-view/sessions/:sessionId/view     { open, width?, tab?, follow? }
 *   GET  /api/side-view/sessions/:sessionId/browser            naru Chrome readiness on the session's computer
 *   POST /api/side-view/sessions/:sessionId/browser/prepare    Settings > Browser on + runtime install (once)
 *   POST /api/side-view/sessions/:sessionId/browser            { url? } open a naru Chrome tab the conversation owns
 *   POST /api/side-view/sessions/:sessionId/browser/navigate   { tab, url? | back? | reload? }
 */
const ID = /^[A-Za-z0-9_-]{1,128}$/;
// Aside tabs are CDP target ids (hex); naru Chrome tabs are naru's own `t` + 12 hex.
const TAB = /^(?:[A-Fa-f0-9]{16,64}|t[0-9a-f]{12})$/;

export function createSideViewRouter(): express.Router {
  const router = express.Router();

  router.param('sessionId', (request, response, next, value) => {
    if (!ID.test(String(value))) {
      response.status(400).json({ error: 'Bad session id' });
      return;
    }
    next();
  });

  router.get('/sessions/:sessionId', async (request, response) => {
    response.json(await readSideViewChecked(request.params.sessionId));
  });

  router.get('/sessions/:sessionId/last-scene', (request, response) => {
    const scene = lastScene(request.params.sessionId);
    if (!scene) {
      response.status(404).json({ error: 'No picture' });
      return;
    }
    response.setHeader('Content-Type', 'image/jpeg');
    response.setHeader('Cache-Control', 'no-store');
    response.send(scene.jpeg);
  });

  const fail = (response: express.Response, error: unknown) => {
    const status = Number((error as { status?: number }).status) || 500;
    response.status(status).json({ error: (error as Error)?.message || String(error) });
  };

  router.get('/sessions/:sessionId/browser', async (_request, response) => {
    try {
      response.json(await browserReadiness());
    } catch (error) {
      fail(response, error);
    }
  });

  router.post('/sessions/:sessionId/browser/prepare', async (_request, response) => {
    try {
      response.json(await prepareBrowser());
    } catch (error) {
      fail(response, error);
    }
  });

  router.post('/sessions/:sessionId/browser/navigate', async (request, response) => {
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    const tab = typeof body.tab === 'string' && TAB.test(body.tab) ? body.tab : null;
    const url = typeof body.url === 'string' && body.url.trim() && body.url.length <= 4000 ? body.url : null;
    if (!tab || (!url && body.back !== true && body.reload !== true)) {
      response.status(400).json({ error: 'tab and url, back or reload are required' });
      return;
    }
    try {
      response.json(await navigateBrowserTab(request.params.sessionId, tab, { url, back: body.back === true, reload: body.reload === true }));
    } catch (error) {
      fail(response, error);
    }
  });

  router.post('/sessions/:sessionId/browser', async (request, response) => {
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    const url = typeof body.url === 'string' && body.url.trim() && body.url.length <= 4000 ? body.url : null;
    try {
      response.json(await openBrowserTab(request.params.sessionId, url));
    } catch (error) {
      fail(response, error);
    }
  });

  router.put('/sessions/:sessionId/view', (request, response) => {
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    if (typeof body.open !== 'boolean') {
      response.status(400).json({ error: 'open must be true or false' });
      return;
    }
    const width = typeof body.width === 'number' && Number.isFinite(body.width) ? Math.round(Math.min(4000, Math.max(200, body.width))) : null;
    const tab = typeof body.tab === 'string' && TAB.test(body.tab) ? (body.tab.startsWith('t') ? body.tab : body.tab.toUpperCase()) : null;
    const follow = body.follow !== false;
    writeSideView(request.params.sessionId, { open: body.open, width, tab, follow });
    response.json(readSideView(request.params.sessionId));
  });

  return router;
}
