import express from 'express';

import { projectsDb, sessionsDb } from '@/modules/database/index.js';

import { presentCard as present, presentCards } from './board.present.js';
import type { BoardService } from './board.service.js';

export type BoardRouteDependencies = {
  board: BoardService;
  isRegisteredProjectPath: (projectPath: string | null | undefined) => boolean;
  /** Starts a turn on the session from the server (used for the review card's short reply). */
  sendReply: (input: { sessionId: string; userId: number | null; content: string; options: Record<string, unknown> }) => Promise<{ started: boolean; error: string | null }>;
  /** Approvals and questions waiting in this session's run (same data chat.subscribe returns). */
  pendingApprovals: (sessionId: string) => unknown[];
  /** Answers one of them (same path as chat.permission-response). */
  resolveApproval: (requestId: string, decision: { allow: boolean; updatedInput?: unknown; message?: string }) => void;
  /** Makes a new app session in a project (same path as the composer's first message). */
  createSession: (provider: string, projectPath: string, firstMessage: string) => string;
};

type RequestWithUser = express.Request & { user?: { id?: number | string; userId?: number | string } };

/**
 * GET    /cards?projectId=      the board (pinned → state → recent activity)
 * GET    /cards/:sessionId      one card (404 when the session has none)
 * POST   /cards/:sessionId      make a card for an existing session ("Make a card")
 * PATCH  /cards/:sessionId      edit purpose / done criteria / closer (locks them)
 * POST   /cards/:sessionId/done | /reopen | /pin
 * POST   /cards/:sessionId/reply  a short answer, sent as the session's next turn
 * POST   /cards/:sessionId/read         mark the ended turn as seen (sidebar "Finished")
 * POST   /cards/:sessionId/new-session  a new session (and card) from this card's purpose; the tab then sends `message` via /reply
 */
export function createBoardRouter(dependencies: BoardRouteDependencies): express.Router {
  const router = express.Router();
  const { board } = dependencies;

  router.get('/cards', (request, response) => {
    const projectId = typeof request.query.projectId === 'string' ? request.query.projectId : '';
    const projectPath = projectId ? projectsDb.getProjectPathById(projectId) : null;
    if (projectId && !projectPath) {
      response.status(404).json({ error: 'Project not found' });
      return;
    }
    const rawDays = typeof request.query.recentDays === 'string' ? Number(request.query.recentDays) : NaN;
    const recentDays = Number.isFinite(rawDays) && rawDays > 0 ? Math.min(365, Math.floor(rawDays)) : null;
    const list = board.listCards(projectPath, recentDays ? { recentDays } : undefined);
    response.json({ cards: presentCards(list, { isRegisteredProjectPath: dependencies.isRegisteredProjectPath }) });
  });

  router.get('/cards/:sessionId', (request, response) => {
    const card = board.getCard(String(request.params.sessionId));
    if (!card) {
      response.status(404).json({ error: 'No card for this session' });
      return;
    }
    response.json({ card: present(card) });
  });

  router.post('/cards/:sessionId', (request, response) => {
    const sessionId = String(request.params.sessionId);
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      response.status(404).json({ error: 'Session not found' });
      return;
    }
    if (!dependencies.isRegisteredProjectPath(session.project_path)) {
      response.status(409).json({ error: 'Add the project first; cards belong to registered projects.' });
      return;
    }
    const card = board.ensureCard(sessionId, { projectPath: session.project_path, purpose: session.custom_name || null });
    response.json({ card: present(card) });
  });

  router.patch('/cards/:sessionId', (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const pick = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : undefined);
    const card = board.editCard(String(request.params.sessionId), { purpose: pick('purpose'), doneCriteria: pick('doneCriteria'), closer: pick('closer') });
    if (!card) {
      response.status(404).json({ error: 'No card for this session' });
      return;
    }
    response.json({ card: present(card) });
  });

  const action = (name: 'done' | 'reopen') => (request: express.Request, response: express.Response) => {
    const sessionId = String(request.params.sessionId);
    const card = name === 'done' ? board.markDone(sessionId) : board.reopen(sessionId);
    if (!card) {
      response.status(404).json({ error: 'No card for this session' });
      return;
    }
    response.json({ card: present(card) });
  };
  router.post('/cards/:sessionId/done', action('done'));
  router.post('/cards/:sessionId/reopen', action('reopen'));

  // naru: the session was opened (or dismissed from the sidebar's "Finished"). A session without a card is fine.
  router.post('/cards/:sessionId/read', (request, response) => {
    const card = board.markRead(String(request.params.sessionId));
    response.json({ card: card ? present(card) : null });
  });

  router.post('/cards/:sessionId/pin', (request, response) => {
    const card = board.setPinned(String(request.params.sessionId), Boolean((request.body ?? {}).pinned));
    if (!card) {
      response.status(404).json({ error: 'No card for this session' });
      return;
    }
    response.json({ card: present(card) });
  });

  router.get('/cards/:sessionId/pending', (request, response) => {
    response.json({ pending: dependencies.pendingApprovals(String(request.params.sessionId)) });
  });

  // Answer a question or approve/deny a tool from the board (kanban.md §3).
  router.post('/cards/:sessionId/answer', (request, response) => {
    const sessionId = String(request.params.sessionId);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const requestId = typeof body.requestId === 'string' ? body.requestId : '';
    const pending = dependencies.pendingApprovals(sessionId) as Array<{ requestId?: string }>;
    if (!requestId || !pending.some((entry) => entry.requestId === requestId)) {
      response.status(404).json({ error: 'That request is no longer waiting.' });
      return;
    }
    dependencies.resolveApproval(requestId, {
      allow: body.allow === true,
      ...(body.updatedInput !== undefined ? { updatedInput: body.updatedInput } : {}),
      ...(typeof body.message === 'string' ? { message: body.message } : {}),
    });
    response.json({ success: true });
  });

  router.post('/cards/:sessionId/new-session', (request, response, next) => {
    try {
      const card = board.getCard(String(request.params.sessionId));
      if (!card || !card.projectPath || !dependencies.isRegisteredProjectPath(card.projectPath)) {
        response.status(404).json({ error: 'No card in a registered project for this session' });
        return;
      }
      if (!card.purpose) {
        response.status(400).json({ error: 'Give the card a purpose first.' });
        return;
      }
      const provider = sessionsDb.getSessionById(card.sessionId)?.provider || 'claude';
      const message = card.doneCriteria ? `${card.purpose}\n\nDone when: ${card.doneCriteria}` : card.purpose;
      const sessionId = dependencies.createSession(provider, card.projectPath, message);
      // The new card starts with the old card's purpose, criteria, closer, locks and run options.
      // The turn is not started here: the tab opens the session first and then sends `message`
      // through /reply, so it is already watching when the run starts.
      board.ensureCard(sessionId, { projectPath: card.projectPath, purpose: card.purpose, doneCriteria: card.doneCriteria, closer: card.closer, locks: card.locks, lastRunOptions: card.lastRunOptions ?? null });
      response.status(201).json({ sessionId, message });
    } catch (error) {
      next(error);
    }
  });

  router.post('/cards/:sessionId/reply', async (request, response, next) => {
    try {
      const sessionId = String(request.params.sessionId);
      const card = board.getCard(sessionId);
      const content = typeof request.body?.content === 'string' ? request.body.content.trim() : '';
      if (!card) {
        response.status(404).json({ error: 'No card for this session' });
        return;
      }
      if (!content) {
        response.status(400).json({ error: 'Write a reply first.' });
        return;
      }
      const user = (request as RequestWithUser).user;
      const userId = Number(user?.id ?? user?.userId) || null;
      const result = await dependencies.sendReply({ sessionId, userId, content: content.slice(0, 20_000), options: card.lastRunOptions ?? {} });
      response.status(result.started ? 202 : 409).json(result);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
