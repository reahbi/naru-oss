import type { NextFunction, Request, Response } from 'express';
import type { VerifyClientCallbackAsync } from 'ws';

import type { AccessPolicy } from './access-guard.service.js';

/** Express middleware: rejects requests whose Host or Origin is not ours with 403. */
export function createAccessGuardMiddleware(policy: AccessPolicy) {
  return (request: Request, response: Response, next: NextFunction) => {
    const decision = policy.check(request.headers);
    if (decision.allowed) {
      next();
      return;
    }
    console.warn('[naru] Rejected HTTP request:', request.method, request.path, '-', decision.reason);
    response.status(403).json({ error: 'Forbidden' });
  };
}

/**
 * Wraps the WebSocket `verifyClient` hook. Upgrade requests skip Express
 * middleware, so the same Host/Origin check runs here before authentication.
 */
export function guardWebSocketVerifyClient<Info extends Parameters<VerifyClientCallbackAsync>[0]>(
  policy: AccessPolicy,
  verify: (info: Info) => boolean,
) {
  return (info: Info, callback: Parameters<VerifyClientCallbackAsync>[1]) => {
    const decision = policy.check(info.req.headers);
    if (!decision.allowed) {
      console.warn('[naru] Rejected WebSocket upgrade:', info.req.url?.split('?')[0], '-', decision.reason);
      callback(false, 403, 'Forbidden');
      return;
    }
    callback(verify(info), 401, 'Unauthorized');
  };
}
