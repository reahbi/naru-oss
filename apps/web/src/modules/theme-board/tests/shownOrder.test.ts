import { describe, expect, it } from 'vitest';

import { shownOrder } from '../ThemeBoard';

// naru (2026-12-02): the board shows the AI's options first, in the order the AI made them.
describe('shownOrder', () => {
  it('puts AI options first (in their order), then the user photo, then the board defaults', () => {
    const options = [
      { id: 'sumuk', source: 'server', createdAt: '2026-12-02T01:00:00Z' },
      { id: 'photo', source: 'user', createdAt: '2026-12-02T01:01:00Z' },
      { id: 'ai1', source: 'ai', createdAt: '2026-12-02T01:02:00Z' },
      { id: 'night', source: 'server', createdAt: '2026-12-02T01:00:00Z' },
      { id: 'ai2', source: 'ai', createdAt: '2026-12-02T01:05:00Z' },
    ];
    expect(shownOrder(options).map((o) => o.id)).toEqual(['ai1', 'ai2', 'photo', 'sumuk', 'night']);
    expect(options[0].id).toBe('sumuk');
  });
});
