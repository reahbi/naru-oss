import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import SharedFileCard from '@/modules/chat/tools/naru/SharedFileCard';
import { clearCachedBlobUrls } from '@/modules/chat/utils/assetBlobCache';

const assetFetch = vi.fn();
vi.mock('@/shared/api', () => ({
  assetFetch: (...args: unknown[]) => assetFetch(...args),
}));

/**
 * Opening a sent Markdown file used to window.open its blob: URL, which the
 * Windows desktop app answered with "find an app for 'blob'". The file now
 * opens in a dialog on the page, rendered like a chat reply.
 */

const OBJECT_URL = 'blob:shared-file';
URL.createObjectURL = vi.fn(() => OBJECT_URL);
URL.revokeObjectURL = vi.fn();

const sharedFile = (over: Record<string, unknown>) => ({
  content: JSON.stringify({ sent: true, asset: 'id-report.md', size: 64, caption: null, ...over }),
});

beforeEach(() => {
  clearCachedBlobUrls();
  assetFetch.mockReset();
  assetFetch.mockResolvedValue({ ok: true, status: 200, blob: async () => new Blob(['x']) });
});

test('a Markdown file opens rendered in the app, not in a blob: window', async () => {
  const open = vi.fn();
  vi.stubGlobal('open', open);
  vi.stubGlobal('fetch', vi.fn(async () => ({ text: async () => '# 조사 보고서\n\n- 첫째\n- 둘째\n\n수수료 약 4~6%, 매입가 55,000~58,000원 이하\n\n신고는 **일반식품(혼합음료)**이라 필요 없다\n\n| a | b |\n|---|---|\n| 1 | 2 |' })));

  const { getByRole } = render(
    <SharedFileCard toolInput={{ path: '/tmp/보고서.md' }} toolResult={sharedFile({ name: '보고서.md', mimeType: 'text/markdown' })} />,
  );
  fireEvent.click(getByRole('button', { name: 'Open' }));

  const heading = await waitFor(() => {
    const found = document.querySelector('[data-naru="shared-file-preview"] h1');
    assert.ok(found, 'the heading should be rendered as Markdown');
    return found;
  });
  assert.equal(heading.textContent, '조사 보고서');
  const preview = document.querySelector('[data-naru="shared-file-preview"]')!;
  assert.equal(preview.querySelectorAll('li').length, 2);
  assert.ok(preview.querySelector('table'), 'GFM tables render');
  // Korean ranges (4~6%, 55,000~58,000원) stay text instead of striking out what lies between.
  assert.equal(preview.querySelector('del'), null);
  assert.match(preview.textContent ?? '', /4~6%, 매입가 55,000~58,000원/);
  // A closing ** between punctuation and a Korean letter still makes bold.
  assert.equal(preview.querySelector('strong')?.textContent, '일반식품(혼합음료)');
  assert.equal(open.mock.calls.length, 0);
  vi.unstubAllGlobals();
});

test('a JSON file opens pretty-printed as plain text', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ text: async () => '{"a":1}' })));

  const { getByRole } = render(
    <SharedFileCard toolInput={{ path: '/tmp/a.json' }} toolResult={sharedFile({ name: 'a.json', mimeType: 'application/json', asset: 'id-a.json' })} />,
  );
  fireEvent.click(getByRole('button', { name: 'Open' }));

  const pre = await waitFor(() => {
    const found = document.querySelector('[data-naru="shared-file-preview"] pre');
    assert.ok(found);
    return found;
  });
  assert.equal(pre.textContent, '{\n  "a": 1\n}');
  vi.unstubAllGlobals();
});
