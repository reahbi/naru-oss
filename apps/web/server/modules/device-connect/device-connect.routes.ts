import express from 'express';

import type { RemoteComputer } from '@/modules/hub/hub.registry.js';

import { discoverNaruPeers, openThisComputer, readDeviceConnectStatus, type DeviceConnectDependencies } from './device-connect.service.js';

export type DeviceConnectRouteDependencies = DeviceConnectDependencies & {
  /** The computers this hub already lists (relayed and update-only). */
  added: () => RemoteComputer[];
  fetchImpl?: typeof fetch;
  /** Ends this process so its supervisor starts it again with the new .env. */
  restart: () => void;
};

/**
 * Mounted at /api/device-connect behind login (naru-kit §6.5 ⑧).
 * GET  /status              Tailscale here, serve, .env keys → one next step
 * GET  /discover            naru on the other devices of this tailnet (for the hub's "add a computer")
 * POST /open-this-computer  serve this server on the tailnet, add the .env keys, restart
 */
export function createDeviceConnectRouter(dependencies: DeviceConnectRouteDependencies): express.Router {
  const router = express.Router();

  router.get('/status', async (_request, response) => {
    try {
      response.json(await readDeviceConnectStatus(dependencies));
    } catch (error) {
      response.status(500).json({ error: (error as Error)?.message || String(error) });
    }
  });

  router.get('/discover', async (_request, response) => {
    try {
      response.json(await discoverNaruPeers({ tailscale: dependencies.tailscale, added: dependencies.added, fetchImpl: dependencies.fetchImpl }));
    } catch (error) {
      response.status(500).json({ error: (error as Error)?.message || String(error) });
    }
  });

  router.post('/open-this-computer', async (_request, response) => {
    let restartAfterAnswer = false;
    try {
      const result = await openThisComputer(dependencies, () => { restartAfterAnswer = true; });
      if (restartAfterAnswer) response.on('finish', () => setTimeout(dependencies.restart, 500));
      response.status(result.status).json(result.body);
    } catch (error) {
      response.status(500).json({ state: 'failed', code: 'error', detail: (error as Error)?.message || String(error) });
    }
  });

  return router;
}

/**
 * The default restart: the same graceful shutdown as a SIGTERM from the OS
 * (it freezes running work for turn recovery, then exits); launchd KeepAlive or
 * the Windows task loop starts the server again. A shutdown that hangs is cut off.
 */
export function restartThroughSupervisor(): void {
  console.log('[naru] device-connect: restarting so the new .env applies');
  setTimeout(() => process.exit(1), 20_000).unref();
  // emit, not process.kill: on Windows a signal to oneself ends the process without running handlers.
  if (!process.emit('SIGTERM', 'SIGTERM')) process.exit(1);
}
