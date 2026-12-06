import express from 'express';

import { readResumeAfterWeekly, writeResumeAfterWeekly } from './limit-resume-settings.js';

/** naru: Settings > About reads and writes the weekly-limit resume switch here. */
export function createLimitResumeRouter(): express.Router {
  const router = express.Router();

  router.get('/', (_request, response) => {
    response.json({ resumeAfterWeekly: readResumeAfterWeekly() });
  });

  router.put('/', (request, response) => {
    const body = (request.body ?? {}) as { resumeAfterWeekly?: unknown };
    if (typeof body.resumeAfterWeekly !== 'boolean') {
      response.status(400).json({ error: 'resumeAfterWeekly must be a boolean' });
      return;
    }
    response.json({ resumeAfterWeekly: writeResumeAfterWeekly(body.resumeAfterWeekly) });
  });

  return router;
}
