import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { sessionsDb } from '@/modules/database/index.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import type { LLMProvider } from '@/shared/types.js';

import {
  describeRepeat,
  LOOP_OPTION,
  readScheduleTitle,
  withScheduleTitle,
  formatLocal,
  localTimeZone,
  localWeekday,
  resolveWhen,
  ScheduleTimeError,
  type WhenInput,
} from './schedule-time.js';
import { scheduledMessagesService, type ScheduledMessage } from './services/scheduled-messages.service.js';
import {
  defaultModelDependencies,
  placeSchedule,
  resolveNamedModel,
  type ModelDependencies,
} from './schedule-models.js';

/**
 * naru (M11, specs/everyday-flow.md §5.4): Claude schedules through naru's
 * own store instead of `CronCreate`, whose schedule lives in the Claude
 * process and is gone when naru releases it after a quiet half hour or the
 * server restarts. The message is sent into the same session at that time and
 * runs as an ordinary turn. No approval: it only writes to naru's own table.
 */
export const SCHEDULE_MESSAGE_TOOL = 'mcp__naru__schedule_message';
export const LIST_SCHEDULED_TOOL = 'mcp__naru__list_scheduled';
export const CANCEL_SCHEDULED_TOOL = 'mcp__naru__cancel_scheduled';
export const SCHEDULE_TOOL_NAMES = [SCHEDULE_MESSAGE_TOOL, LIST_SCHEDULED_TOOL, CANCEL_SCHEDULED_TOOL];

/** Claude tools naru sessions do not get: its own schedule does not outlive the process (§5.4). */
export const NARU_DISALLOWED_TOOLS = ['CronCreate'];

/** naru-kit (provider-parity step 3): the part every AI gets; Claude also gets the line about its own tools. */
export const SCHEDULE_INSTRUCTIONS_COMMON = [
  'naru scheduling: when the user asks for something to happen later, at a time, or repeatedly',
  '(e.g. "in 5 minutes", "tomorrow at 8 AM", "daily", "weekdays", "every 30 minutes", "5분 뒤에", "내일 아침 8시에", "매일"), call the schedule_message tool and end the turn.',
  'Do not wait, sleep, or loop in this turn for it, and do not do the task now.',
  'Give the time as in_minutes, or as the local clock time in `at` ("HH:MM" or "YYYY-MM-DD HH:MM"); never compute timestamps yourself — you do not know the current time.',
  '`content` is sent to this same session as a new user message at that time, so write it as the request to carry out then in the user\'s language (e.g. "Read the first line of README and tell me").',
  'Give a short `title` in the user\'s language (e.g. "Daily YouTube upload"); it is what the schedule list shows.',
  'If the user names an AI or a model for that work (e.g. "소넷으로", "제미나이 네온으로", "with Codex"), pass their words in `model`; otherwise leave it out (naru then uses Settings › Schedules, or this conversation\'s model).',
  'Write `content` so it stands on its own: it may run in a new conversation of another AI, which cannot see this one.',
  'Then tell the user the time the tool returned (its `local` field, the repeat if any, and `runsOn` when it names a model).',
  'Use list_scheduled and cancel_scheduled to show or cancel this session\'s schedules.',
].join(' ');

export const SCHEDULE_INSTRUCTIONS = [
  SCHEDULE_INSTRUCTIONS_COMMON,
  'ScheduleWakeup and Monitor are only for watching work that is already running in this turn.',
].join(' ');

type ToolContext = {
  sessionId: string;
  userId: number;
  /** The turn's own settings; its permission mode and tools carry over to the scheduled turn. */
  runOptions: Record<string, unknown>;
};

/**
 * naru (2026-12-10, schedule-models.ts): the model is no longer copied from the turn. A schedule runs on the
 * model named for it, else Settings › Schedules › 1st model, else the conversation's model when it runs —
 * so a conversation switched to another model meanwhile is not switched back by its schedule.
 */
const RUN_OPTION_KEYS = ['permissionMode', 'toolsSettings'];

/** On a schedule placed in a new conversation: the conversation it was asked for in (its list and cancel see it). */
const SCHEDULED_FROM = 'naruScheduledFrom';

function carriedOptions(runOptions: Record<string, unknown>): Record<string, unknown> {
  const carried: Record<string, unknown> = {};
  for (const key of RUN_OPTION_KEYS) {
    if (runOptions[key] !== undefined) carried[key] = runOptions[key];
  }
  return carried;
}

function describe(message: ScheduledMessage, now: Date) {
  const at = new Date(message.scheduledFor);
  return {
    id: message.id,
    ...(readScheduleTitle(message.options) ? { title: readScheduleTitle(message.options) } : {}),
    content: message.content.length > 200 ? `${message.content.slice(0, 200)}…` : message.content,
    local: formatLocal(at),
    weekday: localWeekday(at),
    inMinutes: Math.max(0, Math.round((at.getTime() - now.getTime()) / 60_000)),
    repeat: describeRepeat(message.repeat, message.repeatEveryMinutes),
    status: message.status,
    ...(message.missedAt ? { missed: formatLocal(new Date(message.missedAt)) } : {}),
    by: message.createdBy,
  };
}

const ok = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const fail = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });

export type ScheduleToolArgs = {
  content: string;
  title?: string;
  in_minutes?: number;
  at?: string;
  repeat?: 'daily' | 'weekdays' | 'weekly';
  weekdays?: number[];
  cron?: string;
  every_minutes?: number;
  fresh_session?: boolean;
  worktree?: boolean;
  /** The AI and/or model the user named, in their words or as a model id. */
  model?: string;
};

/** The tool body, without the SDK wrapper (tests call this). */
export async function scheduleFromTool(
  args: ScheduleToolArgs,
  context: ToolContext,
  now: Date = new Date(),
  dependencies: ModelDependencies = defaultModelDependencies,
) {
  const when: WhenInput = {
    inMinutes: args.in_minutes ?? null,
    at: args.at ?? null,
    repeat: args.repeat ?? null,
    weekdays: args.weekdays ?? null,
    cron: args.cron ?? null,
    everyMinutes: args.every_minutes ?? null,
  };
  const resolved = resolveWhen(when, now);
  // Checked before anything is made, so a bad request leaves no new conversation behind.
  scheduledMessagesService.validate({
    content: args.content,
    scheduledFor: resolved.scheduledFor.toISOString(),
    repeatEveryMinutes: resolved.repeatEveryMinutes,
    repeat: resolved.repeat,
  });
  const namedText = typeof args.model === 'string' ? args.model.trim() : '';
  const named = namedText
    ? await resolveNamedModel(namedText, (sessionsDb.getSessionById(context.sessionId)?.provider as LLMProvider | undefined) ?? null, dependencies)
    : null;
  if (namedText && !named) {
    throw new ScheduleTimeError(`No model "${namedText}" on this computer. Ask the user which AI or model they mean, or leave model out.`);
  }
  const placement = await placeSchedule({ sessionId: context.sessionId, named, firstMessage: args.title?.trim() || args.content }, dependencies);
  const message = scheduledMessagesService.schedule({
    userId: context.userId,
    sessionId: placement.sessionId,
    content: args.content,
    options: withScheduleTitle({
      ...carriedOptions(context.runOptions),
      ...placement.options,
      ...(placement.conversation === 'new' ? { [SCHEDULED_FROM]: context.sessionId } : {}),
    }, args.title),
    scheduledFor: resolved.scheduledFor.toISOString(),
    repeatEveryMinutes: resolved.repeatEveryMinutes,
    repeat: resolved.repeat,
    sessionMode: args.fresh_session ? 'fresh' : 'reuse',
    worktreeEnabled: args.worktree === true,
    createdBy: 'claude',
  });
  return {
    scheduled: true,
    ...describe(message, now),
    now: formatLocal(now),
    timeZone: localTimeZone(),
    runsOn: placement.runsOn ?? 'this conversation\'s model at that time',
    conversation: placement.conversation === 'new'
      ? 'a new conversation of this project (it cannot see this one)'
      : 'this conversation',
    ...(placement.primarySkipped
      ? { note: `${placement.primarySkipped} (Settings › Schedules › 1st model) is not ready on this computer, so this conversation's model runs it.` }
      : {}),
    next: placement.conversation === 'new'
      ? 'Tell the user the time, the model and that it runs in a new conversation, then end the turn.'
      : 'Tell the user this time (and the model, when one was named or set) and end the turn. The message arrives in this session then.',
  };
}

/** This conversation's schedules, and the ones it placed in a new conversation. */
function ownRows(context: ToolContext) {
  const here = scheduledMessagesService.listForSession(context.userId, context.sessionId);
  const elsewhere = scheduledMessagesService
    .listOpen(context.userId)
    .filter((row) => row.sessionId !== context.sessionId && row.options?.[SCHEDULED_FROM] === context.sessionId);
  return [...here, ...elsewhere];
}

/** This session's schedules Claude may see: the user's and its own, not naru's internal resumes. */
export function listFromTool(context: ToolContext, now: Date = new Date()) {
  const rows = ownRows(context)
    .filter((row) => !row.serverCreated && (row.status === 'pending' || row.status === 'missed'));
  return { now: formatLocal(now), timeZone: localTimeZone(), scheduled: rows.map((row) => describe(row, now)) };
}

export function cancelFromTool(id: string, context: ToolContext) {
  const row = ownRows(context).find((candidate) => candidate.id === id);
  if (!row || row.serverCreated) {
    throw new ScheduleTimeError(`No schedule ${id} in this session. Call list_scheduled for the ids.`);
  }
  scheduledMessagesService.cancel(context.userId, id);
  return { cancelled: true, id };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * naru (M12, specs/handoff.md §5.4 A): `/loop` arms its next run with Claude's
 * own `ScheduleWakeup`, which lives in the Claude process only — a restart, or
 * naru releasing a quiet process after half an hour, drops the loop. naru takes
 * the call over in a PreToolUse hook and stores the next run as one of its own
 * schedules instead, so the loop survives. That includes the autonomous-loop
 * sentinel (`<<autonomous-loop-dynamic>>`): sent as a plain user message, the
 * CLI reads it as the autonomous /loop instructions just as its own wakeup does
 * (measured 2026-11-25, specs/claude-tools.md §1.4 ④), and its wakeups run up
 * to an hour — longer than naru holds a quiet process.
 */
const WAKEUP_MIN_SECONDS = 60;
const WAKEUP_MAX_SECONDS = 3600;

type WakeupInput = { delaySeconds?: unknown; prompt?: unknown; reason?: unknown; stop?: unknown };

/** Whether naru takes this `ScheduleWakeup` call over (a plain `/loop …` prompt to come back to). */
export function isNaruLoopWakeup(input: unknown): boolean {
  const wakeup = (input ?? {}) as WakeupInput;
  if (wakeup.stop === true) return false;
  const prompt = typeof wakeup.prompt === 'string' ? wakeup.prompt.trim() : '';
  return Boolean(prompt);
}

/** The schedule list's name for an autonomous `/loop` run, whose prompt is only the sentinel. */
export const autonomousLoopTitle = (lang: unknown = resolveOwnerLanguage()): string => tr(lang, 'schedule.autonomousLoop');

const isAutonomousLoopPrompt = (prompt: string) => prompt.includes('<<autonomous-loop');

/**
 * The PreToolUse hook body for `ScheduleWakeup`. Returns the hook output: a
 * deny that tells Claude the run is stored in naru (so it ends the turn), or
 * nothing to let Claude's own tool run.
 */
export function loopWakeupFromHook(input: unknown, context: ToolContext, now: Date = new Date()) {
  const wakeup = (input ?? {}) as WakeupInput;
  if (wakeup.stop === true) {
    // The loop is over: drop the next run naru holds for it, then let Claude's own stop run too.
    scheduledMessagesService.cancelLoopRuns(context.userId, context.sessionId);
    return {};
  }
  if (!isNaruLoopWakeup(wakeup)) return {};

  const requested = Number(wakeup.delaySeconds);
  const seconds = Math.min(WAKEUP_MAX_SECONDS, Math.max(WAKEUP_MIN_SECONDS, Number.isFinite(requested) ? requested : WAKEUP_MIN_SECONDS));
  const at = new Date(now.getTime() + seconds * 1000);
  // A loop has one next run; a new wakeup replaces the one before it.
  scheduledMessagesService.cancelLoopRuns(context.userId, context.sessionId);
  scheduledMessagesService.schedule({
    userId: context.userId,
    sessionId: context.sessionId,
    content: String(wakeup.prompt).trim(),
    options: withScheduleTitle(
      { ...carriedOptions(context.runOptions), [LOOP_OPTION]: true },
      isAutonomousLoopPrompt(String(wakeup.prompt)) ? autonomousLoopTitle() : undefined,
    ),
    scheduledFor: at.toISOString(),
    createdBy: 'claude',
  });
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse' as const,
      permissionDecision: 'deny' as const,
      permissionDecisionReason: [
        `Done, not an error: naru stored this one wakeup as a naru schedule, so it survives restarts. The next run is at ${formatLocal(at)} (${localTimeZone()}).`,
        'It covers only that next run, exactly like ScheduleWakeup itself: when it fires, keep the loop going by calling ScheduleWakeup again as usual (naru stores each one the same way).',
        'If you owe the user a status update, write it now; then end the turn. To stop the loop, call ScheduleWakeup with stop: true.',
      ].join(' '),
    },
  };
}

/** The SDK tools for one turn, bound to its session. */
export function createScheduleTools(context: ToolContext) {
  return [
    tool(
      'schedule_message',
      'Schedule a message to this session for later (naru). It is sent as a user message at that time and runs as a normal turn, even after restarts. Times are this computer\'s local time; the result says the exact time to tell the user.',
      {
        content: z.string().min(1).describe('What to do then, written as the request (sent as a user message to this session)'),
        title: z.string().optional().describe('A short name for the list, in the user\'s language (e.g. "일본어 유튜브 업로드"); up to 60 characters'),
        in_minutes: z.number().optional().describe('Minutes from now (relative). Use this OR at'),
        at: z.string().optional().describe('Local clock time: "HH:MM" (next time it comes round) or "YYYY-MM-DD HH:MM"'),
        repeat: z.enum(['daily', 'weekdays', 'weekly']).optional().describe('Repeat every day, Monday–Friday, or chosen weekdays (with `weekdays`) at the `at` time ("HH:MM")'),
        weekdays: z.array(z.number().int().min(0).max(6)).optional().describe('Days of week for repeat="weekly" (0=Sun, 1=Mon, ..., 6=Sat, e.g. [1,3,5] for Mon/Wed/Fri)'),
        cron: z.string().optional().describe('Optional 5-field local-time cron expression (min hour dom mon dow), e.g. "30 9 * * 1,3,5"'),
        every_minutes: z.number().int().optional().describe('Repeat every N minutes (5 to 10080), e.g. 30 for "every 30 minutes"'),
        fresh_session: z.boolean().optional().describe('When true, start a fresh conversation each run and archive the previous run\'s conversation'),
        worktree: z.boolean().optional().describe('When true, run each execution inside an isolated git worktree'),
        model: z.string().optional().describe('Only when the user named an AI or a model for this work: their words or a model id (e.g. "sonnet", "제미나이 네온", "codex"). Leave out otherwise'),
      },
      async (args) => {
        try {
          return ok(await scheduleFromTool(args as ScheduleToolArgs, context));
        } catch (error) {
          return fail(`Could not schedule: ${errorText(error)}`);
        }
      },
    ),
    tool(
      'list_scheduled',
      'List the scheduled messages of this session (pending and missed), with ids and local times.',
      {},
      async () => {
        try {
          return ok(listFromTool(context));
        } catch (error) {
          return fail(`Could not list: ${errorText(error)}`);
        }
      },
    ),
    tool(
      'cancel_scheduled',
      'Cancel one of this session\'s scheduled messages by id (from list_scheduled or schedule_message).',
      { id: z.string().min(1) },
      async (args) => {
        try {
          return ok(cancelFromTool(args.id, context));
        } catch (error) {
          return fail(`Could not cancel: ${errorText(error)}`);
        }
      },
    ),
  ];
}
