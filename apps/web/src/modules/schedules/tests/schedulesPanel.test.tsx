import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { api } from '@/shared/api';
import type { ScheduledMessage } from '@/shared/types';
import { ScheduledMessageList } from '@/modules/chat/composer/ScheduledMessageList';
import { ScheduleMessagePopover } from '@/modules/chat/composer/ScheduleMessagePopover';
import SchedulesButton from '@/modules/schedules/SchedulesButton';
import { resetSchedulesStore } from '@/modules/schedules/schedulesStore';
import { resetSchedulesPolling } from '@/modules/schedules/useSchedules';

const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const ROWS: Partial<ScheduledMessage>[] = [
  { id: 'mine', sessionId: 's1', content: 'check the build', scheduledFor: soon(30), status: 'pending', createdBy: 'user', sessionTitle: 'Build session', projectName: 'naru', repeat: { kind: 'daily', time: '08:00' } },
  { id: 'claude', sessionId: 's2', content: 'README 첫 줄 알려 줘', scheduledFor: soon(2), status: 'pending', createdBy: 'claude', sessionTitle: 'Scratch', computerId: 'rm', computerName: 'RM' },
  { id: 'resume', sessionId: 's1', content: 'continue', scheduledFor: soon(5), status: 'pending', createdBy: 'server', serverCreated: true },
  { id: 'missed', sessionId: 's1', content: 'morning report', scheduledFor: soon(-120), missedAt: soon(-120), status: 'missed', createdBy: 'user', sessionTitle: 'Build session' },
];

const ok = (data: unknown[]) => ({ ok: true, json: async () => ({ data }) }) as unknown as Response;

function SessionProbe() {
  const { sessionId } = useParams();
  return <p data-testid="opened">{sessionId}</p>;
}

function renderWithRouter(node: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={node} />
        <Route path="/session/:sessionId" element={<SessionProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  resetSchedulesStore();
  resetSchedulesPolling();
  await i18n.changeLanguage('ko');
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('the sidebar shows "예약 n" without naru\'s own resumes, and the panel lists 대기 / 못 보냄', async () => {
  const list = vi.spyOn(api.scheduledMessages, 'list').mockResolvedValue(ok(ROWS));
  renderWithRouter(<SchedulesButton />);
  const button = await screen.findByText('일정 2');
  const callsBeforeOpen = list.mock.calls.length;

  fireEvent.click(button);
  const panel = await screen.findByRole('dialog');
  await waitFor(() => assert.ok(list.mock.calls.length > callsBeforeOpen, 'opening the panel re-reads'));

  const pending = within(panel).getByText('대기 · 2').closest('section')!;
  const pendingRows = within(pending as HTMLElement).getAllByText(/./, { selector: '[data-naru="schedule-row"] p.text-sm' });
  assert.deepEqual(pendingRows.map((node) => node.textContent), ['README 첫 줄 알려 줘', 'check the build']);
  assert.ok(within(pending as HTMLElement).getByText('· 매일 08:00'));
  assert.ok(within(pending as HTMLElement).getByText('RM'), 'the other computer is named');
  const claudeRow = panel.querySelector('[data-schedule-id="claude"]')!;
  assert.equal(claudeRow.querySelector('[data-naru="schedule-creator"]')?.getAttribute('data-creator'), 'claude');
  assert.match(claudeRow.querySelector('[data-naru="schedule-when"]')!.textContent!, /^오늘 오(전|후) \d+:\d\d$/);

  const missed = within(panel).getByText('못 보냄 (최근 7일) · 1').closest('section')!;
  assert.ok(within(missed as HTMLElement).getByText('컴퓨터가 꺼져 있었어요'));
  assert.equal(panel.querySelector('[data-schedule-id="resume"]'), null);
});

test('[취소] cancels through the API and the list re-reads; a session name opens that chat', async () => {
  let rows = ROWS;
  vi.spyOn(api.scheduledMessages, 'list').mockImplementation(async () => ok(rows));
  const cancel = vi.spyOn(api.scheduledMessages, 'cancel').mockImplementation(async (id: string) => {
    rows = rows.filter((row) => row.id !== id);
    return ok([]);
  });
  renderWithRouter(<SchedulesButton />);
  fireEvent.click(await screen.findByText('일정 2'));
  const panel = await screen.findByRole('dialog');
  fireEvent.click(within(panel.querySelector('[data-schedule-id="mine"]') as HTMLElement).getByText('취소'));
  await waitFor(() => assert.equal(cancel.mock.calls[0]?.[0], 'mine'));
  await waitFor(() => assert.equal(panel.querySelector('[data-schedule-id="mine"]'), null));
  assert.ok(screen.getByText('일정 1'));

  fireEvent.click(within(panel.querySelector('[data-schedule-id="claude"]') as HTMLElement).getByText('Scratch'));
  assert.equal((await screen.findByTestId('opened')).textContent, 's2');
});

test('the header chip counts only the open session and is hidden when it has none', async () => {
  vi.spyOn(api.scheduledMessages, 'list').mockResolvedValue(ok(ROWS));
  const { unmount } = renderWithRouter(<SchedulesButton sessionId="s2" />);
  const chip = await screen.findByText('일정 1');
  assert.equal(chip.closest('button')?.getAttribute('data-naru'), 'session-schedules-chip');
  unmount();
  renderWithRouter(<SchedulesButton sessionId="s9" />);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(document.querySelector('[data-naru="session-schedules-chip"]'), null);
});

test('the list above the composer shows missed ones dimmed and marks Claude\'s', () => {
  const now = new Date();
  render(
    <ScheduledMessageList
      now={now}
      onCancel={() => {}}
      scheduledMessages={[
        ROWS[1] as ScheduledMessage,
        ROWS[3] as ScheduledMessage,
        { ...(ROWS[0] as ScheduledMessage), id: 'sent', status: 'sent' },
      ]}
    />,
  );
  const rows = document.querySelectorAll('[data-naru="session-schedule-row"]');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].getAttribute('data-creator'), 'claude');
  assert.ok(within(rows[0] as HTMLElement).getByText('Claude'));
  assert.equal(rows[1].getAttribute('data-status'), 'missed');
  assert.match(rows[1].className, /opacity-60/);
  assert.match(rows[1].textContent!, /못 보냄 · .* · 컴퓨터가 꺼져 있었어요/);
});

test('the composer clock opens with an empty box and says to write first', async () => {
  const onSchedule = vi.fn();
  render(<ScheduleMessagePopover hasContent={false} onSchedule={onSchedule} />);
  const trigger = screen.getByRole('button', { name: '이 메시지 예약' });
  assert.equal((trigger as HTMLButtonElement).disabled, false);
  fireEvent.click(trigger);
  assert.ok(await screen.findByText('보낼 말을 먼저 쓰세요'));
  assert.equal(onSchedule.mock.calls.length, 0);
});

test('the composer clock offers 안 함 | 매일 | 평일 and sends a weekday rule with its time', async () => {
  const onSchedule = vi.fn();
  render(<ScheduleMessagePopover hasContent onSchedule={onSchedule} />);
  fireEvent.click(screen.getByRole('button', { name: '이 메시지 예약' }));
  for (const label of ['안 함', '매일', '평일']) assert.ok(await screen.findByRole('radio', { name: label }));
  fireEvent.click(screen.getByRole('radio', { name: '평일' }));
  const time = document.querySelector('[data-naru="schedule-rule-time"]') as HTMLInputElement;
  fireEvent.change(time, { target: { value: '07:30' } });
  assert.match(document.querySelector('[data-naru="schedule-rule-preview"]')!.textContent!, /^처음: .*오전 7:30$/);
  fireEvent.click(document.querySelector('[data-naru="schedule-rule-confirm"]')!);
  assert.deepEqual(onSchedule.mock.calls[0][0], { repeat: { kind: 'weekdays', time: '07:30' } });
});
