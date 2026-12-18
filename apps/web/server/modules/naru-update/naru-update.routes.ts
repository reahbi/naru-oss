import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import express from 'express';

import { updateRemoteComputer, type UpdateFollower } from './naru-update.follow.js';
import type { NaruUpdate, NaruVersion } from './naru-update.service.js';

type Computer = { id: string; name: string; origin: string };
type RequestWithUser = express.Request & { user?: { id?: number | string; userId?: number | string; username?: string }; deviceId?: string | null };

export type NaruUpdateRouteDependencies = {
  update: NaruUpdate;
  /** This computer's id and name (Settings > This computer). */
  localComputer: () => { id: string; name: string };
  /** The other computers this hub shows (empty on a computer that is not the hub). */
  remoteComputers: () => Computer[];
  remoteJson: <T>(computer: Computer, path: string, timeoutMs?: number) => Promise<T>;
  remoteRequest: (computer: Computer, path: string, init: { method?: string; headers?: Record<string, string>; body?: RequestInit["body"]; timeoutMs?: number }) => Promise<Response>;
  /** A login token for the updater, which waits for running turns through the status API. */
  issueToken: (user: NonNullable<RequestWithUser['user']>, deviceId?: string | null) => string;
  /** The hub: brings the other computers to the version the user last updated to (naru-update.follow.ts). */
  follower?: UpdateFollower;
  /**
   * True when this computer fetches its own clone's origin: the hub, or a computer on its own (no hub
   * has introduced itself — a fresh open-source install). A computer under a hub gets bundles instead.
   * Default: only the hub.
   */
  checksOrigin?: () => boolean;
};

export type ComputerUpdateRow = {
  id: string;
  name: string;
  isLocal: boolean;
  reachable: boolean;
  /** False when the computer runs a naru from before Settings > Update (update it once by hand). */
  supported: boolean;
  /** True when `/status?scope=local` has not queried this remote computer yet (the client loads it via `/computer/:id`). */
  pending?: boolean;
  version: NaruVersion | null;
  behind: number | null;
  ahead: number | null;
  error?: string;
};

/** Status check per remote computer: online peers answer in ~50-300 ms; offline Tailscale peers blackhole SYN. */
const STATUS_REMOTE_TIMEOUT_MS = 6_000;

/**
 * GET  /version       this computer's naru commit and its last update run
 * GET  /status        every computer this one shows (the hub: itself + the others) against origin/main;
 *                     ?fetch=1 fetches GitHub first; ?scope=local returns this computer right away and marks
 *                     the others pending so the screen can load them one by one via /computer/:id
 * GET  /computer/:id  one computer's row (this computer or a remote one)
 * POST /run           { computerId } update one computer: this one from origin/main, another by sending it a bundle
 * POST /apply         (another computer, from the hub) body = git bundle, or empty to rebuild and restart only
 */
export function createNaruUpdateRouter(dependencies: NaruUpdateRouteDependencies): express.Router {
  const router = express.Router();
  const { update } = dependencies;
  const tokenFor = (request: express.Request) => {
    const authed = request as RequestWithUser;
    if (!authed.user) throw Object.assign(new Error('Login required'), { status: 401 });
    return dependencies.issueToken(authed.user, authed.deviceId ?? null);
  };
  const send = (response: express.Response, error: unknown) => {
    const status = Number((error as { status?: number }).status) || 500;
    response.status(status).json({ error: (error as Error).message || String(error) });
  };

  const localRow = async (): Promise<ComputerUpdateRow> => {
    const local = await update.version();
    const me = dependencies.localComputer();
    return { id: me.id, name: me.name, isLocal: true, reachable: true, supported: true, version: local, ...(await update.compare(local.commit)) };
  };

  const remoteRow = async (computer: Computer): Promise<ComputerUpdateRow> => {
    try {
      const version = await dependencies.remoteJson<NaruVersion>(computer, '/api/naru-update/version', STATUS_REMOTE_TIMEOUT_MS);
      if (typeof version?.commit !== 'string') throw new Error('not a naru update answer');
      return { id: computer.id, name: computer.name, isLocal: false, reachable: true, supported: true, version, ...(await update.compare(version.commit)) };
    } catch (error) {
      const message = (error as Error).message || String(error);
      // It answers but runs a naru from before this page: 404, or the screen's HTML for an unknown path.
      const oldNaru = /HTTP 404|Unexpected token|not valid JSON|not a naru update answer/.test(message);
      return { id: computer.id, name: computer.name, isLocal: false, reachable: oldNaru, supported: !oldNaru, version: null, behind: null, ahead: null, error: message };
    }
  };

  const pendingRow = (computer: Computer): ComputerUpdateRow => ({
    id: computer.id,
    name: computer.name,
    isLocal: false,
    reachable: false,
    supported: true,
    pending: true,
    version: null,
    behind: null,
    ahead: null,
  });

  router.get('/version', async (_request, response) => {
    try {
      response.json(await update.version());
    } catch (error) {
      send(response, error);
    }
  });

  router.get('/status', async (request, response) => {
    try {
      const remotes = dependencies.remoteComputers();
      const isHub = remotes.length > 0;
      const checksOrigin = dependencies.checksOrigin ? dependencies.checksOrigin() : isHub;
      const { target, fetchError } = await update.target({ fetch: checksOrigin && request.query.fetch === '1' });
      const rows: ComputerUpdateRow[] = [await localRow()];
      if (request.query.scope === 'local') {
        rows.push(...remotes.map(pendingRow));
      } else {
        rows.push(...(await Promise.all(remotes.map(remoteRow))));
      }
      response.json({ isHub, checksOrigin, channel: update.channel ?? 'git', kind: update.kind?.() ?? 'git', target, fetchError, follow: isHub ? dependencies.follower?.goal() ?? null : null, computers: rows });
    } catch (error) {
      send(response, error);
    }
  });

  router.get('/computer/:id', async (request, response) => {
    try {
      const id = String(request.params.id ?? '');
      const me = dependencies.localComputer();
      if (id === me.id) {
        response.json(await localRow());
        return;
      }
      const computer = dependencies.remoteComputers().find((item) => item.id === id);
      if (!computer) {
        response.status(404).json({ error: 'Unknown computer' });
        return;
      }
      response.json(await remoteRow(computer));
    } catch (error) {
      send(response, error);
    }
  });

  router.post('/run', async (request, response) => {
    try {
      const computerId = String(request.body?.computerId ?? '');
      const me = dependencies.localComputer();
      // The hub: whatever was pressed, every computer follows to this version (also the ones off now).
      if (dependencies.remoteComputers().length > 0) await dependencies.follower?.remember().catch(() => undefined);
      if (!computerId || computerId === me.id) {
        // A release install updates from the release feed.
        if (update.kind?.() === 'release') {
          update.start({ token: tokenFor(request) });
          response.status(202).json({ started: true });
          return;
        }
        // A public git install on its own moves to a release install, when a release is reachable.
        const checksOrigin = dependencies.checksOrigin ? dependencies.checksOrigin() : dependencies.remoteComputers().length > 0;
        if (checksOrigin && (await update.isMigratable?.()) && (await update.target()).target?.version) {
          update.start({ migrate: true, token: tokenFor(request) });
          response.status(202).json({ started: true, migrate: true });
          return;
        }
        // Fast-forward only when origin/main has commits this clone lacks and it has none of its own;
        // otherwise (e.g. the Mac you develop on, ahead of origin) rebuild and restart into what is on disk.
        const local = await update.version();
        const { behind, ahead } = await update.compare(local.commit);
        update.start({ ref: behind && !ahead ? 'origin/main' : 'HEAD', token: tokenFor(request) });
        response.status(202).json({ started: true });
        return;
      }
      const computer = dependencies.remoteComputers().find((item) => item.id === computerId);
      if (!computer) {
        response.status(404).json({ error: 'Unknown computer' });
        return;
      }
      const result = await updateRemoteComputer(dependencies, computer);
      response.status(result.status).json(result.body);
    } catch (error) {
      send(response, error);
    }
  });

  router.post('/apply', express.raw({ type: 'application/octet-stream', limit: '500mb' }), (request, response) => {
    try {
      const token = tokenFor(request);
      const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
      if (update.isBusy()) {
        response.status(409).json({ error: 'An update is already running on this computer.' });
        return;
      }
      if (body.length > 0) {
        const file = path.join(os.tmpdir(), 'naru-update-received.bundle');
        fs.writeFileSync(file, body);
        update.start({ bundle: file, token });
      } else {
        update.start({ ref: 'HEAD', token });
      }
      response.status(202).json({ started: true });
    } catch (error) {
      send(response, error);
    }
  });

  /**
   * (another computer, from a release hub) body = this computer's release bundle,
   * x-naru-manifest = the signed manifest (base64), x-naru-manifest-sig = its signature.
   * The updater checks the signature and the bundle's SHA-256 before using either.
   */
  router.post('/apply-release', express.raw({ type: 'application/octet-stream', limit: '2gb' }), async (request, response) => {
    try {
      const token = tokenFor(request);
      const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
      const manifest = Buffer.from(String(request.headers['x-naru-manifest'] ?? ''), 'base64');
      const signature = String(request.headers['x-naru-manifest-sig'] ?? '');
      if (!body.length || !manifest.length || !signature) {
        response.status(400).json({ error: 'A release bundle and its signed manifest are required.' });
        return;
      }
      if (update.isBusy()) {
        response.status(409).json({ error: 'An update is already running on this computer.' });
        return;
      }
      const migrate = update.kind?.() !== 'release';
      if (migrate && !(await update.isMigratable())) {
        response.status(409).json({ error: 'This computer runs naru from its own git folder; update it here.', errorCode: 'git-under-release-hub' });
        return;
      }
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-release-received-'));
      const files = { asset: path.join(dir, 'bundle.tar.gz'), manifest: path.join(dir, 'manifest.json'), signature: path.join(dir, 'manifest.json.sig') };
      fs.writeFileSync(files.asset, body);
      fs.writeFileSync(files.manifest, manifest);
      fs.writeFileSync(files.signature, signature);
      update.start({ token, releaseFiles: files, migrate });
      response.status(202).json({ started: true });
    } catch (error) {
      send(response, error);
    }
  });

  return router;
}
