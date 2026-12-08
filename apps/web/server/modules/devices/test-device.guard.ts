/**
 * 시험 폰의 HTTP 관문(phone-isolation, test-device.ts). `/api` 맨 앞(허브가 다른 컴퓨터로 넘기기 전)에 하나 둔다 — 세션 · 프로젝트를 바꾸는
 * 길마다 고치지 않고 여기 표 하나로 본다. 표에 없는 길과 시험 폰이 아닌 기기(옛 토큰 · 웹 포함)는 그대로 지나간다.
 *
 * - `session`: 시험 폰은 시험 세션만 바꾼다. 실사용 세션이면 403 `{ error, code: TEST_DEVICE_REAL_SESSION }`.
 * - `quiet`: 실사용 세션이면 바꾸지 않고 200으로 답한다(읽음 표시 — 시험 폰이 열어 봤다고 S24의 끝남 표시가 지워지면 안 된다).
 * - `global`: 모두가 쓰는 설정 — 시험 폰이면 403 `{ error, code: TEST_DEVICE_GLOBAL_SETTING }`.
 * - `create`: 새 세션을 만든다 — 시험 폰이면 답의 세션을 시험 세션으로 적는다(다른 컴퓨터로 넘긴 답도 같은 몸이다).
 */
import type express from 'express';

import { projectsDb, scheduledMessagesDb } from '@/modules/database/index.js';

import {
  isTestDeviceId,
  isTestProject,
  isTestSession,
  noteSessionCreated,
  TEST_DEVICE_CODE,
  TEST_DEVICE_MESSAGE,
  TEST_DEVICE_SETTINGS_CODE,
  TEST_DEVICE_SETTINGS_MESSAGE,
} from './test-device.js';

type Req = express.Request & { deviceId?: string | null };
type Lookups = {
  speechSession?: (speechId: string) => string | null;
  /** 이 컴퓨터에 없는 프로젝트(다른 컴퓨터)의 폴더 — 허브가 모은 목록에서 */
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
  // 공급자: 세션의 모델 · 생각 수준 · 이름 · 보관 · 지우기 · 되살리기 / 모두의 기본 모델
  { method: 'POST', re: new RegExp(`^/providers/[^/]+/sessions/${S}/(?:active-model|active-effort)$`), kind: 'session', target: at(1) },
  { method: 'PUT', re: /^\/providers\/[^/]+\/models\/default$/, kind: 'global' },
  { method: 'POST', re: /^\/providers\/sessions$/, kind: 'create' },
  { method: 'POST', re: new RegExp(`^/providers/sessions/${S}/fork$`), kind: 'create' },
  { method: 'POST', re: new RegExp(`^/providers/sessions/${S}/restore$`), kind: 'session', target: at(1) },
  { method: 'PUT', re: new RegExp(`^/providers/sessions/${S}$`), kind: 'session', target: at(1) },
  { method: 'DELETE', re: new RegExp(`^/providers/sessions/${S}$`), kind: 'session', target: at(1) },
  // 카드(칸반): 읽음은 조용히 넘기고, 나머지는 실사용 세션이면 거절. 카드에서 새 세션은 시험 세션
  { method: 'POST', re: new RegExp(`^/board/cards/${S}/read$`), kind: 'quiet', target: at(1), quietBody: { card: null } },
  { method: 'POST', re: new RegExp(`^/board/cards/${S}/new-session$`), kind: 'create' },
  { method: 'POST', re: new RegExp(`^/board/cards/${S}(?:/(?:done|reopen|pin|answer|reply))?$`), kind: 'session', target: at(1) },
  { method: 'PATCH', re: new RegExp(`^/board/cards/${S}$`), kind: 'session', target: at(1) },
  // 흐름: 세션 손대기 · 모두의 흐름 설정 · 아침 정리 다시 짓기(모든 폰에 briefing_ready가 간다)
  { method: 'POST', re: new RegExp(`^/flow/sessions/${S}/(?:retitle|done|answer|reply)$`), kind: 'session', target: at(1) },
  { method: 'PUT', re: /^\/flow\/settings$/, kind: 'global' },
  { method: 'PUT', re: /^\/flow\/briefing\/settings$/, kind: 'global' },
  { method: 'POST', re: /^\/flow\/briefing\/rebuild$/, kind: 'global' },
  // 프로젝트: 별표 · 보이기 · 이름 · 보관 · 되살리기 — 시험 프로젝트만
  { method: 'POST', re: new RegExp(`^/projects/${S}/(?:toggle-star|restore)$`), kind: 'project', target: at(1) },
  { method: 'PATCH', re: new RegExp(`^/projects/${S}/display$`), kind: 'project', target: at(1) },
  { method: 'PUT', re: new RegExp(`^/projects/${S}/rename$`), kind: 'project', target: at(1) },
  { method: 'DELETE', re: new RegExp(`^/projects/${S}$`), kind: 'project', target: at(1) },
  // 예약 메시지: 실사용 세션에 걸기 · 고치기 · 멈추기 · 지우기. 일정의 새 대화는 시험 세션
  { method: 'POST', re: /^\/scheduled-messages\/new-chat$/, kind: 'create' },
  { method: 'POST', re: /^\/scheduled-messages\/?$/, kind: 'session', target: bodySession },
  { method: 'DELETE', re: new RegExp(`^/scheduled-messages/interrupted/${S}$`), kind: 'session', target: at(1) },
  { method: 'POST', re: new RegExp(`^/scheduled-messages/${S}/pause$`), kind: 'session', target: scheduleSession },
  { method: 'PATCH', re: new RegExp(`^/scheduled-messages/${S}$`), kind: 'session', target: scheduleSession },
  { method: 'DELETE', re: new RegExp(`^/scheduled-messages/${S}$`), kind: 'session', target: scheduleSession },
  // 브라우저 로그인 넘김: 끝남 · 실패 · 다시 열기
  { method: 'POST', re: new RegExp(`^/browser-login/sessions/${S}/handoffs/[^/]+/(?:done|fail|reopen)$`), kind: 'session', target: at(1) },
  // 음성 답을 틀었다 — 실사용 세션의 것이면 S24의 알림을 막지 않게 넘긴다
  { method: 'POST', re: new RegExp(`^/voice-reply/${S}/played$`), kind: 'quiet', target: (m, _req, look) => look.speechSession?.(decodeURIComponent(m[1])) ?? null, quietBody: { ok: true } },
  // 알림 설정: 모두의 것. 제 알림 끝점(endpointId = 기기 id)만 켜고 끌 수 있다
  { method: 'PUT', re: /^\/settings\/notification-preferences$/, kind: 'global' },
  { method: 'PATCH', re: new RegExp(`^/notifications/endpoints/[^/]+/${S}$`), kind: 'global', own: (m, req) => decodeURIComponent(m[1]) === req.deviceId },
  { method: 'DELETE', re: new RegExp(`^/notifications/endpoints/[^/]+/${S}$`), kind: 'global', own: (m, req) => decodeURIComponent(m[1]) === req.deviceId },
];

/** 답 몸을 모아 둔다(만든 세션 id를 읽으려고 — `res.json`이든 다른 컴퓨터에서 흘려 넘긴 것이든). 64KB까지만. */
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

/** 만든 세션 id: `{ data: { sessionId } }`(공급자 · 일정) · `{ sessionId }`(카드). */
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
 * `stripApi`: `/c/:computerId` 앞에 걸 때 — 그 길의 경로는 `/api/...`로 시작한다(허브가 그 컴퓨터로 그대로 넘긴다). 같은 규칙표로 본다.
 */
export function createTestDeviceGuard(deps: { authenticate: express.RequestHandler; stripApi?: boolean } & Lookups): express.RequestHandler {
  return (req, res, next) => {
    const path = deps.stripApi ? (req.path.startsWith('/api/') ? req.path.slice(4) : null) : req.path;
    const hit = path === null ? null : findTestDeviceRule(req.method, path);
    if (!hit) return next();
    // 기기를 알아야 가린다 — 인증이 실패하면 그 답(401)이 그대로 나간다. 뒤의 길이 한 번 더 인증해도 같은 결과다.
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
        console.log(`[test-device] 시험 폰 ${r.deviceId} — 모두의 설정 ${req.method} ${req.path}을 막았다`);
        return res.status(403).json({ error: TEST_DEVICE_SETTINGS_MESSAGE, code: TEST_DEVICE_SETTINGS_CODE });
      }
      if (rule.kind === 'project') {
        const id = rule.target(m);
        if (id && isTestProject(projectsDb.getProjectPathById(id) ?? deps.projectFolder?.(id) ?? null)) return next();
        console.log(`[test-device] 시험 폰 ${r.deviceId} — 실사용 프로젝트 ${id} ${req.method} ${req.path}을 막았다`);
        return res.status(403).json({ error: TEST_DEVICE_MESSAGE, code: TEST_DEVICE_CODE });
      }
      const sessionId = rule.target(m, r, deps);
      if (sessionId && isTestSession(sessionId)) return next();
      if (rule.kind === 'quiet') return res.json(rule.quietBody ?? { ok: true });
      console.log(`[test-device] 시험 폰 ${r.deviceId} — 실사용 세션 ${sessionId ?? '(모름)'} ${req.method} ${req.path}을 막았다`);
      return res.status(403).json({ error: TEST_DEVICE_MESSAGE, code: TEST_DEVICE_CODE });
    });
  };
}
