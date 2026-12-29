import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import '@/modules/i18n';
import { AgentRail } from '@/modules/chat/transcript/AgentRail';
import { firstParagraph, listAgentRailItems, readAgentResult } from '@/modules/chat/utils/agentRail';
import { formatAgentSpec } from '@/modules/chat/utils/modelLabel';
import type { ChatMessage, ScheduledMessage } from '@/shared/types';

const T0 = '2026-11-07T01:00:00.000Z';

const user = (content: string): ChatMessage => ({ type: 'user', content, timestamp: T0 });
const agent = (overrides: Partial<ChatMessage>): ChatMessage => ({
  type: 'assistant',
  content: '',
  timestamp: T0,
  isToolUse: true,
  toolName: 'Agent',
  isSubagentContainer: true,
  ...overrides,
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('listAgentRailItems', () => {
  it('lists the latest turn\'s agents with what each is doing, and older ones only while they run', () => {
    const items = listAgentRailItems([
      user('first'),
      agent({ toolId: 'old_done', toolInput: '{"description":"old"}', toolResult: { content: 'ok', isError: false } }),
      agent({ toolId: 'old_bg', toolInput: '{"description":"still going"}', taskStatus: { status: 'running', taskId: 'task_bg' } }),
      user('second'),
      agent({
        toolId: 'fg_a',
        toolInput: JSON.stringify({ description: '폴더 훑기 A', subagent_type: 'general-purpose', prompt: 'ls 해 봐' }),
        subagentActivity: [
          { kind: 'tool', toolName: 'Bash', toolInput: { command: 'cd /x && sleep 5' }, timestamp: '2026-11-07T01:00:03.000Z' },
          { kind: 'tool', toolName: 'Read', toolInput: { file_path: '/repo/src/ChatInterface.tsx' }, timestamp: '2026-11-07T01:00:09.000Z' },
        ],
      }),
      agent({
        toolId: 'fg_b',
        toolInput: '{"description":"폴더 훑기 B"}',
        toolResult: { content: 'done', isError: false },
        subagentActivity: [{ kind: 'tool', toolName: 'Bash', toolInput: { command: 'ls' }, timestamp: '2026-11-07T01:00:20.000Z' }],
      }),
      agent({
        toolId: 'bg_c',
        toolInput: '{"description":"배경 확인 C"}',
        toolResult: { content: 'launched', isError: false, toolUseResult: { isAsync: true, agentId: 'agent_c' } },
        taskStatus: { status: 'running', description: '6초 대기', usage: { toolUses: 2, totalTokens: 4200, durationMs: 1 } },
      }),
    ], undefined, true);

    // Running first, each group in launch order.
    expect(items.map((item) => [item.name, item.status])).toEqual([
      ['still going', 'running'],
      ['폴더 훑기 A', 'running'],
      ['배경 확인 C', 'running'],
      ['폴더 훑기 B', 'completed'],
    ]);
    const [, a, c, b] = items;
    expect(a.current).toEqual({ tool: 'Read', detail: 'ChatInterface.tsx' });
    expect(a.recent.map((step) => `${step.tool} ${step.detail}`)).toEqual(['Read ChatInterface.tsx', 'Bash sleep 5']);
    expect(a.agentType).toBe('general-purpose');
    expect(a.prompt).toBe('ls 해 봐');
    expect(b.durationMs).toBe(20_000);
    // Before its first call streams in, the progress event says what it is doing.
    expect(c.current).toEqual({ tool: '', detail: '6초 대기' });
    expect(c.taskId).toBe('agent_c');
    expect(c.toolCount).toBe(2);
  });

  it('leaves shell commands out, foreground or background, loaded or from the map', () => {
    const bash = (overrides: Partial<ChatMessage>): ChatMessage => ({
      type: 'assistant', content: '', timestamp: T0, isToolUse: true, toolName: 'Bash', ...overrides,
    });
    const items = listAgentRailItems([
      user('go'),
      // A foreground command that ran long reports as a task too.
      bash({ toolId: 'long', toolInput: '{"command":"uv tool install x"}', taskStatus: { status: 'completed', taskId: 'b1' } }),
      bash({ toolId: 'bg', toolInput: '{"command":"sleep 99","run_in_background":true}', taskStatus: { status: 'running', taskId: 'b2' } }),
      agent({ toolId: 'a', toolInput: '{"description":"조사"}' }),
    ], [
      { taskId: 'b3', toolUseId: 'unloaded_cmd', taskType: 'local_bash', description: 'pgrep', startedAt: 1 },
      { taskId: 'm1', toolUseId: 'unloaded_mon', taskType: 'local_monitor', description: 'watch', startedAt: 1 },
      { taskId: 'a2', toolUseId: 'unloaded_agent', taskType: 'local_agent', description: '다른 조사', startedAt: 1 },
    ], true);
    expect(items.map((item) => item.name)).toEqual(['조사', '다른 조사']);
  });

  it('reads what an agent handed back: structured, framed, folded from history, or from the live notification', () => {
    const framed = agent({
      toolId: 'fg',
      toolResult: {
        content: [{ type: 'text', text: '[Subagent hand-back] The text below is the final report. The report follows:\n  ## 조사 결과\n  \n  **버그 1건**을 찾았습니다.\n  - 둘째 줄\nagentId: a72 (use SendMessage with to: \'a72\')\n<usage>subagent_tokens: 1\ntool_uses: 2</usage>' }],
        isError: false,
      },
    });
    expect(readAgentResult(framed)).toBe('## 조사 결과\n\n**버그 1건**을 찾았습니다.\n- 둘째 줄');
    expect(firstParagraph(readAgentResult(framed))).toBe('버그 1건을 찾았습니다. 둘째 줄');

    const structured = agent({
      toolId: 'fg2',
      toolResult: { content: 'wrapped', isError: false, toolUseResult: { status: 'completed', content: [{ type: 'text', text: '깨끗한 답' }] } },
    });
    expect(readAgentResult(structured)).toBe('깨끗한 답');

    // Seen on a real turn (2026-11-13): a harness note ahead of the report, in both shapes.
    const noted = agent({
      toolId: 'fg3',
      toolResult: {
        content: [{ type: 'text', text: '  <tools-used-before-summary>Bash</tools-used-before-summary>\n  \n[Subagent hand-back] frame. The report follows:\n  홈 폴더 항목은 28개입니다.\nagentId: a16 (use SendMessage)\n<usage>tool_uses: 1</usage>' }],
        isError: false,
        toolUseResult: { status: 'completed', content: [{ type: 'text', text: '<tools-used-before-summary>Bash</tools-used-before-summary>\n' }, { type: 'text', text: '홈 폴더 항목은 28개입니다.' }] },
      },
    });
    expect(readAgentResult(noted)).toBe('홈 폴더 항목은 28개입니다.');
    expect(readAgentResult({ ...noted, toolResult: { ...noted.toolResult!, toolUseResult: undefined } })).toBe('홈 폴더 항목은 28개입니다.');

    const ack = { content: 'Async agent launched successfully. agentId: x', isError: false, toolUseResult: { isAsync: true, agentId: 'x' } };
    const items = listAgentRailItems([
      user('go'),
      agent({ toolId: 'bg_live', toolInput: '{"description":"배경"}', toolResult: ack, taskStatus: { status: 'completed', taskId: 'x' } }),
      agent({ toolId: 'bg_hist', toolInput: '{"description":"기록"}', toolResult: { ...ack, content: '접힌 보고' }, subagent: { id: 'y', status: 'completed' } }),
      agent({ toolId: 'bg_run', toolInput: '{"description":"도는 중"}', toolResult: ack, taskStatus: { status: 'running', taskId: 'z' } }),
      { type: 'assistant', content: 'Agent "배경" finished', timestamp: T0, isTaskNotification: true, taskNotificationToolUseId: 'bg_live', taskNotificationResult: '실시간 보고' },
    ], undefined, false);
    expect(items.map((item) => [item.name, item.result])).toEqual([
      ['도는 중', undefined],
      ['배경', '실시간 보고'],
      ['기록', '접힌 보고'],
    ]);
  });

  it('calls a foreground agent with no answer in a session that stopped running stopped, not running', () => {
    const [item] = listAgentRailItems([user('go'), agent({ toolId: 'x', toolInput: '{"description":"cut off"}' })], undefined, false);
    expect(item.status).toBe('stopped');
  });

  it('lists a running task whose launch row is not loaded from the activity map', () => {
    const items = listAgentRailItems([user('go')], [
      { taskId: 'task_w', toolUseId: 'not_loaded', taskType: 'local_workflow', description: 'd', workflowName: 'review', startedAt: 1 },
    ], false);
    expect(items).toMatchObject([{ key: 'task_w', kind: 'workflow', name: 'review', status: 'running', taskId: 'task_w' }]);
  });
});

describe('AgentRail', () => {
  const props = {
    tasks: undefined,
    sessionId: 'session-1',
  };

  it('shows a card per agent, opens one on click, stops a background task and folds to icons', () => {
    const sendMessage = vi.fn();
    const messages = [
      user('go'),
      agent({
        toolId: 'fg_a',
        toolInput: '{"description":"폴더 훑기 A","prompt":"ls 해 봐"}',
        subagentActivity: [{ kind: 'tool', toolName: 'Bash', toolInput: { command: 'sleep 5' } }],
      }),
      agent({
        toolId: 'bg_c',
        toolInput: '{"description":"배경 확인 C"}',
        toolResult: { content: 'launched', isError: false, toolUseResult: { isAsync: true, agentId: 'agent_c' } },
        taskStatus: { status: 'running', taskId: 'agent_c' },
      }),
    ];
    render(<AgentRail {...props} messages={messages} isProcessing sendMessage={sendMessage} />);

    const cards = screen.getAllByRole('button', { expanded: false }).filter((el) => el.dataset.naru === 'agent-rail-card');
    expect(cards.map((card) => card.textContent)).toEqual([
      expect.stringContaining('폴더 훑기 A'),
      expect.stringContaining('배경 확인 C'),
    ]);
    expect(cards[0].textContent).toContain('Bash sleep 5');
    expect(screen.getByText('2 agents running')).toBeTruthy();

    fireEvent.click(cards[1]);
    expect(cards[1].getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByText('Stop'));
    expect(sendMessage).toHaveBeenCalledWith({ type: 'chat.stop-task', sessionId: 'session-1', taskId: 'agent_c' });

    fireEvent.click(screen.getByRole('button', { name: 'Hide agents' }));
    expect(document.querySelector('[data-naru="agent-rail"]')?.getAttribute('data-collapsed')).toBe('true');
    expect(screen.getByRole('button', { name: '폴더 훑기 A' })).toBeTruthy();
    expect(localStorage.getItem('naru.agentRail.collapsed')).toBe('1');
  });

  it('says what a running agent was asked and what a finished one found', () => {
    const messages = [
      user('go'),
      agent({ toolId: 'r', toolInput: JSON.stringify({ description: '조사 A', prompt: 'Paseo 단축키를 모두 찾아.\n\n자세한 조건…' }) }),
      agent({
        toolId: 'd',
        toolInput: JSON.stringify({ description: '조사 B', prompt: '버그를 찾아' }),
        toolResult: { content: '## 결과\n\n환불할 때 금액을 두 번 뺍니다.\n\n자세히…', isError: false },
      }),
    ];
    render(<AgentRail {...props} messages={messages} isProcessing sendMessage={() => {}} />);
    const cards = document.querySelectorAll<HTMLElement>('[data-naru="agent-rail-card"]');
    expect(cards[0].querySelector('[data-naru="agent-rail-task"]')?.textContent).toBe('Task: Paseo 단축키를 모두 찾아.');
    expect(cards[1].querySelector('[data-naru="agent-rail-result"]')?.textContent).toBe('Result: 환불할 때 금액을 두 번 뺍니다.');
    expect(cards[1].querySelector('[data-naru="agent-rail-task"]')).toBeNull();

    fireEvent.click(cards[1]);
    expect(cards[1].textContent).toContain('버그를 찾아');
    expect(cards[1].textContent).toContain('자세히…');
  });

  it('comes back when a background agent\'s answer lands after the panel has left', () => {
    vi.useFakeTimers();
    const ack = { content: 'Async agent launched successfully.', isError: false, toolUseResult: { isAsync: true, agentId: 'x' } };
    const launch = (status: 'running' | 'completed') => agent({ toolId: 'bg', toolInput: '{"description":"임시 폴더 확인"}', toolResult: ack, taskStatus: { status, taskId: 'x' } });
    const { rerender } = render(<AgentRail {...props} messages={[user('go'), launch('running')]} isProcessing sendMessage={() => {}} />);
    // Seen on RM (2026-11-13): the agent ends, the panel leaves 10 s later, and the report lands a second after that.
    rerender(<AgentRail {...props} messages={[user('go'), launch('completed')]} isProcessing={false} sendMessage={() => {}} />);
    act(() => { vi.advanceTimersByTime(10_500); });
    expect(document.querySelector('[data-naru="agent-rail"]')).toBeNull();

    const report = { type: 'assistant', content: 'Agent finished', timestamp: T0, isTaskNotification: true, taskNotificationToolUseId: 'bg', taskNotificationResult: '임시 폴더 항목은 222개입니다.' };
    rerender(<AgentRail {...props} messages={[user('go'), launch('completed'), report]} isProcessing={false} sendMessage={() => {}} />);
    expect(document.querySelector('[data-naru="agent-rail-result"]')?.textContent).toBe('Result: 임시 폴더 항목은 222개입니다.');
    act(() => { vi.advanceTimersByTime(10_500); });
    expect(document.querySelector('[data-naru="agent-rail"]')).toBeNull();
  });

  it('stays a moment after everything finishes, then leaves; a session opened afterwards shows none', () => {
    vi.useFakeTimers();
    const running = [user('go'), agent({ toolId: 'a', toolInput: '{"description":"A"}' })];
    const finished = [user('go'), agent({ toolId: 'a', toolInput: '{"description":"A"}', toolResult: { content: 'ok', isError: false } })];
    const { rerender } = render(<AgentRail {...props} messages={running} isProcessing sendMessage={() => {}} />);
    expect(document.querySelector('[data-naru="agent-rail"]')).not.toBeNull();

    rerender(<AgentRail {...props} messages={finished} isProcessing={false} sendMessage={() => {}} />);
    expect(screen.getByText('Finished')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(10_500); });
    expect(document.querySelector('[data-naru="agent-rail"]')).toBeNull();

    const fresh = render(<AgentRail {...props} messages={finished} isProcessing={false} sendMessage={() => {}} />);
    expect(fresh.container.querySelector('[data-naru="agent-rail"]')).toBeNull();
  });
});

describe('AgentRail popup', () => {
  const props = { tasks: undefined, sessionId: 'session-1', sendMessage: () => {} };
  const running = agent({
    toolId: 'fg_a',
    toolInput: JSON.stringify({ description: '폴더 훑기 A', prompt: 'ls 해 봐\n그리고 길게 이어지는 조건\n셋\n넷\n다섯\n여섯\n일곱 번째 줄' }),
    subagentActivity: [{ kind: 'tool', toolName: 'Bash', toolInput: { command: 'sleep 5' } }],
  });
  const openPopup = (name: string) => {
    fireEvent.click(screen.getAllByText(name).find((el) => el.closest('[data-naru="agent-rail-card"]'))!);
    fireEvent.click(screen.getByText('See the whole work'));
    return document.querySelector<HTMLElement>('[data-naru="agent-detail"]');
  };

  it('opens what the agent was asked, each step and its answer over the chat, and closes', () => {
    render(<AgentRail {...props} messages={[user('go'), running]} isProcessing />);
    const dialog = openPopup('폴더 훑기 A');
    expect(dialog?.getAttribute('role')).toBe('dialog');
    expect(dialog?.textContent).toContain('일곱 번째 줄');
    expect(dialog?.textContent).toContain('sleep 5');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(document.querySelector('[data-naru="agent-detail"]')).toBeNull();
  });

  it('stays open, with the answer, after the work finishes and the panel would have left', () => {
    vi.useFakeTimers();
    const { rerender } = render(<AgentRail {...props} messages={[user('go'), running]} isProcessing />);
    openPopup('폴더 훑기 A');
    const done = { ...running, toolResult: { content: '<tools-used-before-summary>Bash</tools-used-before-summary>\n[Subagent hand-back] frame. The report follows:\n  홈 폴더 항목은 12개입니다.\nagentId: a16 (use SendMessage)\n<usage>tool_uses: 1</usage>', isError: false } };
    rerender(<AgentRail {...props} messages={[user('go'), done]} isProcessing={false} />);
    act(() => { vi.advanceTimersByTime(20_000); });
    const detail = document.querySelector('[data-naru="agent-detail"]')?.textContent ?? '';
    expect(detail).toContain('홈 폴더 항목은 12개입니다.');
    expect(detail).not.toContain('Subagent hand-back');
    expect(detail).not.toContain('tool_uses');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(document.querySelector('[data-naru="agent-rail"]')).toBeNull();
  });

  it('shows what the panel knows of work whose launch row is not loaded', () => {
    render(<AgentRail {...props} messages={[user('go')]} isProcessing tasks={[
      { taskId: 'task_a', toolUseId: 'not_loaded', taskType: 'local_agent', description: '앞서 시킨 조사', startedAt: 1 },
    ]} />);
    const dialog = openPopup('앞서 시킨 조사');
    expect(dialog?.textContent).toContain('앞서 시킨 조사');
  });
});

describe('AgentRail schedules', () => {
  const props = { sessionId: 's1', sendMessage: () => {} };
  const schedule = (patch: Partial<ScheduledMessage>): ScheduledMessage => ({
    id: 'sm',
    sessionId: 's1',
    content: 'hello',
    options: {},
    scheduledFor: '2099-01-02T07:00:00.000Z',
    status: 'pending',
    failureReason: null,
    repeatEveryMinutes: null,
    createdAt: T0,
    createdBy: 'claude',
    ...patch,
  });

  it('shows the session\'s schedules as titled cards with no agents, flags a skip, and cancels from an opened card', () => {
    const onCancel = vi.fn();
    const schedules = [
      schedule({ id: 'b', content: '[운영 예약: 인스타 스페인어 릴스 매일 게시] 직접 하지 말고…', scheduledFor: '2099-01-02T02:00:00.000Z', repeat: { kind: 'daily', time: '11:00' }, failureReason: 'Skipped at 02:00 UTC — the session was busy.' }),
      schedule({ id: 'a', content: '[운영 예약: 일본어 유튜브 업로드] 직접 하지 말고 Agent 도구로…', scheduledFor: '2099-01-01T07:00:00.000Z' }),
    ];
    render(<AgentRail {...props} messages={[user('go')]} isProcessing={false} schedules={schedules} onCancelSchedule={onCancel} />);

    const rail = document.querySelector('[data-naru="agent-rail"]') as HTMLElement;
    expect(rail.dataset.agents).toBe('false');
    const titles = [...document.querySelectorAll('[data-naru="schedule-rail-title"]')].map((el) => el.textContent);
    expect(titles).toEqual(['일본어 유튜브 업로드', '인스타 스페인어 릴스 매일 게시']);
    expect(rail.textContent).toContain('the chat was busy');
    expect(rail.textContent).not.toContain('직접 하지 말고');

    const cards = document.querySelectorAll<HTMLElement>('[data-naru="schedule-rail-card"]');
    fireEvent.click(cards[0]);
    expect(rail.textContent).toContain('직접 하지 말고 Agent 도구로');
    fireEvent.click(document.querySelector('[data-naru="schedule-rail-cancel"]') as HTMLElement);
    expect(onCancel).toHaveBeenCalledWith('a');
  });

  it('lists schedules under running agents', () => {
    const running = [user('go'), agent({ toolId: 'fg_a', toolInput: '{"description":"폴더 훑기 A"}' })];
    render(<AgentRail {...props} messages={running} isProcessing schedules={[schedule({ id: 'a', content: '[빌드 확인] 돌려' })]} />);
    expect(document.querySelectorAll('[data-naru="agent-rail-card"]').length).toBe(1);
    expect(document.querySelectorAll('[data-naru="schedule-rail-card"]').length).toBe(1);
    expect(screen.getByText('Scheduled 1')).toBeTruthy();
  });

  it('shows no panel with neither agents nor schedules', () => {
    render(<AgentRail {...props} messages={[user('go')]} isProcessing={false} schedules={[]} />);
    expect(document.querySelector('[data-naru="agent-rail"]')).toBeNull();
  });
});

describe('AgentRail spec chips (Option 2)', () => {
  it('formats short model and optional think-level labels across Claude, Gemini and Codex', () => {
    expect(formatAgentSpec('claude-opus-5[1m]', null)).toMatchObject({ modelLabel: 'Opus 1M', effortLabel: null });
    expect(formatAgentSpec('gemini-4-neon-high', null)).toMatchObject({ modelLabel: 'Neon', effortLabel: 'High' });
    expect(formatAgentSpec('Gemini Neon (High)', null)).toMatchObject({ modelLabel: 'Neon', effortLabel: 'High' });
    expect(formatAgentSpec('gpt-6-luna', null)).toMatchObject({ modelLabel: 'Luna', effortLabel: null });
    expect(formatAgentSpec('gpt-6-luna', 'xhigh')).toMatchObject({ modelLabel: 'Luna', effortLabel: 'XHigh' });
    expect(formatAgentSpec('auto', 'default')).toMatchObject({ modelLabel: null, effortLabel: null });
  });

  it('shows agent type and model chip on native cards, inheriting session model when omitted and omitting effort when absent', () => {
    const messages = [
      user('go'),
      agent({
        toolId: 'a1',
        toolInput: JSON.stringify({ description: '보안 취약점 점검', subagent_type: 'Explore', model: 'haiku' }),
      }),
      agent({
        toolId: 'a2',
        toolInput: JSON.stringify({ description: 'UI 구조 조사', subagent_type: 'Explore' }),
      }),
      agent({
        toolId: 'a3',
        toolInput: JSON.stringify({ description: '심층 검증', subagent_type: 'research', model: 'Gemini Neon (High)' }),
      }),
    ];
    render(
      <AgentRail
        sessionId="s1"
        provider="claude"
        model="claude-opus-5"
        messages={messages}
        isProcessing
        sendMessage={() => {}}
      />,
    );

    const cards = document.querySelectorAll<HTMLElement>('[data-naru="agent-rail-card"]');
    expect(cards).toHaveLength(3);
    expect(cards[0].querySelector('[data-naru="agent-spec-model"]')?.textContent).toBe('Haiku');
    expect(cards[0].querySelector('[data-naru="agent-spec-effort"]')).toBeNull();

    expect(cards[1].querySelector('[data-naru="agent-spec-model"]')?.textContent).toBe('Opus');
    expect(cards[1].querySelector('[data-naru="agent-spec-effort"]')).toBeNull();

    expect(cards[2].querySelector('[data-naru="agent-spec-model"]')?.textContent).toBe('Neon');
    expect(cards[2].querySelector('[data-naru="agent-spec-effort"]')?.textContent).toBe('High');
  });
});
