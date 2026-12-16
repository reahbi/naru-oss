import express from 'express';

import { checkTailscaleIdentity, type TailscaleIdentityPolicy } from './tailscale-auth.service.js';

type AuthUser = { id: number | bigint; username: string };

export type TailscaleAuthDependencies = {
  policy: () => TailscaleIdentityPolicy;
  /** The single CloudCLI user the JWT is issued for. */
  getUser: () => AuthUser | undefined;
  generateToken: (user: AuthUser, opts?: { deviceId?: string | null }) => string;
  touchLastLogin: (userId: number) => void;
  /** naru (one-settings): the hub introduces itself (`X-Naru-Hub-Origin`) when it signs in here. */
  learnHub?: (origin: unknown) => void;
  /** naru (2026-12-04): true when password lock is on and Tailscale browser bypass is disabled. */
  shouldRequirePassword?: () => boolean;
  /**
   * naru sec-devices: when the body carries `device{id, name, platform, appVersion}`, the device is added to the hub's device list and gets a device token.
   * A revoked device, or the tailnet address a revoked device used, gets 403 DEVICE_REVOKED. Without `device` the token is the old kind, as before.
   */
  devices?: {
    tailscaleLogin(raw: unknown, addr: string | null): { ok: true; device: { id: string; name: string; role: string | null } } | { ok: false; code: 'DEVICE_REVOKED' | 'DEVICE_INVALID' };
  };
};

/** POST / — a JWT for this computer when the request carries an owner's Tailscale identity. */
export function createTailscaleAuthRouter(dependencies: TailscaleAuthDependencies): express.Router {
  const router = express.Router();

  router.post('/', (request, response) => {
    const decision = checkTailscaleIdentity(request.headers, dependencies.policy());
    if (!decision.ok) {
      console.warn('[naru] Tailscale identity login refused:', decision.reason, {
        forwardedFor: request.headers['x-forwarded-for'] ?? null,
        hasIdentity: Boolean(request.headers['tailscale-user-login']),
      });
      response.status(403).json({ success: false, error: { code: 'TAILSCALE_IDENTITY_REFUSED', message: decision.reason } });
      return;
    }
    const user = dependencies.getUser();
    if (!user) {
      response.status(409).json({ success: false, error: { code: 'AUTH_NOT_SET_UP', message: 'Create the login account on this computer first.' } });
      return;
    }
    // Hub-to-computer server relay (X-Naru-Hub-Origin) keeps working even when
    // browser Tailscale bypass is turned off; remote browsers fall back to unlock.
    const isHubRelay = Boolean(request.headers['x-naru-hub-origin']);
    if (!isHubRelay && dependencies.shouldRequirePassword?.()) {
      response.status(403).json({
        success: false,
        error: { code: 'LOCK_PASSWORD_REQUIRED', message: 'Password lock is enabled on this computer.' },
      });
      return;
    }
    // naru sec-devices: when a device was sent, add it to the list and issue a device token (the `dev` claim)
    const rawDevice = (request.body as { device?: unknown } | undefined)?.device;
    let device: { id: string; name: string; role: string | null } | null = null;
    let deviceError: string | null = null;
    if (rawDevice !== undefined && dependencies.devices) {
      const forwarded = request.headers['x-forwarded-for'];
      const addr = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim() || null;
      const r = dependencies.devices.tailscaleLogin(rawDevice, addr);
      if (!r.ok && r.code === 'DEVICE_REVOKED') {
        console.warn('[naru] Tailscale login refused: device revoked on the hub');
        response.status(403).json({ success: false, error: { code: 'DEVICE_REVOKED', message: 'This device was removed on the hub. Pair it again with a new code.' } });
        return;
      }
      // A malformed device field falls back to an old-style token (sign-in is not broken)
      if (r.ok) device = { id: r.device.id, name: r.device.name, role: r.device.role };
      else deviceError = r.code;
    }
    dependencies.learnHub?.(request.headers['x-naru-hub-origin']);
    dependencies.touchLastLogin(Number(user.id));
    response.json({
      success: true,
      user: { id: user.id, username: user.username },
      token: dependencies.generateToken(user, { deviceId: device?.id ?? null }),
      via: 'tailscale',
      login: decision.login,
      ...(device ? { device } : {}),
      ...(deviceError ? { deviceError } : {}),
    });
  });

  return router;
}
