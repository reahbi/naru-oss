import express from 'express';

import { describeHolder, type SessionLock } from './session-lock.service.js';

export type SessionLockRouteDependencies = {
  lock: SessionLock;
  /** Maps an app session id to Claude's own session id (null when unknown). */
  resolveProviderSessionId: (sessionId: string) => string | null;
};

/** GET /:sessionId — is another bridge (e.g. claude-slack) driving this session right now? */
export function createSessionLockRouter(dependencies: SessionLockRouteDependencies): express.Router {
  const router = express.Router();

  router.get('/:sessionId', async (request, response, next) => {
    try {
      const sessionId = String(request.params.sessionId);
      // App ids map to the provider id; an unknown id is taken as a provider id
      // (sessions discovered from ~/.claude/projects use Claude's own id).
      const providerSessionId = dependencies.resolveProviderSessionId(sessionId) ?? sessionId;
      const state = await dependencies.lock.status(providerSessionId);
      response.json({
        sessionId,
        locked: state.locked,
        holder: state.locked ? describeHolder(state) : null,
        since: state.locked ? (state.reason === 'locked' ? state.holder?.at ?? null : state.updatedAt ?? null) : null,
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
