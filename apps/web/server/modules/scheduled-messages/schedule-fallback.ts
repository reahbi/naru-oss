import { scheduledMessagesDb, sessionsDb } from '@/modules/database/index.js';
import { resolveUserLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import type { LLMProvider } from '@/shared/types.js';

import { defaultModelDependencies, readScheduleModels, RUN_MODEL_ONLY, type ModelChoice, type ModelDependencies } from './schedule-models.js';

/**
 * naru (2026-12-10, specs/everyday-flow.md §5.4.1): Settings › Schedules › 2nd model takes a scheduled turn
 * over when the 1st cannot do it —
 *  - `limit`: the usage limit stopped the turn and naru's switch to another account of the same AI did not
 *    help. A model of the same AI continues the turn in its conversation (“이어서”); a model of another AI
 *    gets the original request in a new conversation of the project, with a line saying it may be half done.
 *  - `not_ready`: the conversation's AI is not ready on this computer when the schedule comes due
 *    (uninstalled, signed out). Only a model of another AI can help; it gets the request in a new conversation.
 *
 * Once per scheduled run: the 2nd model's own turn is marked `fallback`, so its limit is resumed as usual.
 */

/** `naruAuto` of the row that hands a turn to the 2nd model (naru's own: hidden from lists, sent late). */
export const FALLBACK_MARKER = 'schedule_fallback';

/** On the schedule's own row: the conversation its 2nd model (of another AI) works in. */
export const FALLBACK_SESSION = 'naruFallbackSessionId';

/** On a scheduled run's options: the schedule it came from, and whether the 2nd model already took it. */
export type ScheduleMark = { id: string; fallback?: boolean };

export function readScheduleMark(options: Record<string, unknown> | null | undefined): ScheduleMark | null {
  const mark = options?.naruSchedule as Record<string, unknown> | undefined;
  if (!mark || typeof mark !== 'object' || typeof mark.id !== 'string' || !mark.id) return null;
  return { id: mark.id, ...(mark.fallback === true ? { fallback: true } : {}) };
}

const HANDOFF_DELAY_MS = 2_000;
const CARRIED = ['permissionMode', 'toolsSettings'];

export type FallbackDependencies = Pick<ModelDependencies, 'ready' | 'createSession'> & {
  models(): { fallback: ModelChoice | null };
  schedules: Pick<typeof scheduledMessagesDb, 'create' | 'getById' | 'setOptions'>;
  language(userId: number): unknown;
  now(): number;
  /** Asks the dispatcher to look again once the hand-over is due, instead of at its next 30-second poll. */
  wake(afterMs: number): void;
};

const defaults: FallbackDependencies = {
  ready: (provider) => defaultModelDependencies.ready(provider),
  createSession: (provider, projectPath, firstMessage) => defaultModelDependencies.createSession(provider, projectPath, firstMessage),
  models: () => readScheduleModels(),
  schedules: scheduledMessagesDb,
  language: (userId) => resolveUserLanguage(userId),
  now: () => Date.now(),
  wake: (afterMs) => {
    // Imported when used: the dispatcher imports this module.
    setTimeout(() => {
      void import('./services/scheduled-message-dispatcher.service.js')
        .then(({ pokeScheduledMessageDispatcher }) => pokeScheduledMessageDispatcher())
        .catch(() => {});
    }, afterMs).unref?.();
  },
};

export type FallbackResult =
  | { handled: false; reason: string }
  | { handled: true; to: ModelChoice; conversation: 'this' | 'new'; sessionId: string; scheduleId: string };

function readOptions(raw: string | null | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export async function runScheduleFallback(
  input: {
    provider: LLMProvider;
    sessionId: string;
    userId: number | null;
    runOptions: Record<string, unknown>;
    reason: 'limit' | 'not_ready';
  },
  overrides: Partial<FallbackDependencies> = {},
): Promise<FallbackResult> {
  const deps = { ...defaults, ...overrides };
  const mark = readScheduleMark(input.runOptions);
  if (!mark) return { handled: false, reason: 'not a scheduled run' };
  if (mark.fallback) return { handled: false, reason: 'the 2nd model already took this run' };
  if (input.userId === null) return { handled: false, reason: 'no user' };
  const to = deps.models().fallback;
  if (!to) return { handled: false, reason: 'no 2nd model set' };

  const session = sessionsDb.getSessionById(input.sessionId);
  if (!session) return { handled: false, reason: 'the session is gone' };
  const carried: Record<string, unknown> = {};
  for (const key of CARRIED) {
    if (input.runOptions[key] !== undefined) carried[key] = input.runOptions[key];
  }
  const handedMark = { naruAuto: FALLBACK_MARKER, naruSchedule: { id: mark.id, fallback: true } };
  const scheduledFor = new Date(deps.now() + HANDOFF_DELAY_MS);
  const language = deps.language(input.userId);

  if (to.provider === input.provider) {
    const current = typeof input.runOptions.model === 'string' && input.runOptions.model ? input.runOptions.model : session.model;
    if (input.reason === 'not_ready') return { handled: false, reason: 'the 2nd model is of the same AI' };
    if (current === to.model) return { handled: false, reason: 'the 2nd model is the one that stopped' };
    const row = deps.schedules.create({
      userId: input.userId,
      sessionId: input.sessionId,
      content: tr(language, 'resume.continue'),
      options: { ...carried, model: to.model, [RUN_MODEL_ONLY]: true, ...handedMark },
      scheduledFor,
    });
    deps.wake(HANDOFF_DELAY_MS + 200);
    return { handled: true, to, conversation: 'this', sessionId: input.sessionId, scheduleId: row.id };
  }

  const original = deps.schedules.getById(mark.id);
  const projectPath = session.project_path?.trim();
  if (!original || !projectPath) return { handled: false, reason: 'the schedule or its project is gone' };
  if (!(await deps.ready(to.provider))) return { handled: false, reason: `${to.provider} is not ready here` };
  const originalOptions = readOptions(original.options);
  const content = input.reason === 'limit'
    ? `${tr(language, 'schedule.fallbackPreface')}\n\n${original.content}`
    : original.content;
  const title = typeof originalOptions.naruTitle === 'string' ? originalOptions.naruTitle : '';
  // One schedule keeps one conversation on the 2nd model: a daily job handed over again goes back there
  // (it has the earlier runs) instead of opening a new conversation every time.
  const kept = typeof originalOptions[FALLBACK_SESSION] === 'string' ? sessionsDb.getSessionById(originalOptions[FALLBACK_SESSION] as string) : null;
  const sessionId = kept && kept.provider === to.provider
    ? kept.session_id
    : await deps.createSession(to.provider, projectPath, title || original.content);
  if (sessionId !== kept?.session_id) {
    deps.schedules.setOptions(mark.id, { ...originalOptions, [FALLBACK_SESSION]: sessionId });
  }
  const row = deps.schedules.create({
    userId: input.userId,
    sessionId,
    content,
    options: {
      ...carried,
      ...(originalOptions.attachments !== undefined ? { attachments: originalOptions.attachments } : {}),
      ...(title ? { naruTitle: title } : {}),
      model: to.model,
      ...handedMark,
    },
    scheduledFor,
  });
  deps.wake(HANDOFF_DELAY_MS + 200);
  return { handled: true, to, conversation: 'new', sessionId, scheduleId: row.id };
}
