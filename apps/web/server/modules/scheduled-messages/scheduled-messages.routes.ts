import express from 'express';
import type { Request, Response } from 'express';

import { dismissInterruptedWork, listInterruptedWork } from '@/modules/rate-limit-resume/index.js';
import { projectsDb, scheduledMessagesDb, sessionsDb } from '@/modules/database/index.js';
import { isProviderReady, resolveNewChatProvider, sessionsService } from '@/modules/providers/index.js';
import {
  newChatScheduleTarget,
  placeSchedule,
  readModelChoice,
  readScheduleModels,
  RUN_MODEL_ONLY,
  writeScheduleModels,
  type ModelChoice,
} from '@/modules/scheduled-messages/schedule-models.js';
import { withScheduleTitle } from '@/modules/scheduled-messages/schedule-time.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';
import { runScheduleNow } from '@/modules/scheduled-messages/services/scheduled-message-dispatcher.service.js';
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

/**
 * naru (2026-12-10, schedule-models.ts): a screen names a model for a schedule as `modelChoice`
 * ({ provider, model }); absent or null means none was named. The model a composer happens to be on is
 * not a choice, so `model` and `effort` in a screen's options are dropped, as are naru's own marks.
 */
function readNamedChoice(value: unknown): ModelChoice | null {
  if (value === undefined || value === null || value === '') return null;
  const choice = readModelChoice(value);
  if (!choice) {
    throw new AppError('modelChoice must be { provider, model }.', { code: 'INVALID_SCHEDULE_MODEL', statusCode: 400 });
  }
  return choice;
}

const SCREEN_DROPPED_OPTIONS = ['model', 'effort', RUN_MODEL_ONLY, 'naruSchedule', 'naruAuto', 'naruAutoAttempt', 'naruScheduledFrom', 'naruFallbackSessionId'];

function screenOptions(value: unknown): Record<string, unknown> {
  const options = value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
  for (const key of SCREEN_DROPPED_OPTIONS) delete options[key];
  return options;
}

const router = express.Router();

// naru (2026-12-10): Settings › Schedules — the 1st and 2nd model (kept on this computer, shared through the hub).
router.get(
  '/settings',
  asyncHandler(async (req: Request, res: Response) => {
    readUserId(req);
    res.json(createApiSuccessResponse(readScheduleModels()));
  }),
);

router.put(
  '/settings',
  asyncHandler(async (req: Request, res: Response) => {
    readUserId(req);
    res.json(createApiSuccessResponse(writeScheduleModels(req.body)));
  }),
);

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
    const userId = readUserId(req);
    const sessionId = readString(body.sessionId, 'sessionId');
    const content = readString(body.content, 'content');
    const named = readNamedChoice(body.modelChoice);
    const timing = {
      content,
      // naru (M11): a daily/weekday `repeat` may leave the first time to the server.
      scheduledFor: body.repeat && body.scheduledFor === undefined ? null : readString(body.scheduledFor, 'scheduledFor'),
      repeatEveryMinutes: body.repeatEveryMinutes,
      repeat: body.repeat,
      maxRuns: body.maxRuns,
    };
    // Checked before a model of another AI opens a new conversation for it.
    scheduledMessagesService.validate(timing);
    const placement = await placeSchedule({ sessionId, named, firstMessage: content });
    const result = scheduledMessagesService.schedule({
      userId,
      sessionId: placement.sessionId,
      options: {
        ...screenOptions(body.options),
        ...placement.options,
        ...(placement.conversation === 'new' ? { naruScheduledFrom: sessionId } : {}),
      },
      sessionMode: body.sessionMode === 'fresh' ? 'fresh' : 'reuse',
      worktreeEnabled: body.worktreeEnabled === true,
      ...timing,
    });
    res.status(201).json(createApiSuccessResponse({ ...result, runsOn: placement.runsOn, conversation: placement.conversation }));
  }),
);

// naru (schedule screen, 2026-11-09): a schedule of its own, in a new conversation of a project.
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
    const named = readNamedChoice(body.modelChoice);
    const timing = {
      content,
      scheduledFor: body.repeat && body.scheduledFor === undefined ? null : readString(body.scheduledFor, 'scheduledFor'),
      repeatEveryMinutes: body.repeatEveryMinutes,
      repeat: body.repeat,
      maxRuns: body.maxRuns,
    };
    // Checked before the conversation exists, so a bad form leaves no empty conversation behind.
    scheduledMessagesService.validate(timing);
    // naru (2026-12-10): the model picked on the form, else Settings › Schedules › 1st model, else the new-chat AI.
    const target = await newChatScheduleTarget(userId, named, {
      ready: (provider) => isProviderReady(provider),
      newChatProvider: (owner) => resolveNewChatProvider(owner),
    });
    const session = sessionsService.createAppSession(target.provider, projectPath, title?.trim() || content);
    res.status(201).json(createApiSuccessResponse(scheduledMessagesService.schedule({
      userId,
      sessionId: session.sessionId,
      options: withScheduleTitle(target.options, title),
      sessionMode: body.sessionMode === 'fresh' ? 'fresh' : 'reuse',
      worktreeEnabled: body.worktreeEnabled === true,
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
    const id = readString(req.params.id, 'id');
    res.json(createApiSuccessResponse(scheduledMessagesService.update(readUserId(req), id, {
      content: readString(body.content, 'content'),
      options: body.modelChoice === undefined ? body.options : withEditedModel(id, body.options, readNamedChoice(body.modelChoice)),
      scheduledFor: body.repeat && body.scheduledFor === undefined ? null : readString(body.scheduledFor, 'scheduledFor'),
      repeatEveryMinutes: body.repeatEveryMinutes,
      repeat: body.repeat,
      maxRuns: body.maxRuns,
      ...(body.sessionMode === 'fresh' || body.sessionMode === 'reuse' ? { sessionMode: body.sessionMode } : {}),
      ...(typeof body.worktreeEnabled === 'boolean' ? { worktreeEnabled: body.worktreeEnabled } : {}),
    })));
  }),
);

/**
 * naru (2026-12-10): a schedule's model changed on the schedule screen. Only a model of the conversation's
 * own AI can be picked there (another AI would need a new conversation); null goes back to the
 * conversation's model.
 */
function withEditedModel(id: string, rawOptions: unknown, choice: ModelChoice | null): Record<string, unknown> {
  const options = rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)
    ? { ...(rawOptions as Record<string, unknown>) }
    : {};
  delete options.model;
  delete options.effort;
  delete options[RUN_MODEL_ONLY];
  if (!choice) return options;
  const row = scheduledMessagesDb.getById(id);
  const provider = row ? sessionsDb.getSessionById(row.session_id)?.provider : null;
  if (provider !== choice.provider) {
    throw new AppError('Pick a model of this conversation\'s AI, or make a new schedule for another AI.', {
      code: 'SCHEDULE_MODEL_OTHER_AI',
      statusCode: 400,
    });
  }
  return { ...options, model: choice.model, [RUN_MODEL_ONLY]: true };
}

router.post(
  '/:id/pause',
  asyncHandler(async (req: Request, res: Response) => {
    const paused = (req.body as Record<string, unknown> | undefined)?.paused !== false;
    res.json(createApiSuccessResponse(scheduledMessagesService.setPaused(readUserId(req), readString(req.params.id, 'id'), paused)));
  }),
);

// naru (T5): recent run history for a schedule (zero-cost flow summaries).
router.get(
  '/:id/runs',
  asyncHandler(async (req: Request, res: Response) => {
    const limitRaw = Number(req.query.limit);
    const limit = Number.isInteger(limitRaw) && limitRaw > 0 && limitRaw <= 50 ? limitRaw : 15;
    res.json(createApiSuccessResponse(scheduledMessagesService.listRuns(readUserId(req), readString(req.params.id, 'id'), limit)));
  }),
);

// naru (T5): trigger one immediate test run without shifting the next scheduled slot.
router.post(
  '/:id/run-now',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(createApiSuccessResponse(await runScheduleNow(readUserId(req), readString(req.params.id, 'id'))));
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
