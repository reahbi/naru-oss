// createTailscaleAuthRouter: used by the server entrypoint to mount POST /api/auth/tailscale (naru M3).
export { createTailscaleAuthRouter } from './tailscale-auth.routes.js';
export { checkTailscaleIdentity, parseOwnerLogins } from './tailscale-auth.service.js';
