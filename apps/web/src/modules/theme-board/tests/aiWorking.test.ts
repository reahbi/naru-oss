import { describe, expect, it } from 'vitest';

import { AI_WAIT_LIMIT_MS, boardAiWorking } from '@/modules/theme-board/themeBoardApi';

// theme-pictures §4-F (2026-12-10): [이대로 바꾸기] stays shut while the board's AI works, never for good.
describe('boardAiWorking', () => {
  const now = Date.parse('2026-12-10T08:00:00Z');
  const line = (role: 'user' | 'assistant', secondsAgo: number) => ({ role, kind: 'text', text: 'x', at: new Date(now - secondsAgo * 1000).toISOString() });

  it('is working while the turn runs', () => {
    expect(boardAiWorking({ sessionId: 's', running: true, messages: [line('assistant', 5)] }, now, null)).toBe(true);
  });
  it('is working right after a message with no answer, and stops counting after the limit', () => {
    expect(boardAiWorking({ sessionId: 's', running: false, messages: [line('user', 10)] }, now, null)).toBe(true);
    expect(boardAiWorking({ sessionId: 's', running: false, messages: [line('user', AI_WAIT_LIMIT_MS / 1000 + 5)] }, now, null)).toBe(false);
  });
  it('counts a started chat with no lines yet (the board\'s own first message is hidden), within the limit', () => {
    const empty = { sessionId: 's', running: false, messages: [] };
    expect(boardAiWorking(empty, now, now - 30_000)).toBe(true);
    expect(boardAiWorking(empty, now, now - AI_WAIT_LIMIT_MS - 1)).toBe(false);
  });
  it('is done when the last line is the AI\'s, or there is no chat', () => {
    expect(boardAiWorking({ sessionId: 's', running: false, messages: [line('user', 50), line('assistant', 3)] }, now, null)).toBe(false);
    expect(boardAiWorking({ sessionId: null, running: false, messages: [] }, now, null)).toBe(false);
    expect(boardAiWorking(null, now, null)).toBe(false);
  });
});
