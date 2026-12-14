import express from 'express';
import type { Request, Response } from 'express';

import type { MailboxService } from '@/modules/mailbox/mailbox.service.js';
import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

/**
 * naru (M16, docs/specs/channels.md): the mailbox screen's API. Hub-local — it is
 * in the hub router's LOCAL_ONLY list, so a body holding a project path is never
 * forwarded to the computer that owns that project.
 *
 * GET    /                      items, channels, connection state
 * POST   /config {url, key}     connect this hub to the user's mailbox Worker
 * POST   /poll                  fetch now (otherwise every minute)
 * POST   /channels {name, projectPath}   new channel → {id, url, key} (key shown once)
 * DELETE /channels/:id
 * POST   /channel-chat {projectPath}       new conversation that opens a channel (skill)
 * POST   /items/:id/start {instruction?} new conversation in the item's project
 * POST   /items/:id/done · /items/:id/reopen
 */

type AuthenticatedRequest = Request & { user?: { id?: number | string } };

function readUserId(request: Request): number {
  const userId = Number((request as AuthenticatedRequest).user?.id);
  if (!Number.isInteger(userId)) throw new AppError('Authenticated user is required.', { code: 'USER_REQUIRED', statusCode: 401 });
  return userId;
}

function readString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new AppError(`${field} is required.`, { code: 'INVALID_REQUEST_BODY', statusCode: 400 });
  return value.trim();
}

export function createMailboxRouter(service: MailboxService): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: '64kb' }));

  router.get('/', asyncHandler(async (_req: Request, res: Response) => {
    res.json(createApiSuccessResponse(service.view()));
  }));

  router.post('/config', asyncHandler(async (req: Request, res: Response) => {
    service.configure(readString(req.body?.url, 'url'), readString(req.body?.key, 'key'));
    await service.tick();
    res.json(createApiSuccessResponse(service.view()));
  }));

  router.post('/poll', asyncHandler(async (_req: Request, res: Response) => {
    await service.tick();
    res.json(createApiSuccessResponse(service.view()));
  }));

  router.post('/channels', asyncHandler(async (req: Request, res: Response) => {
    const made = await service.createChannel({ name: readString(req.body?.name, 'name'), projectPath: readString(req.body?.projectPath, 'projectPath'), userId: readUserId(req) });
    res.status(201).json(createApiSuccessResponse(made));
  }));

  router.delete('/channels/:id', asyncHandler(async (req: Request, res: Response) => {
    await service.removeChannel(String(req.params.id));
    res.json(createApiSuccessResponse({ removed: true }));
  }));

  router.post('/channel-chat', asyncHandler(async (req: Request, res: Response) => {
    const mode = typeof req.body?.permissionMode === 'string' && ['default', 'acceptEdits', 'bypassPermissions', 'plan'].includes(req.body.permissionMode) ? req.body.permissionMode : undefined;
    res.json(createApiSuccessResponse(await service.startSetupChat(readString(req.body?.projectPath, 'projectPath'), readUserId(req), mode)));
  }));

  router.post('/rules/:id/enabled', asyncHandler(async (req: Request, res: Response) => {
    res.json(createApiSuccessResponse({ changed: service.setRuleEnabled(String(req.params.id), req.body?.enabled === true) }));
  }));

  router.delete('/rules/:id', asyncHandler(async (req: Request, res: Response) => {
    res.json(createApiSuccessResponse({ removed: service.removeRule(String(req.params.id)) }));
  }));

  router.post('/auto', asyncHandler(async (req: Request, res: Response) => {
    service.setAutoPaused(req.body?.paused === true);
    res.json(createApiSuccessResponse(service.view()));
  }));

  router.post('/items/:id/start', asyncHandler(async (req: Request, res: Response) => {
    const instruction = typeof req.body?.instruction === 'string' ? req.body.instruction : null;
    res.json(createApiSuccessResponse(await service.start(String(req.params.id), readUserId(req), instruction)));
  }));

  router.post('/items/:id/done', asyncHandler(async (req: Request, res: Response) => {
    res.json(createApiSuccessResponse({ changed: service.done(String(req.params.id)) }));
  }));

  router.post('/items/:id/reopen', asyncHandler(async (req: Request, res: Response) => {
    res.json(createApiSuccessResponse({ changed: service.reopen(String(req.params.id)) }));
  }));

  return router;
}
