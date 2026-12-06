import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import type * as ReactI18next from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as FlowApiModule from '@/modules/flow/api';
import type { FlowDaySession } from '@/modules/flow/api';
import { homeWorktreeSessions, originOf } from '@/modules/flow/origins';
import QuickAnswer from '@/modules/flow/QuickAnswer';
import { FRESH_DONE_MS, isFreshDone } from '@/modules/flow/rows';
import type { Project } from '@/shared/types';

// naru (2026-11-29): the flow answers in place, says where a session came from, and marks
// a boat that just came in.

const api = vi.hoisted(() => ({
  pending: vi.fn(),
  answer: vi.fn(),
  reply: vi.fn(),
}));
vi.mock('@/modules/flow/api', async (importOriginal) => {
  const actual = await importOriginal<typeof FlowApiModule>();
  return { ...actual, flowApi: { ...actual.flowApi, ...api } };
});
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key }),
}));

const session = (extra: Partial<FlowDaySession> = {}): FlowDaySession => ({
  sessionId: 's1', provider: 'claude', title: '장바구니 붙이기', archived: false, projectPath: '/shop', projectId: 'p', projectName: '가게', status: 'mine', waiting: 'question',
  turnCount: 2, firstStartedAt: '2026-11-29T01:00:00Z', lastEndedAt: '2026-11-29T01:10:00Z', latest: null, next: null, waitingFor: '담기 단추 색은?', ...extra,
});

afterEach(() => vi.clearAllMocks());

describe('QuickAnswer', () => {
  it('a pick question answers with the option pressed, then says it was sent', async () => {
    api.pending.mockResolvedValue({ pending: [{ kind: 'pick', requestId: 'r1', question: '담기 단추 색은?', header: null, multi: false, options: [{ label: '먹색', description: null }, { label: '주홍', description: null }] }] });
    api.answer.mockResolvedValue({ ok: true, error: null });
    render(<QuickAnswer session={session()} onOpenSession={() => {}} />);
    fireEvent.click(await screen.findByText('주홍'));
    expect(api.answer).toHaveBeenCalledWith('s1', { requestId: 'r1', choices: ['주홍'] });
    await screen.findByText('Sent — the work carries on.');
  });

  it('a worded question (정할 것) sends a short reply as a new turn', async () => {
    api.reply.mockResolvedValue({ ok: true, error: null });
    render(<QuickAnswer session={session({ status: 'idle', waiting: 'confirm' })} onOpenSession={() => {}} />);
    expect(api.pending).not.toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText('Write the answer'), { target: { value: '가 안으로 해 줘' } });
    fireEvent.click(screen.getByText('Send'));
    expect(api.reply).toHaveBeenCalledWith('s1', '가 안으로 해 줘');
    await screen.findByText('Sent — the work carries on.');
  });

  it('a computer on older code (no pending API) sends the person to the chat', async () => {
    api.pending.mockResolvedValue(null);
    const open = vi.fn();
    render(<QuickAnswer session={session()} onOpenSession={open} />);
    fireEvent.click(await screen.findByText('Answer in the chat'));
    expect(open).toHaveBeenCalledWith('s1');
  });

  it('a refused send shows the reason and lets the person try again', async () => {
    api.pending.mockResolvedValue({ pending: [{ kind: 'approval', requestId: 'r2', toolName: 'Bash', summary: 'npm test' }] });
    api.answer.mockResolvedValue({ ok: false, error: 'That request is no longer waiting.' });
    render(<QuickAnswer session={session()} onOpenSession={() => {}} />);
    fireEvent.click(await screen.findByText('Allow'));
    await waitFor(() => expect(screen.getByText('That request is no longer waiting.')).toBeTruthy());
    expect(screen.getByText('Allow')).toBeTruthy();
  });
});

describe('originOf', () => {
  const repo = { projectId: 'repo', displayName: 'shop', fullPath: '/shop' } as Project;
  const wt = { projectId: 'wt', displayName: 'shop · 결제 오류', fullPath: '/shop-worktrees/pay', worktreeOf: { projectId: 'repo', branch: 'wt/pay' } } as Project;

  it('names the worktree and the mailbox item that started the session', () => {
    const origin = originOf({ sessionId: 's1', projectPath: '/shop-worktrees/pay/' }, [repo, wt], [{ sessionId: 's1', label: '문의', kind: 'inquiry', title: '결제 단추가 안 눌려요', ruleId: 'rule-1' }]);
    expect(origin.worktree?.name).toBe('결제 오류');
    expect(origin.mailbox).toEqual({ label: '문의', title: '결제 단추가 안 눌려요', auto: true });
  });

  it('files a worktree session under its repository and still knows where it works', () => {
    const [moved, kept] = homeWorktreeSessions([session({ projectPath: '/shop-worktrees/pay', projectName: 'shop · 결제 오류' }), session({ sessionId: 's2', projectPath: '/shop' })], [repo, wt]);
    expect(moved).toMatchObject({ projectPath: '/shop', projectId: 'repo', projectName: 'shop', workPath: '/shop-worktrees/pay' });
    expect(kept.workPath).toBeUndefined();
    expect(originOf(moved, [repo, wt], []).worktree?.name).toBe('결제 오류');
  });

  it('a session in the original checkout with no mailbox item has no origin', () => {
    expect(originOf({ sessionId: 's2', projectPath: '/shop' }, [repo, wt], [])).toEqual({ worktree: null, mailbox: null });
  });
});

describe('isFreshDone', () => {
  const now = Date.parse('2026-11-29T02:00:00Z');
  const done = (minutesAgo: number, extra: Partial<FlowDaySession> = {}) => session({
    status: 'idle', waiting: null, latest: { index: 3, head: '고쳤어요', preview: '', endedAt: new Date(now - minutesAgo * 60_000).toISOString(), outcome: 'done' }, ...extra,
  });
  it('marks a quiet row that finished well within the last minutes', () => {
    expect(isFreshDone(done(5), now)).toBe(true);
    expect(isFreshDone(done(FRESH_DONE_MS / 60_000 + 1), now)).toBe(false);
  });
  it('not for a stopped turn, a row that waits on you, or one marked done', () => {
    expect(isFreshDone(done(5, { latest: { index: 3, head: null, preview: '', endedAt: new Date(now - 300_000).toISOString(), outcome: 'stopped' } }), now)).toBe(false);
    expect(isFreshDone(done(5, { waiting: 'confirm' }), now)).toBe(false);
    expect(isFreshDone(done(5, { done: true }), now)).toBe(false);
  });
});
