import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildResumeOptions,
  classifyLimitWindow,
  decideResume,
  isPlanLimitStop,
  isServerCreatedSchedule,
  isWeeklyResumeSchedule,
  readRejectedLimitWindow,
  readRejectedResetMs,
  readResumeAttempt,
} from '@/modules/rate-limit-resume/index.js';

const NOW = Date.parse('2026-10-27T01:00:00Z');
const RESET_S = Math.floor(Date.parse('2026-10-27T05:10:00Z') / 1000);

// Shapes as the SDK (0.3.258) and the CLI emit them when a plan limit is hit.
const limitFrame = { type: 'assistant', error: 'rate_limit', parent_tool_use_id: null, message: { content: [{ type: 'text', text: "You've hit your session limit · resets 5:10am" }] } };
const rejectedEvent = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: RESET_S, rateLimitType: 'five_hour' }, uuid: 'u', session_id: 's' };

test('the limit stop is the main thread assistant frame flagged rate_limit', () => {
  assert.equal(isPlanLimitStop(limitFrame), true);
  assert.equal(isPlanLimitStop({ ...limitFrame, parent_tool_use_id: 'toolu_1' }), false, 'subagent');
  assert.equal(isPlanLimitStop({ type: 'assistant', message: {} }), false);
  assert.equal(isPlanLimitStop(rejectedEvent), false, 'the event alone is not a stop (overage may serve it)');
});

test('a rejected rate_limit_event gives the reset time in ms', () => {
  assert.equal(readRejectedResetMs(rejectedEvent), RESET_S * 1000);
  assert.equal(readRejectedResetMs({ ...rejectedEvent, rate_limit_info: { status: 'allowed_warning', resetsAt: RESET_S } }), null);
  assert.equal(readRejectedResetMs({ ...rejectedEvent, rate_limit_info: { status: 'rejected' } }), null);
  assert.equal(readRejectedResetMs({ ...rejectedEvent, rate_limit_info: { status: 'rejected', resetsAt: RESET_S * 1000 } }), RESET_S * 1000, 'ms tolerated');
});

test('sample event: a resume is scheduled a minute after the reset', () => {
  const decision = decideResume({ limitStopped: true, resetsAtMs: readRejectedResetMs(rejectedEvent), previousAttempt: 0, now: NOW });
  assert.equal(decision.schedule, true);
  if (decision.schedule) {
    assert.equal(decision.scheduledFor.toISOString(), '2026-10-27T05:11:00.000Z');
    assert.equal(decision.attempt, 1);
  }
});

test('nothing is scheduled without the stop, without a reset time, or after two resumes in a row', () => {
  assert.deepEqual(decideResume({ limitStopped: false, resetsAtMs: RESET_S * 1000, previousAttempt: 0, now: NOW }), { schedule: false, reason: 'no_limit_stop' });
  assert.deepEqual(decideResume({ limitStopped: true, resetsAtMs: null, previousAttempt: 0, now: NOW }), { schedule: false, reason: 'no_reset_time' });
  assert.equal(decideResume({ limitStopped: true, resetsAtMs: RESET_S * 1000, previousAttempt: 1, now: NOW }).schedule, true, 'second resume allowed');
  assert.deepEqual(decideResume({ limitStopped: true, resetsAtMs: RESET_S * 1000, previousAttempt: 2, now: NOW }), { schedule: false, reason: 'too_many_resumes' });
});

test('a reset already in the past resumes a minute from now', () => {
  const decision = decideResume({ limitStopped: true, resetsAtMs: NOW - 5 * 60_000, previousAttempt: 0, now: NOW });
  assert.equal(decision.schedule && decision.scheduledFor.getTime(), NOW + 60_000);
});

test('resume options carry the original mode and tools settings and mark the attempt', () => {
  const options = buildResumeOptions({ permissionMode: 'bypassPermissions', toolsSettings: { skipPermissions: false, allowedTools: ['Read'] }, model: 'opus', effort: 'high', attachments: [] }, 1);
  assert.deepEqual(options, { permissionMode: 'bypassPermissions', toolsSettings: { skipPermissions: false, allowedTools: ['Read'] }, model: 'opus', effort: 'high', naruAuto: 'rate_limit_resume', naruAutoAttempt: 1 });
  assert.equal(readResumeAttempt(options), 1);
  assert.equal(readResumeAttempt({ permissionMode: 'default' }), 0);
  assert.equal(isServerCreatedSchedule(options), true);
  assert.equal(isServerCreatedSchedule({}), false);
});

test('the weekly limit is not resumed unless the user turned it on', () => {
  const weeklyEvent = { ...rejectedEvent, rate_limit_info: { status: 'rejected', resetsAt: RESET_S, rateLimitType: 'seven_day_opus' } };
  assert.equal(readRejectedLimitWindow(weeklyEvent), 'weekly');
  assert.equal(readRejectedLimitWindow(rejectedEvent), 'five_hour');
  assert.equal(readRejectedLimitWindow({ ...rejectedEvent, rate_limit_info: { status: 'rejected', resetsAt: RESET_S } }), null);

  const base = { limitStopped: true, resetsAtMs: RESET_S * 1000, previousAttempt: 0, now: NOW };
  assert.deepEqual(decideResume({ ...base, limitWindow: 'weekly' }), { schedule: false, reason: 'weekly_limit' });
  const allowed = decideResume({ ...base, limitWindow: 'weekly', resumeAfterWeekly: true });
  assert.equal(allowed.schedule, true);
  assert.equal(allowed.schedule && allowed.window, 'weekly');
  const fiveHour = decideResume({ ...base, limitWindow: 'five_hour' });
  assert.equal(fiveHour.schedule && fiveHour.window, 'five_hour', 'the five-hour limit always resumes');
});

test('a limit that does not name its window is weekly when the reset is more than six hours off', () => {
  assert.equal(classifyLimitWindow(null, NOW + 4 * 3_600_000, NOW), 'five_hour');
  assert.equal(classifyLimitWindow(null, NOW + 3 * 24 * 3_600_000, NOW), 'weekly');
  assert.equal(classifyLimitWindow(null, null, NOW), null);
  assert.deepEqual(
    decideResume({ limitStopped: true, resetsAtMs: NOW + 3 * 24 * 3_600_000, previousAttempt: 0, now: NOW }),
    { schedule: false, reason: 'weekly_limit' },
  );
});

test('a pending weekly resume is recognised, also from before the window was recorded', () => {
  const options = buildResumeOptions({ model: 'opus' }, 1, undefined, 'weekly');
  assert.equal(options.naruLimitWindow, 'weekly');
  assert.equal(isWeeklyResumeSchedule(options, null, null), true);
  assert.equal(isWeeklyResumeSchedule(buildResumeOptions({}, 1, undefined, 'five_hour'), '2026-11-28 13:42:00', '2026-11-29T00:01:00.000Z'), false);
  // Older rows: SQLite's UTC created_at, set ~10 hours ahead -> weekly; ~4 hours ahead -> five-hour.
  const legacy = { naruAuto: 'rate_limit_resume', naruAutoAttempt: 1 };
  assert.equal(isWeeklyResumeSchedule(legacy, '2026-11-28 13:42:00', '2026-11-29T00:01:00.000Z'), true);
  assert.equal(isWeeklyResumeSchedule(legacy, '2026-11-27 02:41:28', '2026-11-27T06:27:33.974Z'), false);
  assert.equal(isWeeklyResumeSchedule({ naruAuto: 'turn_recovery' }, '2026-11-20 00:00:00', '2026-11-29T00:00:00.000Z'), false);
});
