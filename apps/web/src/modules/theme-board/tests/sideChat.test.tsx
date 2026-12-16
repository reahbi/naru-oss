import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) => (opts?.count !== undefined ? `${key}:${opts.count}` : key),
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const at = '2026-12-16T01:00:00Z';
vi.mock('@/modules/theme-board/themeBoardApi', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/modules/theme-board/themeBoardApi')>();
  return {
    ...real,
    boardApi: {
      ...real.boardApi,
      readChat: vi.fn(async () => ({
        sessionId: 's1',
        running: false,
        messages: [
          { role: 'user', kind: 'text', text: '이 사진으로 테마 만들어 줘', at },
          { role: 'assistant', kind: 'tool_use', text: 'theme_asset', at },
          { role: 'assistant', kind: 'tool_use', text: 'theme_asset', at },
          { role: 'assistant', kind: 'tool_use', text: 'theme_board_add', at },
          { role: 'assistant', kind: 'text', text: '보드를 다 채웠어요.\n\n- **바로 볼 수 있는 것:** 색 조합 4가지', at },
        ],
      })),
    },
  };
});

import { SideChat } from '@/modules/theme-board/ThemeBoard';

// 2026-12-16: the board's answer showed raw `**` and one "· theme_asset" line per tool call.
describe('theme board chat', () => {
  it('draws the answer as markdown and folds a run of tool calls into one line', async () => {
    Element.prototype.scrollIntoView = vi.fn(); // jsdom has none
    const { container } = render(<SideChat draftId="d1" aiReady onClose={() => {}} onSent={() => {}} />);

    await waitFor(() => expect(screen.getByText('바로 볼 수 있는 것:')).toBeTruthy());
    expect(screen.getByText('바로 볼 수 있는 것:').tagName).toBe('STRONG');
    expect(container.textContent).not.toContain('**');

    const folds = container.querySelectorAll('[data-naru="board-chat-tools"]');
    expect(folds).toHaveLength(1);
    expect(screen.getByText('themeBoard.chat.toolSteps:3')).toBeTruthy();
  });
});
