/**
 * The HTTP gate for a sandbox phone (phone-isolation, test-device.ts). One is placed at the very front of `/api` (before the hub passes a request
 * on to another computer), so the routes that change sessions and projects are checked in one table here rather than each being changed.
 * A route not in the table, and a device that is not a sandbox phone (old tokens and the web included), pass straight through.
 *
 * - `session`: a sandbox phone changes only test sessions. For a real session: 403 `{ error, code: TEST_DEVICE_REAL_SESSION }`.
 * - `quiet`: for a real session nothing is changed and the answer is 200 (read marks: a sandbox phone opening a session must not clear
 *   the "finished" mark on a phone in real use).
 * - `global`: settings everyone shares. For a sandbox phone: 403 `{ error, code: TEST_DEVICE_GLOBAL_SETTING }`.
 * - `create`: makes a new session. For a sandbox phone the session in the answer is recorded as a test session (an answer relayed from another
 *   computer has the same body).
 */
import type express from 'express';

import { projectsDb, scheduledMessagesDb } from '@/modules/database/index.js';

import {
  isTestDeviceId,
  isTestProject,
  isTestSession,
  noteSessionCreated,
  TEST_DEVICE_CODE,
  testDeviceMessage,
  TEST_DEVICE_SETTINGS_CODE,
  testDeviceSettingsMessage,
} from './test-device.js';

type Req = express.Request & { deviceId?: string | null };
type Lookups = {
  speechSession?: (speechId: string) => string | null;
  /** The folder of a project that is not on this computer (another computer's), from the list the hub gathered */
  projectFolder?: (projectId: string) => string | null;
};

type Rule =
  | { method: string; re: RegExp; kind: 'session' | 'quiet'; target: (m: RegExpMatchArray, req: Req, look: Lookups) => string | null; quietBody?: unknown }
  | { method: string; re: RegExp; kind: 'project'; target: (m: RegExpMatchArray) => string | null }
  | { method: string; re: RegExp; kind: 'global'; own?: (m: RegExpMatchArray, req: Req) => boolean }
  | { method: string; re: RegExp; kind: 'create' };

const at = (i: number) => (m: RegExpMatchArray) => (m[i] ? decodeURIComponent(m[i]) : null);
const bodySession = (_m: RegExpMatchArray, req: Req) => (typeof req.body?.sessionId === 'string' ? req.body.sessionId : null);
const scheduleSession = (m: RegExpMatchArray) => scheduledMessagesDb.getById(decodeURIComponent(m[1]))?.session_id ?? null;
const S = '([^/]+)';

export const TEST_DEVICE_RULES: Rule[] = [
  // Providers: a session's model, thinking level, name, archive, delete, restore / everyone's default model
  { method: 'POST', re: new RegExp(`^/providers/[^/]+/sessions/${S}/(?:active-model|active-effort)$`), kind: 'session', target: at(1) },
  { method: 'PUT', re: /^\/providers\/[^/]+\/models\/default$/, kind: 'global' },
  { method: 'POST', re: /^\/providers\/sessions$/, kind: 'create' },
  { method: 'POST', re: new RegExp(`^/providers/sessions/${S}/fork$`), kind: 'create' },
  { method: 'POST', re: new RegExp(`^/providers/sessions/${S}/restore$`), kind: 'session', target: at(1) },
  { method: 'PUT', re: new RegExp(`^/providers/sessions/${S}$`), kind: 'session', target: at(1) },
  { method: 'DELETE', re: new RegExp(`^/providers/sessions/${S}$`), kind: 'session', target: at(1) },
  // Cards (kanban): a read mark passes quietly; the rest is refused for a real session. A new session from a card is a test session
  { method: 'POST', re: new RegExp(`^/board/cards/${S}/read$`), kind: 'quiet', target: at(1), quietBody: { card: null } },
  { method: 'POST', re: new RegExp(`^/board/cards/${S}/new-session$`), kind: 'create' },
  { method: 'POST', re: new RegExp(`^/board/cards/${S}(?:/(?:done|reopen|pin|answer|reply))?$`), kind: 'session', target: at(1) },
  { method: 'PATCH', re: new RegExp(`^/board/cards/${S}$`), kind: 'session', target: at(1) },
  // Flow: touching a session, everyone's flow settings, rebuilding the morning briefing (briefing_ready goes to every phone)
  { method: 'POST', re: new RegExp(`^/flow/sessions/${S}/(?:retitle|done|answer|reply)$`), kind: 'session', target: at(1) },
  { method: 'PUT', re: /^\/flow\/settings$/, kind: 'global' },
  { method: 'PUT', re: /^\/flow\/briefing\/settings$/, kind: 'global' },
  { method: 'POST', re: /^\/flow\/briefing\/rebuild$/, kind: 'global' },
  // Projects: star, show, name, archive, restore — test projects only
  { method: 'POST', re: new RegExp(`^/projects/${S}/(?:toggle-star|restore)$`), kind: 'project', target: at(1) },
  { method: 'PATCH', re: new RegExp(`^/projects/${S}/display$`), kind: 'project', target: at(1) },
  { method: 'PUT', re: new RegExp(`^/projects/${S}/rename$`), kind: 'project', target: at(1) },
  { method: 'DELETE', re: new RegExp(`^/projects/${S}$`), kind: 'project', target: at(1) },
  // Scheduled messages: setting, changing, pausing or deleting one on a real session. A schedule's new conversation is a test session
  { method: 'POST', re: /^\/scheduled-messages\/new-chat$/, kind: 'create' },
  { method: 'POST', re: /^\/scheduled-messages\/?$/, kind: 'session', target: bodySession },
  { method: 'DELETE', re: new RegExp(`^/scheduled-messages/interrupted/${S}$`), kind: 'session', target: at(1) },
  { method: 'POST', re: new RegExp(`^/scheduled-messages/${S}/pause$`), kind: 'session', target: scheduleSession },
  { method: 'PATCH', re: new RegExp(`^/scheduled-messages/${S}$`), kind: 'session', target: scheduleSession },
  { method: 'DELETE', re: new RegExp(`^/scheduled-messages/${S}$`), kind: 'session', target: scheduleSession },
  // Browser-login handoff: done, failed, reopen
  { method: 'POST', re: new RegExp(`^/browser-login/sessions/${S}/handoffs/[^/]+/(?:done|fail|reopen)$`), kind: 'session', target: at(1) },
  // A voice reply was played: for a real session's reply it passes quietly, so the notification on a phone in real use is not suppressed
  { method: 'POST', re: new RegExp(`^/voice-reply/${S}/played$`), kind: 'quiet', target: (m, _req, look) => look.speechSession?.(decodeURIComponent(m[1])) ?? null, quietBody: { ok: true } },
  // Notification settings: everyone's. A device may switch only its own notification endpoint (endpointId = device id) on and off
  { method: 'PUT', re: /^\/settings\/notification-preferences$/, kind: 'global' },
  { method: 'PATCH', re: new RegExp(`^/notifications/endpoints/[^/]+/${S}$`), kind: 'global', own: (m, req) => decodeURIComponent(m[1]) === req.deviceId },
  { method: 'DELETE', re: new RegExp(`^/notifications/endpoints/[^/]+/${S}$`), kind: 'global', own: (m, req) => decodeURIComponent(m[1]) === req.deviceId },
];

/** Collects the response body (to read the id of the session it made, whether from `res.json` or streamed through from another computer). Up to 64KB only. */
function captureBody(res: express.Response, done: (body: string) => void): void {
  const chunks: Buffer[] = [];
  let size = 0;
  const keep = (chunk: unknown, encoding?: unknown) => {
    if (chunk === undefined || chunk === null || typeof chunk === 'function' || size > 65_536) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8');
    size += buf.length;
    chunks.push(buf);
  };
  const write = res.write.bind(res) as (...args: unknown[]) => boolean;
  const end = res.end.bind(res) as (...args: unknown[]) => express.Response;
  (res as unknown as { write: (...args: unknown[]) => boolean }).write = (...args: unknown[]) => {
    keep(args[0], args[1]);
    return write(...args);
  };
  (res as unknown as { end: (...args: unknown[]) => express.Response }).end = (...args: unknown[]) => {
    keep(args[0], args[1]);
    return end(...args);
  };
  res.once('finish', () => {
    if (res.statusCode >= 200 && res.statusCode < 300 && size <= 65_536) done(Buffer.concat(chunks).toString('utf8'));
  });
}

/** The id of the session made: `{ data: { sessionId } }` (providers, schedules) or `{ sessionId }` (cards). */
export function createdSessionId(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { sessionId?: unknown; data?: { sessionId?: unknown } };
    const id = parsed?.data?.sessionId ?? parsed?.sessionId;
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
}

export function findTestDeviceRule(method: string, path: string): { rule: Rule; m: RegExpMatchArray } | null {
  for (const rule of TEST_DEVICE_RULES) {
    if (rule.method !== method) continue;
    const m = path.match(rule.re);
    if (m) return { rule, m };
  }
  return null;
}

/**
 * `stripApi`: for mounting in front of `/c/:computerId`, where the path starts with `/api/...` (the hub passes it to that computer as is). The same
 * rule table is used.
 */
export function createTestDeviceGuard(deps: { authenticate: express.RequestHandler; stripApi?: boolean } & Lookups): express.RequestHandler {
  return (req, res, next) => {
    const path = deps.stripApi ? (req.path.startsWith('/api/') ? req.path.slice(4) : null) : req.path;
    const hit = path === null ? null : findTestDeviceRule(req.method, path);
    if (!hit) return next();
    // The device must be known before anything is blocked. If authentication fails, that answer (401) goes out as is; a later route authenticating
    // once more gives the same result.
    deps.authenticate(req, res, () => {
      const r = req as Req;
      if (!isTestDeviceId(r.deviceId)) return next();
      const { rule, m } = hit;
      if (rule.kind === 'create') {
        captureBody(res, (body) => noteSessionCreated(createdSessionId(body), r.deviceId));
        return next();
      }
      if (rule.kind === 'global') {
        if (rule.own?.(m, r)) return next();
        console.log(`[test-device] test phone ${r.deviceId}: blocked a shared setting, ${req.method} ${req.path}`);
        return res.status(403).json({ error: testDeviceSettingsMessage(), code: TEST_DEVICE_SETTINGS_CODE });
      }
      if (rule.kind === 'project') {
        const id = rule.target(m);
        if (id && isTestProject(projectsDb.getProjectPathById(id) ?? deps.projectFolder?.(id) ?? null)) return next();
        console.log(`[test-device] test phone ${r.deviceId}: blocked real project ${id}, ${req.method} ${req.path}`);
        return res.status(403).json({ error: testDeviceMessage(), code: TEST_DEVICE_CODE });
      }
      const sessionId = rule.target(m, r, deps);
      if (sessionId && isTestSession(sessionId)) return next();
      if (rule.kind === 'quiet') return res.json(rule.quietBody ?? { ok: true });
      console.log(`[test-device] test phone ${r.deviceId}: blocked real session ${sessionId ?? '(unknown)'}, ${req.method} ${req.path}`);
      return res.status(403).json({ error: testDeviceMessage(), code: TEST_DEVICE_CODE });
    });
  };
}
