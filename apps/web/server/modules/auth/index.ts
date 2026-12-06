// authRoutes: used by the server entrypoint to mount public authentication endpoints.
export { authRoutes } from './auth.module.js';

// authenticateToken: used by the server entrypoint to protect authenticated API modules.
export { authenticateToken } from './auth.middleware.js';
// authenticateWebSocket: used by WebSocket setup to verify connection tokens.
export { authenticateWebSocket } from './auth.middleware.js';
// validateApiKey: used by the server entrypoint for optional API-wide key validation.
export { validateApiKey } from './auth.middleware.js';
// generateToken: used by naru's Tailscale identity login (POST /api/auth/tailscale) to issue the same JWT.
export { generateToken } from './auth.middleware.js';
// lock-policy: optional local password lock settings read by tailscale-auth and auth routes.
export { LOCK_POLICY_CONFIG_KEY, readLockPolicy } from './lock-policy.js';
