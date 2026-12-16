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

/** The computer a request names, from what the hub already knows (no request leaves this computer). */
function knownTargetFor(request: express.Request): RemoteComputer | null {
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
  return null;
}

/** Ids in the path that are neither local nor known: maybe a session just made elsewhere. */
const unknownPathIds = (request: express.Request): string[] => (request.path.match(UUID) ?? []).filter((id) => !isLocalId(id));

async function probeTargetFor(ids: string[], probe: (id: string) => Promise<RemoteComputer | null>): Promise<RemoteComputer | null> {
  for (const id of ids) {
    const owner = await probe(id);
    if (owner) return owner;
  }
  return null;
}

export async function remoteTargetFor(request: express.Request): Promise<RemoteComputer | null> {
  if (listRemoteComputers().length === 0) return null;
  return knownTargetFor(request) ?? probeTargetFor(unknownPathIds(request), probeSession);
}

/**
 * naru (security-hardening N5): whether the caller holds a valid hub login, asked of the
 * same `authenticate` the routes use but without answering — so a merge or a probe can
 * be skipped for a stranger while the local route still gives its own answer (401).
 */
export function callerIsSignedIn(authenticate: express.RequestHandler, request: express.Request): Promise<boolean> {
  return new Promise((resolve) => {
    const refuse = () => { resolve(false); return quiet; };
    const quiet: Record<string, unknown> = {
      locals: {},
      headersSent: false,
      setHeader: () => quiet,
      getHeader: () => undefined,
      status: () => quiet,
      json: refuse,
      send: refuse,
      end: refuse,
      sendStatus: refuse,
    };
    try {
      void Promise.resolve(authenticate(request, quiet as never, (error?: unknown) => resolve(!error))).catch(() => resolve(false));
    } catch {
      resolve(false);
    }
  });
}

/**
 * Paths that are always this computer's (login, hub admin, its own identity, notifications).
 * naru (security-hardening N5): the two tool bridges too (`naru-mcp`, `browser-use-mcp`) —
 * they take this computer's own bridge token, not a hub login, so a call whose arguments
 * named a session of another computer was sent to the relay and refused with 401.
 */
const LOCAL_ONLY = /^\/(auth|hub|mailbox|computer|naru-update|notification-snooze|notifications|settings|user|voice|voice-reply|assets|plugins|browser-use|naru-mcp|shared-settings|devices|device-connect|naru|theme|secretary|diag|agent)(\/|$)/;

export function createHubRoutingMiddleware(authenticate: express.RequestHandler): express.RequestHandler {
  return (request, response, next) => {
    if (LOCAL_ONLY.test(request.path) || listRemoteComputers().length === 0) {
      next();
      return;
    }
    // The hub relays only for a signed-in hub user.
    const relayTo = (computer: RemoteComputer) => {
      authenticate(request, response, () => {
        void relayHttp(computer, request, response, withoutHubToken(request.originalUrl));
      });
    };
    try {
      const known = knownTargetFor(request);
      if (known) {
        relayTo(known);
        return;
      }
      const unknownIds = unknownPathIds(request);
      if (unknownIds.length === 0) {
        next();
        return;
      }
      // naru (security-hardening N5): asking the other computers about an id is itself a
      // request to them, so it waits for the caller's login. Without one the request
      // stays local and the local route answers as it always did (401).
      void callerIsSignedIn(authenticate, request)
        .then((signedIn) => (signedIn ? probeTargetFor(unknownIds, probeSession) : null))
        .then((computer) => {
          if (computer) relayTo(computer);
          else next();
        })
        .catch(next);
    } catch (error) {
      next(error);
    }
  };
}
