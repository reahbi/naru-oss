import fs from 'node:fs';

import type { NaruUpdate, NaruVersion } from './naru-update.service.js';

/**
 * naru (2026-11-22): one click updates every computer. The hub remembers the
 * commit the user last updated to, and brings any computer that is behind it
 * up to it once that computer answers again — a laptop that slept through the
 * click, or one whose update stopped half way. Only the other computers: the
 * hub never restarts itself without the button.
 */

type Computer = { id: string; name: string; origin: string };

export type RemoteUpdateDependencies = {
  update: NaruUpdate;
  remoteJson: <T>(computer: Computer, path: string) => Promise<T>;
  remoteRequest: (computer: Computer, path: string, init: { method?: string; headers?: Record<string, string>; body?: RequestInit['body']; timeoutMs?: number }) => Promise<Response>;
};

export type RemoteUpdateResult = { status: number; body: Record<string, unknown> };

/**
 * A release hub (docs/specs/update-release.md §5): sends another computer this hub's copy of the
 * release bundle for its platform with the signed manifest; that computer checks both itself.
 */
async function sendRelease(dependencies: RemoteUpdateDependencies, computer: Computer, version: NaruVersion): Promise<RemoteUpdateResult> {
  const { update } = dependencies;
  const { manifest, error } = await update.releaseSource.latest();
  if (!manifest) return { status: 503, body: { error: error || 'The release list cannot be read.', errorCode: 'feed' } };
  if (version.kind !== 'release' && !version.migratable) {
    return { status: 409, body: { error: `${computer.name} runs naru from its own git folder; update it on that computer.`, errorCode: 'git-under-release-hub' } };
  }
  if (!version.platform) return { status: 409, body: { error: `${computer.name} runs a naru from before release updates; update it once on that computer.`, errorCode: 'old-naru' } };
  const current = version.release?.version;
  if (current && (await update.releaseSource.compare(manifest.version, current)) <= 0) {
    return { status: 200, body: { started: false, upToDate: true } };
  }
  const asset = await update.releaseSource.assetFor(version.platform);
  const upstream = await dependencies.remoteRequest(computer, '/api/naru-update/apply-release', {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      'x-naru-manifest': asset.manifestBytes.toString('base64'),
      'x-naru-manifest-sig': asset.signature,
    },
    body: fs.readFileSync(asset.file),
    timeoutMs: 30 * 60_000,
  });
  const body = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: upstream.ok ? 202 : upstream.status, body: upstream.ok ? { started: true, version: asset.version } : body };
}

/** Sends another computer the commits it misses (or only a restart) and starts its update there. */
export async function updateRemoteComputer(dependencies: RemoteUpdateDependencies, computer: Computer, known?: NaruVersion): Promise<RemoteUpdateResult> {
  const { update } = dependencies;
  const version = known ?? await dependencies.remoteJson<NaruVersion>(computer, '/api/naru-update/version');
  if (update.kind?.() === 'release') return sendRelease(dependencies, computer, version);
  const { behind, ahead } = await update.compare(version.commit);
  if (behind === null) {
    return { status: 409, body: { error: `${computer.name} runs a commit this hub does not have (${version.commit.slice(0, 7)}).` } };
  }
  if (ahead && behind) {
    return { status: 409, body: { error: `${computer.name} has ${ahead} commit(s) that origin/main does not; update it by hand.` } };
  }
  if (!behind && !version.restartNeeded) return { status: 200, body: { started: false, upToDate: true } };
  const bundle = behind ? await update.bundleSince(version.commit) : null;
  try {
    const upstream = await dependencies.remoteRequest(computer, '/api/naru-update/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: bundle ? fs.readFileSync(bundle) : new Uint8Array(0),
      timeoutMs: 120_000,
    });
    const body = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: upstream.ok ? 202 : upstream.status, body: upstream.ok ? { started: true, commits: behind } : body };
  } finally {
    if (bundle) fs.rmSync(bundle, { force: true });
  }
}

export const FOLLOW_KEY = 'naru_update_follow';
/** A release version (0.4.2) rather than a commit. */
const isVersionGoal = (value: string) => /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(value);
/** Tries per computer and goal: an update that keeps failing waits for the button. */
const MAX_TRIES = 3;

export type UpdateFollowerDependencies = RemoteUpdateDependencies & {
  store: { get: (key: string) => string | null | undefined; set: (key: string, value: string) => void };
  remoteComputers: () => Computer[];
  log?: (line: string) => void;
};

export function createUpdateFollower(dependencies: UpdateFollowerDependencies) {
  const { update, store } = dependencies;
  const log = dependencies.log ?? ((line: string) => console.log(`[naru-update] ${line}`));
  const tries = new Map<string, number>();
  let ticking = false;

  /** The commit every computer should run, once the user has updated to it. */
  const goal = (): string | null => {
    const value = store.get(FOLLOW_KEY);
    return typeof value === 'string' && (/^[0-9a-f]{40}$/i.test(value) || isVersionGoal(value)) ? value : null;
  };

  /** Called when the user presses Update on the hub: the latest becomes the goal. */
  async function remember(): Promise<void> {
    const { target } = await update.target();
    const value = update.kind?.() === 'release' ? target?.version : target?.commit;
    if (!value) return;
    store.set(FOLLOW_KEY, value);
    tries.clear(); // a press is a fresh go, also for a computer whose catch-up failed before
  }

  /** Whether this computer should be updated toward the goal now. */
  async function due(version: NaruVersion, target: string): Promise<boolean> {
    const run = version.update;
    // Its own update is under way (also while it waits for running turns).
    if (run && (run.state === 'running' || run.state === 'restarting')) return false;
    if (isVersionGoal(target)) {
      if (version.kind === 'release' && version.release?.version) return (await update.releaseSource.compare(target, version.release.version)) > 0;
      return Boolean(version.migratable);
    }
    const { behind, ahead } = await update.between(version.commit, target);
    if (behind === null || ahead) return false;
    if (behind > 0) return true;
    // At the goal on disk but still on the old server: an update toward it stopped before the restart.
    return version.restartNeeded && run?.state === 'failed' && run.to === target;
  }

  /** One pass over the other computers. Unreachable ones are tried again on the next pass. */
  async function tick(): Promise<string[]> {
    const target = goal();
    if (!target || ticking) return [];
    ticking = true;
    const started: string[] = [];
    try {
      for (const computer of dependencies.remoteComputers()) {
        const key = `${computer.id}:${target}`;
        if ((tries.get(key) ?? 0) >= MAX_TRIES) continue;
        let version: NaruVersion;
        try {
          version = await dependencies.remoteJson<NaruVersion>(computer, '/api/naru-update/version');
          if (typeof version?.commit !== 'string') continue;
        } catch {
          continue; // asleep, off, or a naru from before Settings > Update
        }
        try {
          if (!(await due(version, target))) continue;
          tries.set(key, (tries.get(key) ?? 0) + 1);
          const result = await updateRemoteComputer(dependencies, computer, version);
          if (result.status === 202) {
            started.push(computer.id);
            log(`${computer.name}: catching up from ${version.commit.slice(0, 7)} to ${target.slice(0, 7)}`);
          } else if (result.status >= 400) {
            log(`${computer.name}: could not catch up (${String(result.body.error ?? result.status)})`);
          }
        } catch (error) {
          log(`${computer.name}: could not catch up (${(error as Error).message || error})`);
        }
      }
    } finally {
      ticking = false;
    }
    return started;
  }

  return { goal, remember, tick };
}

export type UpdateFollower = ReturnType<typeof createUpdateFollower>;
