/**
 * naru (history-loading P0): Claude history no longer carries an agent's
 * steps — the card reads them when opened, and counts tools from the agent's
 * own report while collapsed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import { TranscriptSessionContext } from '@/modules/chat/context/TranscriptSessionContext';
import { createCachedDiffCalculator } from '@/modules/chat/utils/messageTransforms';
import type { ChatMessage, SubagentActivity } from '@/shared/types';

const { subagentActivity } = vi.hoisted(() => ({
  subagentActivity: vi.fn(async (_sessionId: string, _agentId: string) => ({
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      data: {
        agent: { id: 'a1b2c3d4e5f60718', model: 'claude-opus-5' },
        activity: [
          { kind: 'text', content: 'Looking at the repo' },
          { kind: 'tool', toolId: 't1', toolName: 'Read', toolInput: { file_path: '/repo/package.json' }, toolResult: { content: '{}', isError: false } },
        ] satisfies SubagentActivity[],
        activityCount: 2,
      },
    }),
  })),
}));
vi.mock('@/shared/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  api: { subagentActivity },
}));

const { SubagentPanel } = await import('@/modules/chat/tools/SubagentPanel');
const { attachSubagentActivityForExport } = await import('@/modules/chat/utils/subagentActivityForExport');

const createDiff = createCachedDiffCalculator();

const renderCard = (activity?: SubagentActivity[]) => render(
  <TranscriptSessionContext.Provider value={{ sessionId: 'session-1' }}>
    <SubagentPanel
      toolInput={{ subagent_type: 'Explore', description: 'Survey the repo' }}
      toolResult={{ content: 'The repo has two packages.', isError: false, toolUseResult: { isAsync: true, agentId: 'a1b2c3d4e5f60718' } }}
      subagent={{ id: 'a1b2c3d4e5f60718', type: 'Explore', status: 'completed', toolUseCount: 7 }}
      activity={activity}
      createDiff={createDiff}
    />
  </TranscriptSessionContext.Provider>,
);

afterEach(() => {
  subagentActivity.mockClear();
});

describe('an agent card without its steps in history', () => {
  it('counts tools from the agent report and reads nothing while collapsed', () => {
    renderCard();
    expect(screen.getByText('7 tools')).toBeTruthy();
    expect(subagentActivity).not.toHaveBeenCalled();
  });

  it('reads the steps when opened', async () => {
    renderCard();
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    await waitFor(() => expect(screen.getByText('Looking at the repo')).toBeTruthy());
    expect(subagentActivity).toHaveBeenCalledWith('session-1', 'a1b2c3d4e5f60718');
    expect(screen.getByText('claude-opus-5')).toBeTruthy();
  });

  it('keeps a longer timeline it already has (a live run) over the read', async () => {
    const live: SubagentActivity[] = [
      { kind: 'text', content: 'live one' },
      { kind: 'text', content: 'live two' },
      { kind: 'text', content: 'live three' },
    ];
    renderCard(live);
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    await waitFor(() => expect(subagentActivity).toHaveBeenCalled());
    expect(screen.getByText('live three')).toBeTruthy();
    expect(screen.queryByText('Looking at the repo')).toBeNull();
  });
});

describe('exporting a transcript', () => {
  it('reads every agent card’s steps first', async () => {
    const card = {
      type: 'assistant',
      content: '',
      timestamp: '2026-11-15T00:00:00.000Z',
      isToolUse: true,
      isSubagentContainer: true,
      toolName: 'Agent',
      subagent: { id: 'a1b2c3d4e5f60718', status: 'completed' },
    } as unknown as ChatMessage;
    const plain = { type: 'user', content: 'hi', timestamp: '2026-11-15T00:00:00.000Z' } as unknown as ChatMessage;

    const [first, second] = await attachSubagentActivityForExport('session-1', [plain, card]);
    expect(first).toBe(plain);
    expect(second.subagentActivity?.length).toBe(2);
    expect(second.subagent?.activityCount).toBe(2);
  });
});
