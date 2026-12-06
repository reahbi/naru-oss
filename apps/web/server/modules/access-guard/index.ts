// createAccessPolicy: used by the server entrypoint to build the Host/Origin allow-list (naru, PLAN §8).
export { createAccessPolicy, normalizeTsHost } from './access-guard.service.js';
export type { AccessPolicy } from './access-guard.service.js';
// createAccessGuardMiddleware: used by the server entrypoint before every HTTP route.
// guardWebSocketVerifyClient: used by the WebSocket gateway before upgrade authentication.
export { createAccessGuardMiddleware, guardWebSocketVerifyClient } from './access-guard.middleware.js';
