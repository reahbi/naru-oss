import React from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DraftView } from '@/modules/theme-board/themeBoardApi';

let mockView: DraftView;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'ko' },
    t: (key: string, opts?: Record<string, unknown>) => {
      if (opts?.returnObjects) return ['따뜻한 수채화 감성', '지브리풍 애니메이션'];
      if (opts?.value !== undefined) return `${key}:${String(opts.value)}`;
      if (opts?.filled !== undefined && opts?.total !== undefined) return `${String(opts.filled)}/${String(opts.total)}`;
      if (opts?.count !== undefined) return `${key}:${String(opts.count)}`;
      return key;
    },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

vi.mock('@/shared/context/UiStyleContext', () => ({
  useUiStyle: () => ({ uiStyle: 'sumuk', setUiStyle: vi.fn() }),
}));

vi.mock('@/shared/fontChoice', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/shared/fontChoice')>();
  return {
    ...real,
    fetchFontStatus: vi.fn(async () => ({})),
    loadCatalogFont: vi.fn(async () => {}),
    readFontOverride: () => ({}),
  };
});

vi.mock('@/shared/api', () => ({
  authenticatedFetch: vi.fn(async () => ({ ok: true, json: async () => [] })),
}));

vi.mock('@/modules/theme-board/themeBoardApi', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/modules/theme-board/themeBoardApi')>();
  return {
    ...real,
    loadMakerChoices: vi.fn(async () => ({ choices: [{ value: 'claude|sonnet', label: 'Claude · Sonnet', provider: 'claude', model: 'sonnet' }], defaultValue: 'claude|sonnet' })),
    boardApi: {
      ...real.boardApi,
      get: vi.fn(async () => mockView),
      readChat: vi.fn(async () => ({ sessionId: null, running: false, messages: [] })),
    },
  };
});

import { ThemeBoardRoute } from '@/modules/theme-board/ThemeBoard';

const emptySlots = (): DraftView['draft']['slots'] => ({
  concept: { options: [], picked: null, pinned: false },
  landscape: { options: [], picked: null, pinned: false },
  chat: { options: [], picked: null, pinned: false },
  character: { options: [], picked: null, pinned: false },
  runner: { options: [], picked: null, pinned: false },
  icon: { options: [], picked: null, pinned: false },
  words: { options: [], picked: null, pinned: false },
});

const renderBoard = () => render(
  <MemoryRouter initialEntries={['/theme-board/d0123456789']}>
    <Routes>
      <Route path="/theme-board/:draftId" element={<ThemeBoardRoute />} />
    </Routes>
  </MemoryRouter>,
);

describe('ThemeBoardRoute', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
      unobserve() {}
    } as never;
  });

  it('shows photo guidance and empty slots without Sumuk cards on a fresh board', async () => {
    mockView = {
      draft: {
        id: 'd0123456789',
        name: { ko: '새 테마', en: 'New theme' },
        packId: 'my-theme',
        basedOn: null,
        materials: { concept: '', photo: null },
        model: 'sonnet',
        provider: 'claude',
        slots: emptySlots(),
        notes: [],
        chatSessionId: null,
        updatedAt: '2026-12-22T00:00:00Z',
      },
      assets: {},
      concepts: {},
      variants: [],
      pictures: { running: 0, failed: [], service: { service: 'agy', label: 'Antigravity' } },
    };

    const { container } = renderBoard();
    await waitFor(() => expect(container.querySelector('[data-naru="board-start-guide"]')).toBeTruthy());

    // No Sumuk iframe preview and no pre-populated options.
    expect(container.querySelector('[data-naru="board-preview"]')).toBeNull();
    expect(container.querySelectorAll('[data-naru="board-option"]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-naru="board-slot-empty"]')).toHaveLength(7);

    // Apply, try-on, and fill-with-AI (with no materials) stay disabled.
    expect((container.querySelector('[data-naru="board-apply"]') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector('[data-naru="board-try"]') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector('[data-naru="board-first"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows full wording on cards without truncation and lists all verses and fields below', async () => {
    const slots = emptySlots();
    slots.words = {
      picked: 'owords01',
      pinned: false,
      options: [
        {
          id: 'owords01',
          name: '설레는 축제',
          line: '결혼식 날처럼 밝고 경쾌한 축하 분위기',
          source: 'ai',
          value: {
            kind: 'own',
            words: {
              ko: {
                verses: [
                  ['꽃길 준비 끝!', '이제 손잡고 걸어요'],
                  ['두 사람의 하루가', '반짝이기 시작해요'],
                ],
                emptyDescription: '함께 열어 갈 멋진 하루를 골라 보세요.',
                listLabel: '반짝이는 진행 중',
                quiet: '지금은 조용히 다음 걸음을 기다리고 있어요.',
                chatEmptyTitle: '오늘은 어떤 멋진 일을 함께 해 볼까요',
                flowOnRiver: '축하 행렬',
                flowJournal: '우리의 기록',
              },
            },
          },
        },
      ],
    };

    mockView = {
      draft: {
        id: 'd0123456789',
        name: { ko: '꽃길', en: 'Flower Road' },
        packId: 'flower-road',
        basedOn: null,
        materials: { concept: '결혼식', photo: null },
        model: 'sonnet',
        provider: 'claude',
        slots,
        notes: [],
        chatSessionId: 's1',
        updatedAt: '2026-12-22T00:00:00Z',
      },
      assets: {},
      concepts: {},
      variants: [],
      pictures: { running: 0, failed: [], service: { service: 'agy', label: 'Antigravity' } },
    };

    const { container } = renderBoard();
    await waitFor(() => expect(container.querySelector('[data-naru="board-words-preview"]')).toBeTruthy());

    // Live preview appears once content exists and apply is enabled.
    expect(container.querySelector('[data-naru="board-preview"]')).toBeTruthy();
    expect((container.querySelector('[data-naru="board-apply"]') as HTMLButtonElement).disabled).toBe(false);

    // Card shows full verse and phrases without `truncate` class.
    const wordCard = container.querySelector('[data-slot="words"] [data-naru="board-option"]')!;
    expect(wordCard.textContent).toContain('꽃길 준비 끝! / 이제 손잡고 걸어요');
    expect(wordCard.textContent).toContain('오늘은 어떤 멋진 일을 함께 해 볼까요');
    expect(wordCard.querySelector('.truncate')).toBeNull();

    // Detail preview below shows ALL verses and ALL populated fields.
    const preview = container.querySelector('[data-naru="board-words-preview"]')!;
    expect(preview.textContent).toContain('두 사람의 하루가');
    expect(preview.textContent).toContain('반짝이기 시작해요');
    expect(preview.textContent).toContain('함께 열어 갈 멋진 하루를 골라 보세요.');
    expect(preview.textContent).toContain('지금은 조용히 다음 걸음을 기다리고 있어요.');
    expect(preview.textContent).toContain('축하 행렬');
    expect(preview.textContent).toContain('우리의 기록');
    expect(screen.getAllByText('설레는 축제')).toHaveLength(2);
  });

  it('renders photo next-step banner, per-slot skeleton & retry cards, lightbox zoom, and icon dock preview', async () => {
    const slots = emptySlots();
    slots.landscape = {
      picked: 'oland01',
      pinned: false,
      options: [
        { id: 'oland01', name: '수채화 창가', line: '따뜻한 창가', source: 'ai', value: { kind: 'base' } },
      ],
    };
    slots.icon = {
      picked: 'oicon01',
      pinned: false,
      options: [
        { id: 'oicon01', name: '캐릭터 아이콘', source: 'ai', value: { mark: 'character', tile: 'background' } },
      ],
    };

    mockView = {
      draft: {
        id: 'd0123456789',
        name: { ko: '치즈냥', en: 'Cheese Cat' },
        packId: 'cheese-cat',
        basedOn: null,
        materials: { concept: '', photo: 'aphoto00001' },
        model: 'sonnet',
        provider: 'claude',
        slots,
        notes: [],
        chatSessionId: null,
        updatedAt: '2026-12-22T01:00:00Z',
      },
      assets: {
        aphoto00001: { id: 'aphoto00001', file: 'aphoto00001.png', kind: 'photo', width: 1200, height: 800, source: 'user' },
      },
      concepts: {},
      variants: [],
      pictures: {
        running: 1,
        jobs: [{ id: 1, slot: 'landscape', name: '애니메이션풍 저녁빛', startedAt: Date.now() }],
        failed: [{ id: 'f1', slot: 'landscape', name: '달빛 정원', why: '서버 혼잡', at: new Date().toISOString(), canRetry: true }],
        service: { service: 'agy', label: 'Antigravity' },
      },
    };

    const { container } = renderBoard();
    await waitFor(() => expect(container.querySelector('[data-naru="board-next-ai-banner"]')).toBeTruthy());

    // Per-slot skeleton & retryable failure cards render inside the landscape slot.
    expect(container.querySelectorAll('[data-slot="landscape"] [data-naru="board-slot-skeleton"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-slot="landscape"] [data-naru="board-slot-failure"]')).toHaveLength(1);
    expect(container.querySelector('[data-naru="board-slot-retry"]')).toBeTruthy();

    // Icon dock preview renders below the icon slot.
    expect(container.querySelector('[data-slot="icon"] [data-naru="board-icon-dock-preview"]')).toBeTruthy();

    // Clicking zoom opens the lightbox modal.
    const zoomBtn = container.querySelector('[data-slot="landscape"] [data-naru="board-option-zoom"]') as HTMLButtonElement;
    expect(zoomBtn).toBeTruthy();
    fireEvent.click(zoomBtn);
    expect(container.querySelector('[data-naru="board-lightbox"]')).toBeTruthy();
  });
});
