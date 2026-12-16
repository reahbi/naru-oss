import express from 'express';

import { finishHandoff, getHandoff, listHandoffs, reopenHandoff } from './browser-login.service.js';

/**
 * naru (M13, docs/specs/browser-login.md §6.4): the card's REST surface. Every
 * path names the session first, so the hub relays a request about another
 * computer's session there by itself (hub.routing.ts finds the session id).
 *
 *   GET  /api/browser-login/sessions/:sessionId/handoffs          newest first
 *   GET  /api/browser-login/sessions/:sessionId/handoffs/:id
 *   POST /api/browser-login/sessions/:sessionId/handoffs/:id/done     다 했어요 (done)
 *   POST /api/browser-login/sessions/:sessionId/handoffs/:id/fail     안 할래요 (not doing it)
 *   POST /api/browser-login/sessions/:sessionId/handoffs/:id/reopen   시간이 지나 닫혔어요 · 다시 열기 (timed out · reopen)
 */
const ID = /^[A-Za-z0-9_-]{1,128}$/;

function readUserId(request: express.Request): number | null {
  const user = (request as unknown as { user?: { id?: unknown; userId?: unknown } }).user;
  const id = Number(user?.id ?? user?.userId);
  return Number.isInteger(id) ? id : null;
}

export function createBrowserLoginRouter(): express.Router {
  const router = express.Router();

  router.param('sessionId', (request, response, next, value) => {
    if (!ID.test(String(value))) {
      response.status(400).json({ error: 'Bad session id' });
      return;
    }
    next();
  });
  router.param('id', (request, response, next, value) => {
    if (!ID.test(String(value))) {
      response.status(400).json({ error: 'Bad handoff id' });
      return;
    }
    next();
  });

  router.get('/sessions/:sessionId/handoffs', (request, response) => {
    response.json({ handoffs: listHandoffs(String(request.params.sessionId)) });
  });

  const own = (request: express.Request, response: express.Response) => {
    const handoff = getHandoff(String(request.params.id));
    if (!handoff || handoff.sessionId !== String(request.params.sessionId)) {
      response.status(404).json({ error: 'No such login request' });
      return null;
    }
    return handoff;
  };

  router.get('/sessions/:sessionId/handoffs/:id', (request, response) => {
    const handoff = own(request, response);
    if (handoff) response.json({ handoff });
  });

  for (const [path, outcome] of [['done', 'done'], ['fail', 'failed']] as const) {
    router.post(`/sessions/:sessionId/handoffs/:id/${path}`, (request, response) => {
      if (!own(request, response)) return;
      const result = finishHandoff(String(request.params.id), outcome, { userId: readUserId(request) });
      if (!result.ok) {
        response.status(409).json({ error: 'This login request is already closed', handoff: result.handoff });
        return;
      }
      response.json({ handoff: result.handoff, queued: result.queued });
    });
  }

  router.post('/sessions/:sessionId/handoffs/:id/reopen', (request, response) => {
    if (!own(request, response)) return;
    const handoff = reopenHandoff(String(request.params.id));
    if (!handoff) {
      response.status(409).json({ error: 'Only an expired login request can be reopened', handoff: getHandoff(String(request.params.id)) });
      return;
    }
    response.json({ handoff });
  });

  return router;
}
