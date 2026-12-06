import assert from 'node:assert/strict';

import { test } from 'vitest';

import type { ScheduledMessage } from '@/shared/types';
import ko from '@/modules/i18n/locales/ko/chat.json';
import {
  calendarDayDiff,
  countPendingSchedules,
  formatRepeatLabel,
  formatScheduleWhen,
  groupSchedules,
  previewNextOccurrence,
  readRepeatTime,
  scheduleBody,
  scheduleCreator,
  scheduleTitle,
  formatScheduleReason,
  sessionListRows,
} from '@/modules/schedules/scheduleFormat';
import type { ScheduleT } from '@/modules/schedules/scheduleFormat';

/** The Korean strings as the app has them, with i18next's {{x}} filling. */
const koT: ScheduleT = (key, options = {}) => {
  const value = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], ko);
  const template = typeof value === 'string' ? value : String(options.defaultValue ?? key);
  return template.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options[name] ?? ''));
};

const row = (patch: Partial<ScheduledMessage>): ScheduledMessage => ({
  id: 'sm',
  sessionId: 's1',
  content: 'hello',
  options: {},
  scheduledFor: '2026-11-05T08:00:00',
  status: 'pending',
  failureReason: null,
  repeatEveryMinutes: null,
  createdAt: '2026-11-04T00:00:00',
  ...patch,
});

// Wednesday 2026-11-04 15:00 local.
const NOW = new Date(2026, 10, 4, 15, 0);

test('the time reads as a near day word plus the Korean clock: "내일 오전 8:00"', () => {
  assert.equal(formatScheduleWhen(new Date(2026, 10, 5, 8, 0), NOW, 'ko', koT), '내일 오전 8:00');
  assert.equal(formatScheduleWhen(new Date(2026, 10, 4, 22, 30), NOW, 'ko', koT), '오늘 오후 10:30');
  assert.equal(formatScheduleWhen(new Date(2026, 10, 3, 8, 0), NOW, 'ko', koT), '어제 오전 8:00');
});

test('further days get a short date with the weekday, and the year only when it differs', () => {
  const friday = formatScheduleWhen(new Date(2026, 10, 6, 8, 0), NOW, 'ko', koT);
  assert.match(friday, /11월 6일/);
  assert.match(friday, /금/);
  assert.match(friday, /오전 8:00$/);
  assert.doesNotMatch(friday, /2026/);
  assert.match(formatScheduleWhen(new Date(2027, 0, 2, 9, 0), NOW, 'ko', koT), /2027/);
  assert.equal(formatScheduleWhen('not a date', NOW, 'ko', koT), '');
});

test('calendar days count by local date, not by 24 hours', () => {
  assert.equal(calendarDayDiff(new Date(2026, 10, 5, 0, 5), new Date(2026, 10, 4, 23, 55)), 1);
  assert.equal(calendarDayDiff(new Date(2026, 10, 4, 0, 0), new Date(2026, 10, 4, 23, 59)), 0);
});

test('repeat labels: 매일 08:00 · 평일 08:00 · n분마다 · n시간마다, none for a one-shot', () => {
  assert.equal(formatRepeatLabel(row({ repeat: { kind: 'daily', time: '08:00' } }), koT), '매일 08:00');
  assert.equal(formatRepeatLabel(row({ repeat: { kind: 'weekdays', time: '08:00' } }), koT), '평일 08:00');
  assert.equal(formatRepeatLabel(row({ repeatEveryMinutes: 30 }), koT), '30분마다');
  assert.equal(formatRepeatLabel(row({ repeatEveryMinutes: 240 }), koT), '4시간마다');
  assert.equal(formatRepeatLabel(row({}), koT), null);
});

test('groups: pending soonest first, missed (last 7 days) newest first, naru\'s own resumes left out', () => {
  const rows = [
    row({ id: 'late', scheduledFor: '2026-11-06T08:00:00' }),
    row({ id: 'soon', scheduledFor: '2026-11-04T16:00:00' }),
    row({ id: 'resume', scheduledFor: '2026-11-04T15:30:00', serverCreated: true, createdBy: 'server' }),
    row({ id: 'missed-old', status: 'missed', missedAt: new Date(2026, 10, 1, 8).toISOString() }),
    row({ id: 'missed-new', status: 'missed', missedAt: new Date(2026, 10, 3, 8).toISOString() }),
    row({ id: 'missed-gone', status: 'missed', missedAt: new Date(2026, 9, 20, 8).toISOString() }),
    row({ id: 'sent', status: 'sent' }),
  ];
  const { pending, missed } = groupSchedules(rows, NOW);
  assert.deepEqual(pending.map((r) => r.id), ['soon', 'late']);
  assert.deepEqual(missed.map((r) => r.id), ['missed-new', 'missed-old']);
});

test('"예약 n" counts pending user and Claude rows on every computer, or one session\'s', () => {
  const rows = [
    row({ id: 'a', sessionId: 's1', createdBy: 'user' }),
    row({ id: 'b', sessionId: 's2', createdBy: 'claude', computerId: 'rm', computerName: 'RM' }),
    row({ id: 'c', sessionId: 's1', serverCreated: true, createdBy: 'server' }),
    row({ id: 'd', sessionId: 's1', status: 'missed' }),
  ];
  assert.equal(countPendingSchedules(rows), 2);
  assert.equal(countPendingSchedules(rows, 's1'), 1);
  assert.equal(countPendingSchedules(rows, 's3'), 0);
});

test('the creator mark is Claude only for Claude\'s rows', () => {
  assert.equal(scheduleCreator({ createdBy: 'claude' }), 'claude');
  assert.equal(scheduleCreator({ createdBy: 'user' }), 'user');
  assert.equal(scheduleCreator({}), 'user');
});

test('the per-session list keeps pending, failed and last week\'s missed; drops sent and cancelled', () => {
  const rows = [
    row({ id: 'p' }),
    row({ id: 'f', status: 'failed' }),
    row({ id: 'm', status: 'missed', missedAt: new Date(2026, 10, 3).toISOString() }),
    row({ id: 'old', status: 'missed', missedAt: new Date(2026, 9, 1).toISOString() }),
    row({ id: 's', status: 'sent' }),
    row({ id: 'c', status: 'cancelled' }),
  ];
  assert.deepEqual(sessionListRows(rows, NOW).map((r) => r.id), ['p', 'f', 'm']);
});

test('the composer preview of a weekday rule skips the weekend; a daily rule does not', () => {
  const friday9 = new Date(2026, 10, 6, 9, 0);
  const weekday = previewNextOccurrence({ kind: 'weekdays', time: '08:00' }, friday9)!;
  assert.equal(weekday.getDay(), 1, 'Friday after 8 → Monday');
  assert.equal(weekday.getDate(), 9);
  const daily = previewNextOccurrence({ kind: 'daily', time: '08:00' }, friday9)!;
  assert.equal(daily.getDay(), 6, 'Friday after 8 → Saturday');
  const sameDay = previewNextOccurrence({ kind: 'daily', time: '20:00' }, friday9)!;
  assert.equal(sameDay.getDate(), 6);
  assert.equal(previewNextOccurrence({ kind: 'daily', time: '25:00' }, friday9), null);
});

test('rule times must be HH:MM', () => {
  assert.equal(readRepeatTime('08:00'), '08:00');
  assert.equal(readRepeatTime('8:00'), null);
  assert.equal(readRepeatTime(''), null);
});

test('a schedule is listed by the title Claude gave it, else its "[…]" label, else its first line', () => {
  const long = '[운영 예약: 인스타 릴스 매일 게시] 직접 하지 말고 Agent 도구로 맡겨.';
  assert.equal(scheduleTitle(row({ content: long, options: { naruTitle: '릴스 게시' } })), '릴스 게시');
  assert.equal(scheduleBody(row({ content: long, options: { naruTitle: '릴스 게시' } })), long);
  assert.equal(scheduleTitle(row({ content: long })), '인스타 릴스 매일 게시');
  assert.equal(scheduleBody(row({ content: long })), '직접 하지 말고 Agent 도구로 맡겨.');
  assert.equal(scheduleTitle(row({ content: '[빌드 확인] 테스트 돌려' })), '빌드 확인');
  assert.equal(scheduleTitle(row({ content: 'README 첫 줄을 읽어서 알려 줘\n자세히' })), 'README 첫 줄을 읽어서 알려 줘');
  assert.equal(scheduleTitle(row({ content: 'x'.repeat(80) })).length, 60);
});

test('the dispatcher\'s busy skip reads in Korean at the local clock; other reasons pass through', () => {
  const at = new Date();
  at.setUTCHours(2, 0, 0, 0);
  const time = new Intl.DateTimeFormat('ko', { hour: 'numeric', minute: '2-digit' }).format(at);
  assert.equal(formatScheduleReason('Skipped at 02:00 UTC — the session was busy.', 'ko', koT), `${time}에 건너뜀 — 대화가 작업 중이었어요`);
  assert.equal(formatScheduleReason('Session not found', 'ko', koT), 'Session not found');
});
