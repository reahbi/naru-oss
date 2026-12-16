import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { appConfigDb, getConnection } from '@/modules/database/index.js';

/**
 * naru (M6, MILESTONES "미루기", "snooze"): "Remind me in 1 hour" on a push notification.
 * The service worker has no login token, so each push carries a short signed
 * token naming the user and the notification tag; the worker posts it back with
 * the notification it is snoozing, and the payload is pushed again when due.
 */
export const SNOOZE_MINUTES = 60;
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PAYLOAD_CHARS = 8_000;

function secret(): Buffer {
  let value = appConfigDb.get('naru_snooze_secret');
  if (!value) {
    value = randomBytes(32).toString('hex');
    appConfigDb.set('naru_snooze_secret', value);
  }
  return Buffer.from(value, 'hex');
}

const sign = (body: string) => createHmac('sha256', secret()).update(body).digest('base64url');

export function createSnoozeToken(userId: number | string, tag: string, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ u: String(userId), t: tag, e: now + TOKEN_TTL_MS })).toString('base64url');
  return `${body}.${sign(body)}`;
}

/** The user id the token was made for, when it is genuine, unexpired and for this tag. */
export function verifySnoozeToken(token: string, tag: string, now = Date.now()): string | null {
  const [body, mac] = String(token ?? '').split('.');
  if (!body || !mac) return null;
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { u?: string; t?: string; e?: number };
    if (claims.t !== tag || typeof claims.e !== 'number' || claims.e < now || !claims.u) return null;
    return claims.u;
  } catch {
    return null;
  }
}

export type SnoozedPayload = { title: string; body: string; data: Record<string, unknown> };

export function snooze(userId: string | number, payload: SnoozedPayload, minutes = SNOOZE_MINUTES, now = Date.now()) {
  const text = JSON.stringify({ title: String(payload.title ?? '').slice(0, 300), body: String(payload.body ?? '').slice(0, 1000), data: payload.data ?? {} });
  if (text.length > MAX_PAYLOAD_CHARS) throw new Error('payload too large');
  const dueAt = new Date(now + minutes * 60_000).toISOString();
  getConnection().prepare('INSERT INTO naru_snoozed_notifications (user_id, payload, due_at) VALUES (?, ?, ?)').run(Number(userId), text, dueAt);
  return { dueAt };
}

/** Removes and returns the snoozes whose time has come. */
export function claimDueSnoozes(now = Date.now()): Array<{ userId: number; payload: SnoozedPayload }> {
  const db = getConnection();
  const cutoff = new Date(now).toISOString();
  const rows = db.transaction(() => {
    const due = db.prepare('SELECT id, user_id, payload FROM naru_snoozed_notifications WHERE due_at <= ? ORDER BY due_at').all(cutoff) as Array<{ id: number; user_id: number; payload: string }>;
    if (due.length) db.prepare(`DELETE FROM naru_snoozed_notifications WHERE id IN (${due.map(() => '?').join(',')})`).run(...due.map((row) => row.id));
    return due;
  })();
  return rows.map((row) => ({ userId: row.user_id, payload: JSON.parse(row.payload) as SnoozedPayload }));
}
