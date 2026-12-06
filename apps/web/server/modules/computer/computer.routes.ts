import express from 'express';
import type { RequestHandler } from 'express';

import { readComputerInfo, updateComputerInfo, type ComputerConfigStore } from './computer.service.js';

export type ComputerRouteDependencies = {
  store: ComputerConfigStore;
  version: string;
  authenticateToken: RequestHandler;
  /** App session ids with an approval or question waiting. */
  sessionsAwaitingApproval: () => string[];
  /** App session ids with a turn running (naru's own runs, and a Claude CLI mid-turn). */
  runningSessions: () => string[] | Promise<string[]>;
  /** naru (M14): app session ids whose turn ended but whose background agents, workflows or commands still run. */
  backgroundSessions?: () => string[];
  /** Sessions whose turn ended and which nobody has opened since, newest first (sidebar "Finished"). */
  /** naru: true on the hub (it has other computers registered); the desktop app opens quick ask there. */
  isHub?: () => boolean;
  finishedUnread?: () => Array<{ sessionId: string; projectPath: string | null; title: string | null; finishedAt: string; outcome: string; state: string }>;
};

export type ComputerStatusDependencies = Pick<ComputerRouteDependencies, 'sessionsAwaitingApproval' | 'runningSessions' | 'backgroundSessions' | 'finishedUnread'>;

/**
 * The body of GET /status. naru (sec-state): the voice secretary's first word counts from this same
 * function, so its numbers and the phone's badges come from one place.
 */
export async function readComputerStatus(dependencies: ComputerStatusDependencies) {
  const awaiting = dependencies.sessionsAwaitingApproval();
  const running = await dependencies.runningSessions();
  const background = (dependencies.backgroundSessions?.() ?? []).filter((id) => !running.includes(id));
  return {
    pendingApprovals: awaiting.length,
    runningSessions: running.length,
    sessionsAwaitingApproval: awaiting,
    sessionsRunning: running,
    sessionsBackground: background,
    // naru (M14): a session still working (its turn, or its background work)
    // is not "finished" yet — it showed in both groups at once.
    sessionsFinishedUnread: (dependencies.finishedUnread?.() ?? [])
      .filter((row) => !running.includes(row.sessionId) && !background.includes(row.sessionId)),
  };
}

/**
 * GET /           this computer's id, name, icon, platform, version, hub (no login: used to add a computer)
 * PATCH /         rename, change the icon, or set a computer's rail syllable (login)
 * GET /status     approvals waiting, sessions running and finished-but-unread sessions (login)
 */
export function createComputerRouter(dependencies: ComputerRouteDependencies): express.Router {
  const router = express.Router();

  router.get('/', (_request, response) => {
    response.json({ ...readComputerInfo(dependencies.store, dependencies.version), hub: Boolean(dependencies.isHub?.()) });
  });

  router.patch('/', dependencies.authenticateToken, (request, response) => {
    updateComputerInfo(dependencies.store, (request.body ?? {}) as Record<string, unknown>);
    response.json(readComputerInfo(dependencies.store, dependencies.version));
  });

  router.get('/status', dependencies.authenticateToken, async (_request, response) => {
    response.json(await readComputerStatus(dependencies));
  });

  return router;
}
