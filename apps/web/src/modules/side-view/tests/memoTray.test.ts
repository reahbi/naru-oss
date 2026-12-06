import { afterEach, describe, expect, it } from 'vitest';

import i18n from '@/modules/i18n/config';
import type { PaneMemo } from '@/modules/side-view/desktopBrowser';
import {
  addTrayMemo,
  editTrayMemo,
  memoBatch,
  planBatchPictures,
  onTrayRemoved,
  onTraySent,
  removeTrayMemo,
  takeTrayForSend,
  takeTrayMemos,
  trayMemos,
} from '@/modules/side-view/memoTray';

// naru (M17 §15.4): the side view's memo batch, held until a message takes it.

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const PAGE = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

function memo(number: number, patch: Partial<PaneMemo> = {}): PaneMemo {
  return {
    number,
    note: `메모 ${number}`,
    kind: 'element',
    url: 'http://localhost:3107/apply',
    title: '신청',
    viewport: { width: 1280, height: 800 },
    rect: { x: 10, y: 20, width: 92, height: 38 },
    element: { tag: 'a', selector: '#apply > a', text: '신청서 보기', name: '', role: '' },
    password: false,
    scroll: { x: 0, y: 0 },
    picture: PIXEL,
    page: PAGE,
    ...patch,
  };
}

afterEach(() => {
  takeTrayMemos('s1');
  takeTrayMemos('s2');
});

describe('memo tray', () => {
  it('keeps memos per conversation, in order, and lets one be fixed or dropped', () => {
    addTrayMemo('s1', memo(1));
    addTrayMemo('s1', memo(2));
    addTrayMemo('s2', memo(1));
    expect(trayMemos('s1').map((item) => item.number)).toEqual([1, 2]);
    expect(trayMemos('s2')).toHaveLength(1);

    const [first, second] = trayMemos('s1');
    editTrayMemo('s1', first.id, '  더 굵게  ');
    editTrayMemo('s1', second.id, '   ');
    expect(trayMemos('s1').map((item) => item.note)).toEqual(['더 굵게', '메모 2']);

    const removed: number[] = [];
    const off = onTrayRemoved((sessionId, gone) => { if (sessionId === 's1') removed.push(gone.number); });
    removeTrayMemo('s1', second.id);
    off();
    expect(removed).toEqual([2]);
    expect(trayMemos('s1').map((item) => item.number)).toEqual([1]);
  });

  it('replaces a memo saved again under the same number', () => {
    addTrayMemo('s1', memo(1));
    addTrayMemo('s1', memo(1, { note: '다시' }));
    expect(trayMemos('s1').map((item) => item.note)).toEqual(['다시']);
  });

  it('sends one page picture per view, with close-ups only for small or unseen spots', () => {
    const big = { x: 30, y: 130, width: 600, height: 300 };
    const plan = planBatchPictures([
      memo(1, { rect: big }),
      memo(2),
      // Scrolled 2,000px down: the newest view does not show memo 1 or 2.
      memo(3, { rect: big, scroll: { x: 0, y: 2000 } }),
      memo(4, { url: 'http://localhost:3107/my', rect: big, page: null }),
    ]);
    expect(plan.pages.map((page) => [page.name, page.memo.number, page.numbers])).toEqual([
      // Named in memo order: the view holding pins 1·2 comes first.
      ['memo-page-1.jpg', 2, [1, 2]],
      ['memo-page-2.jpg', 3, [3]],
    ]);
    // 2 is small (a 92×38 button), 4 has no page picture (an older desktop app).
    expect([...plan.closeUps]).toEqual([[4, 'memo-4.png'], [2, 'memo-2.png']]);
  });

  it('adds a close-up only when the spot is small in the page picture', () => {
    // A 92×38 button: 61px tall in a narrow side view's picture (×1.6), 34px when opened wide (×0.89).
    expect([...planBatchPictures([memo(1, { pageScale: 1.6 })]).closeUps.keys()]).toEqual([]);
    expect([...planBatchPictures([memo(1, { pageScale: 0.89 })]).closeUps.keys()]).toEqual([1]);
  });

  it('keeps to the picture budget, page pictures first', () => {
    const many = Array.from({ length: 12 }, (_, i) => memo(i + 1, { url: `http://localhost:3107/p${i}` }));
    const plan = planBatchPictures(many);
    expect(plan.pages.length + plan.closeUps.size).toBe(8);
    expect(plan.pages).toHaveLength(8);
  });

  it('writes the batch as one message: the typed words first, the memos under their page (ko and en)', async () => {
    await i18n.changeLanguage('ko');
    const { text, files } = memoBatch([
      memo(2, { note: '여백 줄여 줘', element: null, kind: 'area', rect: { x: 30, y: 130, width: 350, height: 140 } }),
      memo(1, { note: '글씨 굵게\n그리고 크게' }),
      memo(3, { url: 'http://localhost:3107/my', note: '제목 바꿔', picture: null, page: null, password: true }),
    ], '이것들 고쳐 줘');
    const lines = text.split('\n');
    expect(lines[0]).toBe('이것들 고쳐 줘');
    expect(text).toContain('[옆 화면 메모 3개]');
    expect(lines.filter((line) => line.startsWith('페이지 '))).toEqual([
      '페이지 http://localhost:3107/apply · 화면 1280×800 · 그림 memo-page-1.jpg(핀 1·2)',
      '페이지 http://localhost:3107/my · 화면 1280×800',
    ]);
    expect(text).toContain('1. 글씨 굵게 / 그리고 크게\n   대상: a "신청서 보기" (#apply > a) · x=10 y=20 92×38 · 확대 memo-1.png');
    expect(text).toContain('2. 여백 줄여 줘\n   대상: 영역 · x=30 y=130 350×140\n');
    expect(text).toContain('3. 제목 바꿔\n   대상: a "신청서 보기" (#apply > a) · x=10 y=20 92×38 · 그림 없음 · 비밀번호 칸은 그림에서 가림');
    expect(files.map((file) => [file.name, file.type])).toEqual([
      ['memo-page-1.jpg', 'image/jpeg'],
      ['memo-1.png', 'image/png'],
    ]);
    // Claude sees the pictures without names, after any the person attached: the text says which and in what order.
    expect(lines.at(-1)).toBe('이 메시지에 붙은 그림 중 마지막 2장이 메모 그림이고, 순서는 1) memo-page-1.jpg(핀 1·2이 찍힌 페이지 화면), 2) memo-1.png(메모 1 확대).');

    await i18n.changeLanguage('en');
    const enBatch = memoBatch([memo(1, { note: 'Make bold' })], 'Fix these');
    expect(enBatch.text).toContain('[Side-view memos: 1]');
    expect(enBatch.text).toContain('Target: a "신청서 보기"');
  });

  it('leads with a plain ask when nothing was typed', async () => {
    await i18n.changeLanguage('ko');
    expect(memoBatch([memo(1)]).text.split('\n')[0]).toBe('옆 화면 메모 1개를 반영해 줘.');
    await i18n.changeLanguage('en');
    expect(memoBatch([memo(1)]).text.split('\n')[0]).toBe('Please apply these 1 side-view memo(s).');
  });

  it('falls back to close-ups for memos from an older desktop app (no page picture)', () => {
    const { files } = memoBatch([memo(1, { page: undefined, scroll: undefined, rect: { x: 0, y: 0, width: 600, height: 300 } })]);
    expect(files.map((file) => file.name)).toEqual(['memo-1.png']);
  });

  it('hands the batch to a send, puts it back if the send stops short, and says when it went', () => {
    addTrayMemo('s1', memo(1));
    addTrayMemo('s1', memo(2));
    const extras = takeTrayForSend('s1', '');
    // One page picture (pins 1·2) and a close-up of each small button.
    expect(extras?.files.map((file) => file.name)).toEqual(['memo-page-1.jpg', 'memo-1.png', 'memo-2.png']);
    expect(trayMemos('s1')).toHaveLength(0);
    expect(takeTrayForSend('s1', '')).toBeNull();

    addTrayMemo('s1', memo(3));
    extras?.restore();
    expect(trayMemos('s1').map((item) => item.number)).toEqual([1, 2, 3]);

    const sent: string[] = [];
    const off = onTraySent((sessionId) => sent.push(sessionId));
    const again = takeTrayForSend('s1', '');
    again?.done();
    off();
    expect(sent).toEqual(['s1']);
    expect(trayMemos('s1')).toHaveLength(0);
  });
});
