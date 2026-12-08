import type { RemoteComputer } from './hub.registry.js';

/**
 * naru (M7): which computer owns an id or a project folder. Filled from the
 * gathered project lists and from events relayed from other computers; ids are
 * UUIDs, so a remote id never collides with a local one.
 */
const owners = new Map<string, string>(); // projectId | sessionId -> computerId
const folders = new Map<string, string>(); // project folder -> computerId
const misses = new Map<string, number>(); // ids known not to be remote, with expiry
const projectFolders = new Map<string, string>(); // remote projectId -> its folder (phone-isolation: is it a test project?)

export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function rememberOwner(id: string | null | undefined, computerId: string) {
  if (id) {
    owners.set(id.toLowerCase(), computerId);
    misses.delete(id.toLowerCase());
  }
}

export function rememberFolder(folder: string | null | undefined, computerId: string) {
  if (folder) folders.set(folder, computerId);
}

export function ownerOf(id: string): string | null {
  return owners.get(id.toLowerCase()) ?? null;
}

/** The computer whose project folder contains this path (longest match). */
export function ownerOfPath(candidate: string): string | null {
  let best: [string, string] | null = null;
  for (const [folder, computerId] of folders) {
    if ((candidate === folder || candidate.startsWith(folder.endsWith('\\') || folder.endsWith('/') ? folder : `${folder}${folder.includes('\\') ? '\\' : '/'}`)) && (!best || folder.length > best[0].length)) {
      best = [folder, computerId];
    }
  }
  return best ? best[1] : null;
}

/** Another computer's project folder by its id (from the gathered project lists), or null. */
export function remoteProjectFolder(projectId: string): string | null {
  return projectFolders.get(projectId.toLowerCase()) ?? null;
}

export function noteMiss(id: string, ttlMs = 30_000) {
  misses.set(id.toLowerCase(), Date.now() + ttlMs);
}

export function recentlyMissed(id: string): boolean {
  const until = misses.get(id.toLowerCase());
  return Boolean(until && until > Date.now());
}

/** Indexes a remote project list (GET /api/projects of another computer). */
export function indexRemoteProjects(computer: RemoteComputer, projects: Array<Record<string, any>>) {
  for (const project of projects) {
    rememberOwner(project.projectId, computer.id);
    rememberFolder(project.fullPath || project.path, computer.id);
    if (project.projectId && (project.fullPath || project.path)) projectFolders.set(String(project.projectId).toLowerCase(), String(project.fullPath || project.path));
    for (const session of Array.isArray(project.sessions) ? project.sessions : []) rememberOwner(session.id || session.sessionId, computer.id);
  }
}

/** Learns ids from any relayed JSON (events, responses). */
export function indexFromPayload(computerId: string, payload: unknown, depth = 0) {
  if (!payload || typeof payload !== 'object' || depth > 4) return;
  if (Array.isArray(payload)) {
    for (const item of payload.slice(0, 500)) indexFromPayload(computerId, item, depth + 1);
    return;
  }
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (typeof value === 'string' && (key === 'sessionId' || key === 'projectId' || key === 'appSessionId')) rememberOwner(value, computerId);
    else if (value && typeof value === 'object') indexFromPayload(computerId, value, depth + 1);
  }
}
