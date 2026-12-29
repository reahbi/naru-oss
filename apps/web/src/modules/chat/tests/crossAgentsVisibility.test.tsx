import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import '@/modules/i18n';
import { CrossAgentSection, CrossAgentStrip, CrossAgentsContext, RunAgentCard, readStartedRunId, type CrossAgentsValue } from '@/modules/chat/transcript/CrossAgents';
import { parseSubagentWork } from '@/shared/context/SessionProtectionContext';
import { isAlwaysVisibleTool } from '@/modules/chat/utils/turnLine';
import type { CrossAgentRun } from '@/shared/types';

// naru (docs/specs/cross-model-subagents.md §14): handed-off work stays in view without the agent rail.

const run = (overrides: Partial<CrossAgentRun> = {}): CrossAgentRun => ({
  id: 'xa_1a2b3c4d5e6f',
  childSessionId: 'child-1',
  provider: 'gemini',
  model: 'gemini-4-neon',
  role: 'security check',
  prompt: 'Look at the login flow.',
  status: 'running',
  awaitingApproval: false,
  toolCount: 2,
  recent: [{ tool: 'Bash', detail: 'npm test' }],
  approvals: [],
  resultPreview: null,
  error: null,
  startedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
  finishedAt: null,
  reported: false,
  ...overrides,
});

const value = (runs: CrossAgentRun[]): CrossAgentsValue & { calls: Record<string, unknown[]> } => {
  const calls: Record<string, unknown[]> = { open: [], stop: [], answer: [] };
  return {
    runs,
    calls,
    onOpenChat: (id) => calls.open.push(id),
    onStop: (id) => calls.stop.push(id),
    onAnswer: (requestId, allow) => calls.answer.push([requestId, allow]),
  };
};

describe('the cross-agent strip (agent rail hidden)', () => {
  it('shows each running sub-agent with its job, time and current step, and opens its conversation', () => {
    const v = value([run(), run({ id: 'xa_000000000002', status: 'completed', finishedAt: new Date().toISOString() })]);
    render(<CrossAgentStrip {...v} />);
    const items = screen.getAllByRole('button', { name: /security check/ });
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain('Gemini');
    expect(items[0].textContent).toContain('12:');
    expect(items[0].textContent).toContain('Bash npm test');
    fireEvent.click(items[0]);
    expect(v.calls.open).toEqual(['child-1']);
  });

  it('lets an approval the sub-agent waits on be answered right there', () => {
    const v = value([run({ awaitingApproval: true, approvals: [{ requestId: 'req-1', tool: 'Bash', detail: 'touch x' }] })]);
    const { container } = render(<CrossAgentStrip {...v} />);
    expect(container.querySelector('[data-naru="cross-agent-approval"]')?.textContent).toContain('touch x');
    fireEvent.click(container.querySelector('[data-naru="cross-agent-allow"]') as Element);
    expect(v.calls.answer).toEqual([['req-1', true]]);
  });

  it('renders nothing when nothing runs', () => {
    const { container } = render(<CrossAgentStrip {...value([run({ status: 'completed' })])} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('the run_agent card in the transcript', () => {
  const started = { content: [{ type: 'text', text: 'Started sub-agent xa_1a2b3c4d5e6f (gemini) on "security check". It shows as a card…' }] };

  it('reads the run id only from a started call', () => {
    expect(readStartedRunId(started)).toBe('xa_1a2b3c4d5e6f');
    expect(readStartedRunId({ content: 'Not started: This conversation already has 4 sub-agents working.' })).toBeNull();
    expect(readStartedRunId(undefined)).toBeNull();
  });

  it('follows the live run and opens the child conversation', () => {
    const v = value([run({ awaitingApproval: true })]);
    const { container } = render(
      <CrossAgentsContext.Provider value={v}>
        <RunAgentCard toolInput={{ provider: 'gemini', role: 'security check', prompt: 'x' }} toolResult={started} />
      </CrossAgentsContext.Provider>,
    );
    const card = container.querySelector('[data-naru="run-agent-card"] button') as HTMLButtonElement;
    expect(card.disabled).toBe(false);
    expect(card.textContent).toContain('security check');
    fireEvent.click(card);
    expect(v.calls.open).toEqual(['child-1']);
  });

  it('says why a call did not start', () => {
    const { container } = render(
      <RunAgentCard toolInput={{ provider: 'codex', role: 'tests' }} toolResult={{ content: 'Not started: codex is not available on this computer.', isError: true }} />,
    );
    expect(container.textContent).toContain('codex is not available on this computer.');
  });

  it('never folds into the turn\'s steps', () => {
    expect(isAlwaysVisibleTool('mcp__naru__run_agent')).toBe(true);
  });
});

describe('the sidebar summary of handed-off work', () => {
  it('reads the running-sessions poll', () => {
    expect(parseSubagentWork({ count: 2, provider: 'claude', providers: ['claude', 'gemini'], role: 'x', startedAt: 1_700_000_000_000, awaitingApproval: true, stalled: false }))
      .toEqual({ count: 2, provider: 'claude', providers: ['claude', 'gemini'], role: 'x', startedAt: 1_700_000_000_000, awaitingApproval: true, stalled: false });
    expect(parseSubagentWork(undefined)).toBeNull();
    expect(parseSubagentWork({ provider: 'claude' })).toBeNull();
  });
});

describe('the cross-agent rail cards (Option 2 chips)', () => {
  it('shows model and think-level chips when effort is set, and omits the think-level chip when absent', () => {
    const runs = [
      run({ id: 'xa_1', provider: 'gemini', model: 'gemini-4-neon', effort: 'high', role: '설계안 적대 검증' }),
      run({ id: 'xa_2', provider: 'codex', model: 'gpt-6-luna', effort: null, role: '테스트 코드 리뷰', status: 'completed', finishedAt: new Date().toISOString() }),
    ];
    const { container } = render(
      <CrossAgentSection runs={runs} withHeading={false} onOpenChat={() => {}} onStop={() => {}} />,
    );
    const cards = container.querySelectorAll<HTMLElement>('[data-naru="cross-agent-card"]');
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector('[data-naru="agent-spec-model"]')?.textContent).toBe('Neon');
    expect(cards[0].querySelector('[data-naru="agent-spec-effort"]')?.textContent).toBe('High');
    expect(cards[1].querySelector('[data-naru="agent-spec-model"]')?.textContent).toBe('Luna');
    expect(cards[1].querySelector('[data-naru="agent-spec-effort"]')).toBeNull();
  });
});

vi.mock('@/shared/api', () => ({ api: {} }));
