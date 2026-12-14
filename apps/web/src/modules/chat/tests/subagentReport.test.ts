import { describe, expect, it } from 'vitest';

import { parseSubagentReport } from '@/modules/chat/hooks/useChatMessages';
import { isNarrationItem } from '@/modules/chat/utils/turnLine';

// naru (docs/specs/cross-model-subagents.md): the message a conversation is woken with
// when work it handed another AI ends is naru's — one folded line, not the user's bubble.

const REPORT = [
  '[naru:subagent-report] 2 sub-agents you started with run_agent have finished.',
  'This is their report, not a message from the user: …',
  '',
  '<subagent-report id="xa_1a2b3c4d5e6f" provider="claude" model="claude-opus-5" role="plan review" status="completed">',
  'Three weak points: **A**, B, C.',
  '</subagent-report>',
  '<subagent-report id="xa_6f5e4d3c2b1a" provider="gemini" role="security check" status="failed">',
  'Failed: login expired',
  '</subagent-report>',
].join('\n');

describe('parseSubagentReport', () => {
  it('reads every report with its AI, model, job and outcome', () => {
    expect(parseSubagentReport(REPORT)).toEqual([
      { id: 'xa_1a2b3c4d5e6f', provider: 'claude', model: 'claude-opus-5', role: 'plan review', status: 'completed', body: 'Three weak points: **A**, B, C.' },
      { id: 'xa_6f5e4d3c2b1a', provider: 'gemini', model: null, role: 'security check', status: 'failed', body: 'Failed: login expired' },
    ]);
  });

  it('leaves an ordinary message alone, even one that quotes the mark later on', () => {
    expect(parseSubagentReport('지난번 [naru:subagent-report] 줄이 왜 접혀 보여?')).toBeNull();
    expect(parseSubagentReport('hello')).toBeNull();
  });

  it('is not narration that folds into the turn line', () => {
    expect(isNarrationItem({ type: 'assistant', content: '', timestamp: new Date(), isSubagentReport: true, subagentReport: [] } as never)).toBe(false);
  });
});
