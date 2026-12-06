import express from 'express';

import { snooze, SNOOZE_MINUTES, verifySnoozeToken, type SnoozedPayload } from './notification-snooze.service.js';

/**
 * POST /api/notification-snooze  { token, title, body, data }
 * Called by the service worker (no login token); the signed token is the check.
 */
export function createNotificationSnoozeRouter(): express.Router {
  const router = express.Router();
  router.post('/', express.json({ limit: '16kb' }), (request, response) => {
    const body = (request.body ?? {}) as { token?: string } & Partial<SnoozedPayload>;
    const tag = typeof body.data?.tag === 'string' ? body.data.tag : '';
    const userId = verifySnoozeToken(String(body.token ?? ''), tag);
    if (!userId) {
      console.warn('[naru] snooze refused: bad or expired token', { tag });
      response.status(403).json({ error: 'invalid snooze token' });
      return;
    }
    const data = { ...(body.data ?? {}) };
    delete (data as Record<string, unknown>).snooze;
    const { dueAt } = snooze(userId, { title: String(body.title ?? ''), body: String(body.body ?? ''), data }, SNOOZE_MINUTES);
    console.log('[naru] notification snoozed', { tag, dueAt });
    response.json({ ok: true, dueAt });
  });
  return router;
}
