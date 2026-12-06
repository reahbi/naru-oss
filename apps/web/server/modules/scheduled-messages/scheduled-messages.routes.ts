import express from 'express';
import type { Request, Response } from 'express';

import { dismissInterruptedWork, listInterruptedWork } from '@/modules/rate-limit-resume/index.js';
import { projectsDb } from '@/modules/database/index.js';
import { resolveNewChatProvider, sessionsService } from '@/modules/providers/index.js';
import { withScheduleTitle } from '@/modules/scheduled-messages/schedule-time.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';
import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

type AuthenticatedRequest = Request & { user?: { id?: number | string } };

function readUserId(request: Request): number {
  const userId = Number((request as AuthenticatedRequest).user?.id);
  if (!Number.isInteger(userId)) {
    throw new AppError('Authenticated user is required.', {
      code: 'USER_REQUIRED',
      statusCode: 401,
    });
  }
  return userId;
}

function readString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(`${field} is required.`, {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }
  return value;
}

const router = express.Router();

router.get(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : '';
    const userId = readUserId(req);
    res.json(createApiSuccessResponse(
      sessionId
        ? scheduledMessagesService.listForSession(userId, sessionId)
        // naru (M11): pending and missed, each flagged `serverCreated` so screens can hide naru's own resumes.
        : scheduledMessagesService.listOpen(userId),
    ));
  }),
);

router.post(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = scheduledMessagesService.schedule({
      userId: readUserId(req),
      sessionId: readString(body.sessionId, 'sessionId'),
      content: readString(body.content, 'content'),
      options: body.options,
      // naru (M11): a daily/weekday `repeat` may leave the first time to the server.
      scheduledFor: body.repeat && body.scheduledFor === undefined ? null : readString(body.scheduledFor, 'scheduledFor'),
      repeatEveryMinutes: body.repeatEveryMinutes,
      repeat: body.repeat,
      maxRuns: body.maxRuns,
    });
    res.status(201).json(createApiSuccessResponse(result));
  }),
);

// naru (일정 화면, 2026-11-09): a schedule of its own, in a new conversation of a project.
// The project folder in the body is what sends this to the computer that has the project.
router.post(
  '/new-chat',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const userId = readUserId(req);
    const content = readString(body.content, 'content');
    const title = typeof body.title === 'string' ? body.title : undefined;
    const projectPath = readString(body.projectPath, 'projectPath');
    if (!projectsDb.getProjectPath(projectPath)) {
      throw new AppError('That project is not on this computer.', {
        code: 'PROJECT_NOT_FOUND',
        statusCode: 404,
      });
    }
    const timing = {
      content,
      options: withScheduleTitle({}, title),
      scheduledFor: body.repeat && body.scheduledFor === undefined ? null : readString(body.scheduledFor, 'scheduledFor'),
      repeatEveryMinutes: body.repeatEveryMinutes,
      repeat: body.repeat,
      maxRuns: body.maxRuns,
    };
    // Checked before the conversation exists, so a bad form leaves no empty conversation behind.
    scheduledMessagesService.validate(timing);
    const session = sessionsService.createAppSession(await resolveNewChatProvider(userId), projectPath, title?.trim() || content);
    res.status(201).json(createApiSuccessResponse(scheduledMessagesService.schedule({
      userId,
      sessionId: session.sessionId,
      ...timing,
    })));
  }),
);

// naru (M12, specs/handoff.md §5.4 D): background work a server stop cut off, per session.
router.get(
  '/interrupted',
  asyncHandler(async (req: Request, res: Response) => {
    readUserId(req);
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : null;
    res.json(createApiSuccessResponse(listInterruptedWork(sessionId)));
  }),
);

router.delete(
  '/interrupted/:sessionId',
  asyncHandler(async (req: Request, res: Response) => {
    readUserId(req);
    res.json(createApiSuccessResponse({ dismissed: dismissInterruptedWork(readString(req.params.sessionId, 'sessionId')) }));
  }),
);

router.patch(
  '/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    res.json(createApiSuccessResponse(scheduledMessagesService.update(readUserId(req), readString(req.params.id, 'id'), {
      content: readString(body.content, 'content'),
      options: body.options,
      scheduledFor: body.repeat && body.scheduledFor === undefined ? null : readString(body.scheduledFor, 'scheduledFor'),
      repeatEveryMinutes: body.repeatEveryMinutes,
      repeat: body.repeat,
      maxRuns: body.maxRuns,
    })));
  }),
);

router.post(
  '/:id/pause',
  asyncHandler(async (req: Request, res: Response) => {
    const paused = (req.body as Record<string, unknown> | undefined)?.paused !== false;
    res.json(createApiSuccessResponse(scheduledMessagesService.setPaused(readUserId(req), readString(req.params.id, 'id'), paused)));
  }),
);

router.delete(
  '/:id',
  asyncHandler(async (req: Request, res: Response) => {
    scheduledMessagesService.cancel(readUserId(req), readString(req.params.id, 'id'));
    res.json(createApiSuccessResponse({ cancelled: true }));
  }),
);

export default router;
