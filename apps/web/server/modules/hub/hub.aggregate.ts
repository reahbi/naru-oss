import type express from 'express';

import { isTestProjectPath } from '@/modules/database/index.js';
import { broadcastProjectsRefresh } from '@/modules/websocket/index.js';

import { answering } from './hub.health.js';
import { indexFromPayload, indexRemoteProjects, rememberOwner } from './hub.index.js';
import { listRemoteComputers, type RemoteComputer } from './hub.registry.js';
import { remoteJson } from './hub.relay.js';
import type { FetchLike } from './hub.tokens.js';
import { callerIsSignedIn, withoutHubToken } from './hub.routing.js';

/**
 * naru (M7): lists the screen shows across computers — projects (sidebar),
 * recent sessions (Cmd+K), running sessions and "Working now", work cards,
 * the flow map's day (M10 step 5) and every computer's schedules (M11). The local answer is merged with every reachable computer's answer;
 * remote rows carry computerId / computerName for the screen's label.
 */
type Merge = (local: any, remotes: Array<{ computer: RemoteComputer; body: any }>) => any;

const tag = <T extends Record<string, unknown>>(row: T, computer: RemoteComputer) => ({ ...row, computerId: computer.id, computerName: computer.name });

/** Every computer's GET /computer/status in one (the phone's badges). naru (sec-state): the voice secretary's first word merges with this too. */
export const mergeComputerStatus: Merge = (local, remotes) => MERGES['/computer/status'](local, remotes);

const MERGES: Record<string, Merge> = {
  '/projects': (local, remotes) => {
    if (!Array.isArray(local)) return local;
    const merged = [...local];
    for (const { computer, body } of remotes) {
      if (!Array.isArray(body)) continue;
      indexRemoteProjects(computer, body);
      merged.push(...body.map((project: Record<string, unknown>) => tag(project, computer)));
    }
    return merged;
  },
  '/projects/archived': (local, remotes) => {
    const projects = [...(local?.data?.projects ?? [])];
    for (const { computer, body } of remotes) {
      const remoteProjects = Array.isArray(body?.data?.projects) ? body.data.projects : [];
      indexRemoteProjects(computer, remoteProjects);
      projects.push(...remoteProjects.map((project: Record<string, unknown>) => tag(project, computer)));
    }
    return { ...local, data: { ...(local?.data ?? {}), projects } };
  },
  '/providers/sessions/archived': (local, remotes) => {
    const sessions = [...(local?.data?.sessions ?? [])];
    for (const { computer, body } of remotes) {
      for (const row of Array.isArray(body?.data?.sessions) ? body.data.sessions : []) {
        indexFromPayload(computer.id, row);
        sessions.push(tag(row, computer));
      }
    }
    sessions.sort((a, b) => String(b.lastActivity ?? b.updatedAt ?? '').localeCompare(String(a.lastActivity ?? a.updatedAt ?? '')));
    return { ...local, data: { ...(local?.data ?? {}), sessions } };
  },
  '/providers/sessions/recent': (local, remotes) => {
    const conversations = [...(local?.data?.conversations ?? [])];
    for (const { computer, body } of remotes) {
      for (const row of body?.data?.conversations ?? []) {
        indexFromPayload(computer.id, row);
        conversations.push(tag(row, computer));
      }
    }
    conversations.sort((a, b) => String(b.lastActivity ?? b.updatedAt ?? '').localeCompare(String(a.lastActivity ?? a.updatedAt ?? '')));
    return { ...local, data: { ...(local?.data ?? {}), conversations } };
  },
  '/providers/sessions/running': (local, remotes) => {
    const sessions = [...(local?.data?.sessions ?? [])];
    for (const { computer, body } of remotes) {
      for (const row of body?.data?.sessions ?? []) {
        indexFromPayload(computer.id, row);
        sessions.push(tag(row, computer));
      }
    }
    return { ...local, data: { ...(local?.data ?? {}), sessions } };
  },
  '/board/cards': (local, remotes) => {
    const cards = [...(local?.cards ?? [])];
    for (const { computer, body } of remotes) {
      for (const card of body?.cards ?? []) {
        indexFromPayload(computer.id, card);
        cards.push(tag(card, computer));
      }
    }
    return { ...local, cards };
  },
  // M10 (specs/flow.md §9): each computer makes its own work log; the hub only lays the days side by side.
  '/flow/day': (local, remotes) => {
    const sessions = [...(local?.sessions ?? [])];
    for (const { computer, body } of remotes) {
      for (const row of body?.sessions ?? []) {
        // A computer not yet updated still lists its naru-scratch test sessions; the hub leaves them out too.
        if (isTestProjectPath(row?.projectPath)) continue;
        indexFromPayload(computer.id, row);
        sessions.push(tag(row, computer));
      }
    }
    sessions.sort((a, b) => String(b.lastEndedAt ?? '').localeCompare(String(a.lastEndedAt ?? '')));
    return { ...local, sessions };
  },
  // M15 (specs/deck.md §4): every computer's deck rows side by side; the deck plugin seats them.
  '/deck/sessions': (local, remotes) => {
    const sessions = [...(local?.sessions ?? [])];
    for (const { computer, body } of remotes) {
      for (const row of body?.sessions ?? []) {
        indexFromPayload(computer.id, row);
        sessions.push(tag(row, computer));
      }
    }
    return { ...local, sessions };
  },
  // M11 (specs/everyday-flow.md §5.4): the "예약" list. Each row's id is indexed to its
  // computer, so DELETE /api/scheduled-messages/<id> on the hub reaches the one that sends it.
  '/scheduled-messages': (local, remotes) => {
    if (!Array.isArray(local?.data)) return local;
    const rows = [...local.data];
    for (const { computer, body } of remotes) {
      for (const row of Array.isArray(body?.data) ? body.data : []) {
        indexFromPayload(computer.id, row);
        rememberOwner(row?.id, computer.id);
        rows.push(tag(row, computer));
      }
    }
    rows.sort((a, b) => String(a.scheduledFor ?? '').localeCompare(String(b.scheduledFor ?? '')));
    return { ...local, data: rows };
  },
  '/computer/status': (local, remotes) => {
    const merged = {
      ...local,
      sessionsAwaitingApproval: [...(local?.sessionsAwaitingApproval ?? [])],
      sessionsRunning: [...(local?.sessionsRunning ?? [])],
      sessionsBackground: [...(local?.sessionsBackground ?? [])],
      sessionsFinishedUnread: [...(local?.sessionsFinishedUnread ?? [])],
    };
    for (const { computer, body } of remotes) {
      merged.sessionsAwaitingApproval.push(...(body?.sessionsAwaitingApproval ?? []));
      merged.sessionsRunning.push(...(body?.sessionsRunning ?? []));
      merged.sessionsBackground.push(...(body?.sessionsBackground ?? []));
      for (const row of body?.sessionsFinishedUnread ?? []) {
        indexFromPayload(computer.id, row);
        merged.sessionsFinishedUnread.push(tag(row, computer));
      }
    }
    merged.sessionsFinishedUnread.sort((a: { finishedAt?: string }, b: { finishedAt?: string }) => String(b.finishedAt ?? '').localeCompare(String(a.finishedAt ?? '')));
    merged.pendingApprovals = merged.sessionsAwaitingApproval.length;
    merged.runningSessions = merged.sessionsRunning.length;
    return merged;
  },
};

/** The local status the desktop app's rail asks for must stay local (it shows each computer's own badge). */
const isRailRequest = (request: express.Request) => request.query.scope === 'local';
/** One session's schedules live on the computer that has the session; routing sends the request there. */
const isOneSessionSchedules = (request: express.Request) => request.path === '/scheduled-messages' && typeof request.query.sessionId === 'string' && Boolean(request.query.sessionId);

/**
 * naru (history-loading §11 L1): how long a list waits for another computer
 * before it goes out without it. A computer that is off or still joining the
 * tailnet does not refuse — the request hangs until its 10 s (15 s on the
 * hub's first sign-in) limit — and the whole sidebar used to wait for it.
 * Answers on a quiet tailnet take 0.01–0.5 s (2026-11-15: a direct link 0.06 s,
 * a relayed (DERP) one 0.43 s, with a fresh sign-in 0.8 s).
 */
export const AGGREGATE_DEADLINE_MS = 1_500;
/**
 * A computer that is reliably slower on some list gets more time there: the
 * limit is 2.5x its last answer on that list, up to the 10 s request limit.
 * Otherwise a list that always takes 2 s on one computer would always go out
 * without it — and for the sidebar, every refresh would bring it back late again.
 */
const DEADLINE_FACTOR = 2.5;
const MAX_DEADLINE_MS = 10_000;
/** How often a computer left out of the sidebar is asked again, and for how long. */
export const RETURN_CHECK_MS = 5_000;
export const RETURN_CHECK_FOR_MS = 10 * 60_000;
/** A remote answer slower than this is logged even when it arrives (L0). */
const SLOW_REMOTE_MS = 1_000;

/**
 * naru (perf-lightweight stage 3): short TTL + in-flight deduplicated cache for hot
 * remote status lists (`/computer/status`, `/providers/sessions/running`). Multiple
 * concurrent clients (web sidebar, phone, Deck, secretary) share one remote fetch,
 * while live WebSocket events in `hub.chat.ts` and `hub.notify.ts` immediately
 * invalidate the affected computer so status transitions stay instant.
 */
export const REMOTE_STATUS_CACHE_TTL_MS = 4_000;
const CACHED_STATUS_PATHS = new Set(['/computer/status', '/providers/sessions/running']);
const remoteStatusCache = new Map<string, { at: number; body: unknown }>();
const remoteStatusInFlight = new Map<string, Promise<unknown>>();

export function invalidateRemoteStatusCache(computerId?: string): void {
  if (!computerId) {
    remoteStatusCache.clear();
    return;
  }
  const prefix = `${computerId}\0`;
  for (const key of remoteStatusCache.keys()) {
    if (key.startsWith(prefix)) remoteStatusCache.delete(key);
  }
}

type AggregateOptions = {
  /**
   * naru (security-hardening N5): the routes' own login check. With it, a list is merged
   * (and the other computers asked) only for a signed-in caller; anyone else gets the
   * local route's answer (401) and nothing leaves this computer. The server always passes it.
   */
  authenticate?: express.RequestHandler;
  fetchImpl?: FetchLike;
  deadlineMs?: number;
  returnCheckMs?: number;
  returnCheckForMs?: number;
  statusCacheTtlMs?: number;
  /** Tells every open screen to fetch the project list again (L2). */
  onComputerBack?: (computer: RemoteComputer) => void;
  log?: (line: string) => void;
};

const LATE = Symbol('late');

export function createHubAggregateMiddleware(options: AggregateOptions = {}): express.RequestHandler {
  const {
    authenticate,
    fetchImpl = fetch,
    deadlineMs = AGGREGATE_DEADLINE_MS,
    returnCheckMs = RETURN_CHECK_MS,
    returnCheckForMs = RETURN_CHECK_FOR_MS,
    statusCacheTtlMs = REMOTE_STATUS_CACHE_TTL_MS,
    onComputerBack = (computer) => broadcastProjectsRefresh(computer.id),
    log = (line) => console.log(line),
  } = options;

  /** Computers the last sidebar list went out without, being watched until they answer. */
  const missing = new Set<string>();
  /** Last answer time per computer and list. */
  const lastMs = new Map<string, number>();
  const deadlineFor = (computer: RemoteComputer, path: string) => {
    const last = lastMs.get(`${computer.id} ${path}`);
    return last === undefined ? deadlineMs : Math.min(MAX_DEADLINE_MS, Math.max(deadlineMs, last * DEADLINE_FACTOR));
  };

  // L0: one line for every remote list that failed, was late or was slow, with
  // the time, so "the other computer took ages after a restart" has numbers.
  const report = (computer: RemoteComputer, path: string, outcome: string, ms: number) => {
    log(`[hub] ${new Date().toISOString()} ${computer.name} ${path} ${outcome} ${Math.round(ms)}ms`);
  };

  const announceBack = (computer: RemoteComputer) => {
    if (!missing.delete(computer.id)) return;
    log(`[hub] ${new Date().toISOString()} ${computer.name} answers again: screens refresh the project list`);
    onComputerBack(computer);
  };

  // L2: a computer left out of the sidebar is asked again every few seconds
  // until it answers, then every screen fetches the list again. Before this it
  // stayed missing until the screen reloaded or one of its sessions changed.
  const watchForReturn = (computer: RemoteComputer, pending: Promise<unknown> | null) => {
    if (missing.has(computer.id)) return;
    missing.add(computer.id);
    if (pending) {
      void pending.then((answer) => { if (answer) announceBack(computer); });
    }
    const startedAt = Date.now();
    const check = () => {
      if (!missing.has(computer.id)) return;
      if (Date.now() - startedAt > returnCheckForMs) {
        missing.delete(computer.id);
        return;
      }
      // The registry entry as it is now: the computer may have been re-added.
      const current = listRemoteComputers().find((entry) => entry.id === computer.id) ?? computer;
      void remoteJson(current, '/api/computer/status?scope=local', fetchImpl)
        .then(() => announceBack(current), () => setTimeout(check, returnCheckMs).unref());
    };
    setTimeout(check, returnCheckMs).unref();
  };

  return (request, response, next) => {
    // Read once: Express puts the mount path back on `request.path` once this
    // middleware has called `next()`, before the remote answers come back.
    const listPath = request.path;
    const merge = request.method === 'GET' ? MERGES[listPath] : undefined;
    if (!merge) {
      next();
      return;
    }
    // No other computer: nothing to merge and nothing to check twice.
    if (!authenticate || listRemoteComputers().length === 0) {
      gather(request, response, next, listPath, merge);
      return;
    }
    // Before anything is asked of another computer (the lists, and the health probe
    // of one that is down): the caller's login.
    void callerIsSignedIn(authenticate, request).then((signedIn) => {
      if (signedIn) gather(request, response, next, listPath, merge);
      else next();
    }).catch(next);
  };

  function gather(request: express.Request, response: express.Response, next: express.NextFunction, listPath: string, merge: Merge) {
    const isSidebarList = listPath === '/projects';
    // A computer that just failed to answer is left out rather than waited for (hub.health.ts).
    const registered = listRemoteComputers();
    const computers = answering(registered, fetchImpl);
    if (isRailRequest(request) || isOneSessionSchedules(request)) {
      next();
      return;
    }
    if (isSidebarList) {
      for (const computer of registered) {
        if (!computers.includes(computer)) watchForReturn(computer, null);
      }
    }
    if (computers.length === 0) {
      next();
      return;
    }
    const target = withoutHubToken(request.originalUrl);
    const cacheableStatus = CACHED_STATUS_PATHS.has(listPath) && statusCacheTtlMs > 0;
    const remotesPromise = Promise.all(computers.map(async (computer) => {
      const cacheKey = `${computer.id}\0${target}`;
      if (cacheableStatus) {
        const hit = remoteStatusCache.get(cacheKey);
        if (hit && Date.now() - hit.at < statusCacheTtlMs) {
          return { computer, body: hit.body };
        }
      }
      const startedAt = performance.now();
      const loadRemote = () => {
        if (!cacheableStatus) return remoteJson(computer, target, fetchImpl);
        const existing = remoteStatusInFlight.get(cacheKey);
        if (existing) return existing;
        const created = remoteJson(computer, target, fetchImpl).then(
          (body) => {
            remoteStatusCache.set(cacheKey, { at: Date.now(), body });
            return body;
          },
          (error: unknown) => {
            remoteStatusCache.delete(cacheKey);
            throw error;
          },
        ).finally(() => {
          if (remoteStatusInFlight.get(cacheKey) === created) remoteStatusInFlight.delete(cacheKey);
        });
        remoteStatusInFlight.set(cacheKey, created);
        return created;
      };
      const answer = loadRemote().then(
        (body) => {
          const ms = performance.now() - startedAt;
          lastMs.set(`${computer.id} ${listPath}`, ms);
          if (ms > SLOW_REMOTE_MS) report(computer, listPath, 'slow', ms);
          // Back in a list before its own check noticed (the health probe let
          // it in again): every other open screen still lacks its projects.
          if (isSidebarList && missing.has(computer.id)) announceBack(computer);
          return { computer, body };
        },
        (error: unknown) => {
          report(computer, listPath, `failed (${(error as Error)?.message || error})`, performance.now() - startedAt);
          return null;
        },
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limitMs = deadlineFor(computer, listPath);
      const deadline = new Promise<typeof LATE>((resolve) => { timer = setTimeout(() => resolve(LATE), limitMs); });
      const first = await Promise.race([answer, deadline]);
      clearTimeout(timer);
      if (first === LATE) {
        report(computer, listPath, 'late, sent without it', limitMs);
        if (isSidebarList) watchForReturn(computer, answer);
        return null;
      }
      if (first === null && isSidebarList) watchForReturn(computer, null);
      return first;
    }));
    const originalJson = response.json.bind(response);
    response.json = ((body: unknown) => {
      if (response.statusCode >= 400) return originalJson(body);
      void remotesPromise
        .then((remotes) => originalJson(merge(body, remotes.filter(Boolean) as Array<{ computer: RemoteComputer; body: any }>)))
        .catch(() => originalJson(body));
      return response;
    }) as typeof response.json;
    next();
  }
}
