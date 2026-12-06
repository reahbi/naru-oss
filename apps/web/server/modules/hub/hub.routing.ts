import type express from 'express';

import { projectsDb, scheduledMessagesDb, sessionsDb } from '@/modules/database/index.js';

import { answering } from './hub.health.js';
import { indexFromPayload, noteMiss, ownerOf, ownerOfPath, recentlyMissed, UUID } from './hub.index.js';
import { findRemoteComputer, listRemoteComputers, type RemoteComputer } from './hub.registry.js';
import { relayHttp, remoteJson } from './hub.relay.js';

/**
 * naru (M7): the Mac hub serves every computer's sessions from one origin
 * without the screen knowing. A request that names a remote session or project —
 * a UUID in the path, query or JSON body, or a project folder of another computer
 * — is relayed there as the hub; everything else stays local.
 */
const isLocalId = (id: string) => Boolean(sessionsDb.getSessionById(id) || projectsDb.getProjectById?.(id) || scheduledMessagesDb.getById(id));
const PATH_KEYS = ['projectPath', 'workspacePath', 'cwd', 'path', 'filePath', 'projectRoot'];

function collectStrings(value: unknown, out: string[], depth = 0) {
  if (depth > 3 || out.length > 200) return;
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => collectStrings(item, out, depth + 1));
  else if (value && typeof value === 'object') Object.values(value).forEach((item) => collectStrings(item, out, depth + 1));
}

/** Asks the other computers whether a session id is theirs (a session made there a moment ago). */
async function probeSession(id: string): Promise<RemoteComputer | null> {
  if (recentlyMissed(id)) return null;
  const computers = answering(listRemoteComputers());
  const found = await Promise.all(computers.map(async (computer) => {
    try {
      await remoteJson(computer, `/api/providers/sessions/${encodeURIComponent(id)}`);
      return computer;
    } catch {
      return null;
    }
  }));
  const owner = found.find(Boolean) ?? null;
  if (owner) indexFromPayload(owner.id, { sessionId: id });
  else noteMiss(id);
  return owner;
}

/** The browser's Mac token (EventSource puts it in ?token=) never goes to another computer. */
export function withoutHubToken(originalUrl: string): string {
  const url = new URL(originalUrl, 'http://hub.local');
  url.searchParams.delete('token');
  return `${url.pathname}${url.search}`;
}

export async function remoteTargetFor(request: express.Request): Promise<RemoteComputer | null> {
  if (listRemoteComputers().length === 0) return null;
  const candidates: string[] = [];
  const pathIds = request.path.match(UUID) ?? [];
  collectStrings(request.query, candidates);
  if (request.body && typeof request.body === 'object') collectStrings(request.body, candidates);
  const ids = [...pathIds, ...candidates.flatMap((value) => value.match(UUID) ?? [])];
  for (const id of ids) {
    const owner = ownerOf(id);
    if (owner) return findRemoteComputer(owner);
  }
  const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
  for (const key of PATH_KEYS) {
    const value = (body[key] ?? request.query[key]) as unknown;
    if (typeof value === 'string' && value) {
      const owner = ownerOfPath(value);
      if (owner) return findRemoteComputer(owner);
    }
  }
  // An id in the path that is neither local nor known: maybe a session just made elsewhere.
  for (const id of pathIds) {
    if (!isLocalId(id)) {
      const owner = await probeSession(id);
      if (owner) return owner;
    }
  }
  return null;
}

/** Paths that are always this computer's (login, hub admin, its own identity, notifications). */
const LOCAL_ONLY = /^\/(auth|hub|mailbox|computer|naru-update|notification-snooze|notifications|settings|user|voice|voice-reply|assets|plugins|browser-use|session-locks|shared-settings)(\/|$)/;

export function createHubRoutingMiddleware(authenticate: express.RequestHandler): express.RequestHandler {
  return (request, response, next) => {
    if (LOCAL_ONLY.test(request.path) || listRemoteComputers().length === 0) {
      next();
      return;
    }
    void remoteTargetFor(request).then((computer) => {
      if (!computer) {
        next();
        return;
      }
      // The hub relays only for a signed-in hub user.
      authenticate(request, response, () => {
        void relayHttp(computer, request, response, withoutHubToken(request.originalUrl));
      });
    }).catch(next);
  };
}
