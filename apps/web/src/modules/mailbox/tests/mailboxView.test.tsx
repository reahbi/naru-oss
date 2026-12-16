import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import '@/modules/i18n';
import { mailboxApi, type MailboxItem, type MailboxView as Data } from '@/modules/mailbox/api';
import MailboxProjectBadge from '@/modules/mailbox/MailboxProjectBadge';
import { useMailboxProjectMenuItem } from '@/modules/mailbox/useMailboxProjectMenuItem';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import MailboxView from '@/modules/mailbox/MailboxView';
import { mailboxFocus, setMailboxSnapshot } from '@/modules/mailbox/mailboxStore';

const now = new Date().toISOString();
const item = (patch: Partial<MailboxItem>): MailboxItem => ({
  id: 'i1', channelId: 'ch_1', channelName: '검수실', projectPath: '/work/bookshop', kind: 'review.decision', label: '✕ 판정', todo: true,
  title: '쇼팽 p3 마디 12–16', body: '셋째 박 붙임줄이 빠졌어요.', link: null, group: null, occurredAt: null, receivedAt: now,
  state: 'new', sessionId: null, sessionTitle: null, result: null, startedAt: null, doneAt: null, ...patch,
});
const data = (items: MailboxItem[]): Data => ({ connected: true, lastPollAt: now, lastError: null, channels: [{ id: 'ch_1', name: '검수실', projectPath: '/work/bookshop' }], items });

afterEach(() => {
  vi.restoreAllMocks();
  setMailboxSnapshot(null);
});

test('mailbox: a new to-do has the start button; starting asks the hub once', async () => {
  const view = vi.spyOn(mailboxApi, 'view').mockResolvedValue(data([item({})]));
  const start = vi.spyOn(mailboxApi, 'start').mockResolvedValue({ sessionId: 's1', title: '검수실 · ✕ 판정: 쇼팽' });
  setMailboxSnapshot(data([item({})]));
  render(<MailboxView onOpenSession={() => {}} />);
  assert.ok(screen.getByText('쇼팽 p3 마디 12–16'));
  assert.ok(screen.getByText('bookshop · 검수실'));
  fireEvent.click(document.querySelector('[data-naru-mailbox-start]') as HTMLElement);
  await waitFor(() => assert.equal(start.mock.calls.length, 1));
  assert.equal(start.mock.calls[0][0], 'i1');
  await waitFor(() => assert.ok(view.mock.calls.length >= 1));
});

test('mailbox: a started item links to its conversation and shows the result', () => {
  const opened: string[] = [];
  setMailboxSnapshot(data([item({ state: 'done', sessionId: 's9', sessionTitle: '검수실 · ✕ 판정: 쇼팽', result: 'p3 붙임줄을 고침' })]));
  render(<MailboxView onOpenSession={(id) => opened.push(id)} />);
  assert.ok(document.querySelector('[data-naru-mailbox-start]') !== null, 'a finished item can start a new conversation again');
  assert.ok(screen.getByText(/p3 붙임줄을 고침/));
  fireEvent.click(screen.getByText(/대화 열기|Open conversation/));
  assert.deepEqual(opened, ['s9']);
});

test('mailbox: the project badge counts only new to-dos and opens the mailbox on that project', () => {
  setMailboxSnapshot(data([item({}), item({ id: 'i2', todo: false }), item({ id: 'i3', state: 'done' }), item({ id: 'i4', projectPath: '/work/other' })]));
  render(<MailboxProjectBadge projectPath="/work/bookshop" />);
  const badge = document.querySelector('[data-naru-mailbox-badge]') as HTMLElement;
  assert.equal(badge.textContent, '1');
  fireEvent.click(badge);
  assert.equal(mailboxFocus.get()?.projectPath, '/work/bookshop');
});

test('mailbox: not connected yet says so instead of an empty list', () => {
  setMailboxSnapshot({ connected: false, lastPollAt: null, lastError: null, channels: [], items: [] });
  render(<MailboxView onOpenSession={() => {}} />);
  assert.ok(document.querySelector('[data-naru-mailbox="unconnected"]'));
});

function Opened() {
  return <p data-testid="opened">{useParams().sessionId}</p>;
}

/** A project's ⋯ menu, reduced to the mailbox entry it gets. */
function MenuEntry({ projectPath, remote }: { projectPath: string; remote: boolean }) {
  const entry = useMailboxProjectMenuItem(projectPath, remote);
  return entry ? <button type="button" data-entry={projectPath} title={entry.description} onClick={entry.onSelect}>{entry.label}</button> : null;
}

test('mailbox: a project without a channel gets a ⋯ menu entry that opens a channel conversation', async () => {
  setMailboxSnapshot(data([]));
  const chat = vi.spyOn(mailboxApi, 'channelChat').mockResolvedValue({ sessionId: 'new-s', title: '우체통 통로 만들기' });
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<><MenuEntry projectPath="/work/shop" remote={false} /><MenuEntry projectPath="/work/bookshop" remote={false} /><MenuEntry projectPath="/rm/macro" remote /></>} />
        <Route path="/session/:sessionId" element={<Opened />} />
      </Routes>
    </MemoryRouter>,
  );
  const entries = [...document.querySelectorAll('[data-entry]')].map((el) => el.textContent);
  assert.equal(entries.length, 2, 'other computers get no entry');
  assert.match(entries[0] ?? '', /^(우체통 통로 만들기|Open a mailbox channel)$/);
  assert.match(entries[1] ?? '', /^(이 프로젝트 우체통 보기|Open this project in the mailbox)$/, 'bookshop already has a channel');
  assert.doesNotMatch(document.querySelector('[data-entry="/work/shop"]')?.getAttribute('title') ?? '', /Claude/);
  fireEvent.click(document.querySelector('[data-entry="/work/shop"]') as HTMLElement);
  await waitFor(() => assert.equal(screen.getByTestId('opened').textContent, 'new-s'));
  assert.equal(chat.mock.calls[0][0], '/work/shop');
});

test('mailbox: outside a router the entry still shows and starts the conversation', async () => {
  setMailboxSnapshot(data([]));
  const chat = vi.spyOn(mailboxApi, 'channelChat').mockResolvedValue({ sessionId: 'new-s', title: 't' });
  render(<MenuEntry projectPath="/work/shop" remote={false} />);
  fireEvent.click(document.querySelector('[data-entry]') as HTMLElement);
  await waitFor(() => assert.equal(chat.mock.calls.length, 1));
});

test('mailbox: the channels panel lists each channel with what it brought, and removing asks first', async () => {
  setMailboxSnapshot(data([item({}), item({ id: 'i2', todo: false, state: 'new' })]));
  const remove = vi.spyOn(mailboxApi, 'removeChannel').mockResolvedValue(true);
  vi.spyOn(mailboxApi, 'view').mockResolvedValue(data([]));
  render(<MailboxView onOpenSession={() => {}} />);
  fireEvent.click(document.querySelector('[data-naru-mailbox-channels-toggle]') as HTMLElement);
  const row = document.querySelector('[data-naru-mailbox-channel="ch_1"]') as HTMLElement;
  assert.match(row.textContent ?? '', /검수실/);
  assert.match(row.textContent ?? '', /bookshop/);
  assert.match(row.textContent ?? '', /2/);
  fireEvent.click(screen.getByText(/^(지우기|Remove)$/));
  assert.equal(remove.mock.calls.length, 0, 'nothing removed before confirming');
  fireEvent.click(screen.getByText(/^(통로 지우기|Remove channel)$/));
  await waitFor(() => assert.equal(remove.mock.calls[0]?.[0], 'ch_1'));
});

test('mailbox: a notice does not repeat its label, links out, and can be put away', async () => {
  const done = vi.spyOn(mailboxApi, 'done').mockResolvedValue({ changed: true });
  vi.spyOn(mailboxApi, 'view').mockResolvedValue(data([]));
  setMailboxSnapshot(data([item({ id: 'n1', todo: false, label: '시험', title: '[시험] 통로 연결 확인', body: null, link: 'https://example.com/card' })]));
  render(<MailboxView onOpenSession={() => {}} />);
  const row = document.querySelector('[data-naru-mailbox-item="n1"]') as HTMLElement;
  assert.equal((row.textContent ?? '').match(/시험/g)?.length, 1, 'label hidden when the title starts with it');
  assert.equal(row.querySelector('a')?.getAttribute('href'), 'https://example.com/card');
  fireEvent.click(row.querySelector('[data-naru-mailbox-notice-done]') as HTMLElement);
  await waitFor(() => assert.equal(done.mock.calls[0]?.[0], 'n1'));
});

test('mailbox: a project with no channel offers to open one', () => {
  setMailboxSnapshot(data([]));
  mailboxFocus.set('/work/shop');
  render(<MailboxView onOpenSession={() => {}} />);
  assert.ok(document.querySelector('[data-naru-mailbox="no-channel"]'));
  assert.equal(document.querySelector('[data-naru-mailbox="empty"]'), null);
  mailboxFocus.set(null);
});

test('mailbox rules: a channel shows its rules; the user switches one on, and can pause all', async () => {
  const rule = { id: 'r1', channelId: 'ch_1', kind: 'review.decision', instruction: '검수실 의견 회수', enabled: false };
  setMailboxSnapshot({ ...data([item({})]), rules: [rule], autoPaused: false });
  const toggle = vi.spyOn(mailboxApi, 'setRuleEnabled').mockResolvedValue(true);
  const pause = vi.spyOn(mailboxApi, 'setAutoPaused').mockResolvedValue(null);
  vi.spyOn(mailboxApi, 'view').mockResolvedValue({ ...data([item({})]), rules: [{ ...rule, enabled: true }], autoPaused: false });
  render(<MailboxView onOpenSession={() => {}} />);
  fireEvent.click(document.querySelector('[data-naru-mailbox-channels-toggle]') as HTMLElement);
  const row = document.querySelector('[data-naru-mailbox-rule="r1"]') as HTMLElement;
  assert.match(row.textContent ?? '', /✕ 판정/, 'the kind reads as its label');
  assert.match(row.textContent ?? '', /검수실 의견 회수/);
  fireEvent.click(row.querySelector('[data-naru-mailbox-rule-switch]') as HTMLElement);
  await waitFor(() => assert.deepEqual(toggle.mock.calls[0], ['r1', true]));
  fireEvent.click(document.querySelector('[data-naru-mailbox-auto="on"]') as HTMLElement);
  await waitFor(() => assert.deepEqual(pause.mock.calls[0], [true]));
});

test('mailbox: the channel-setup request leaves the AI and its mode to the hub', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: { sessionId: 's7', title: 't' } }), { status: 200 }));
  const started = await mailboxApi.channelChat('/work/shop');
  assert.equal(started?.sessionId, 's7');
  const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
  assert.deepEqual(body, { projectPath: '/work/shop' }, 'no Claude permission mode rides along');
});

test('mailbox: every item that is not running can open a new conversation with its content', () => {
  setMailboxSnapshot(data([
    item({ id: 'a', state: 'new' }),
    item({ id: 'b', state: 'done', sessionId: 's1', sessionTitle: 't', result: 'r' }),
    item({ id: 'c', todo: false, label: '구매', title: '머그컵 1개' }),
    item({ id: 'd', state: 'working', sessionId: 's2', sessionTitle: 't2' }),
  ]));
  render(<MailboxView onOpenSession={() => {}} />);
  const has = (id: string) => Boolean(document.querySelector(`[data-naru-mailbox-item="${id}"] [data-naru-mailbox-start]`));
  assert.deepEqual(['a', 'b', 'c', 'd'].map(has), [true, true, true, false]);
});

test('mailbox: an item from an earlier day shows its date, today only the time; a removed channel has a name', () => {
  const old = new Date();
  old.setDate(old.getDate() - 13);
  old.setHours(11, 27, 0, 0);
  setMailboxSnapshot(data([
    item({ id: 'old', receivedAt: old.toISOString() }),
    item({ id: 'orphan', channelId: 'ch_gone', channelName: null, projectPath: null, todo: false, receivedAt: old.toISOString() }),
    item({ id: 'today' }),
  ]));
  render(<MailboxView onOpenSession={() => {}} />);
  const stampOf = (id: string) => document.querySelector(`[data-naru-mailbox-item="${id}"] time`) as HTMLElement;
  const day = old.toLocaleDateString(undefined, { day: 'numeric' });
  assert.ok(stampOf('old').textContent?.includes(day), `old item shows its day: ${stampOf('old').textContent}`);
  assert.match(stampOf('old').textContent ?? '', /11:27/);
  assert.match(stampOf('today').textContent ?? '', /^\d{2}:\d{2}$/);
  assert.ok(stampOf('old').getAttribute('title'), 'full date and time on hover');
  const orphan = document.querySelector('[data-naru-mailbox-item="orphan"]') as HTMLElement;
  assert.ok(!orphan.textContent?.includes('ch_gone'), 'no raw channel id');
  assert.match(orphan.textContent ?? '', /지운 통로|Removed channel/);
});

test('mailbox: only a web address becomes a link (security-hardening B6)', () => {
  setMailboxSnapshot(data([
    item({ id: 'ok', title: '정상 링크', link: 'https://example.com/card/123' }),
    item({ id: 'js', title: '스크립트 링크', link: 'javascript:alert(1)' }),
    item({ id: 'data', title: '데이터 링크', todo: false, link: 'data:text/html,<script>alert(1)</script>' }),
    item({ id: 'file', title: '파일 링크', todo: false, link: 'file:///etc/passwd' }),
    item({ id: 'notice', title: '알림 링크', todo: false, link: 'http://example.com/n' }),
  ]));
  vi.spyOn(mailboxApi, 'view').mockResolvedValue(data([]));
  render(<MailboxView onOpenSession={() => {}} />);
  const hrefs = (id: string) => Array.from(document.querySelectorAll(`[data-naru-mailbox-item="${id}"] a`)).map((a) => a.getAttribute('href'));
  assert.deepEqual(hrefs('ok'), ['https://example.com/card/123']);
  assert.deepEqual(hrefs('notice'), ['http://example.com/n']);
  for (const id of ['js', 'data', 'file']) assert.deepEqual(hrefs(id), [], id);
  // The news itself still shows.
  assert.ok(screen.getByText('스크립트 링크'));
  assert.ok(screen.getByText('파일 링크'));
});
