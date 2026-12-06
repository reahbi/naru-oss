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
 * naru (2026-11-22): a sent HTML page — a mock-up, a saved report — used to
 * offer only Download, because opening it in a tab would run its scripts in
 * naru's own origin. It now opens rendered in the same dialog text files use,
 * inside a frame with no `allow-same-origin`, and [Source] shows the markup.
 */

const OBJECT_URL = 'blob:shared-file';
URL.createObjectURL = vi.fn(() => OBJECT_URL);
URL.revokeObjectURL = vi.fn();

const PAGE = '<!doctype html><title>시안</title><body><h1>옆 화면 시안</h1><button>가</button></body>';

const sharedFile = (over: Record<string, unknown>) => ({
  content: JSON.stringify({ sent: true, asset: 'id-mockup.html', size: 2048, caption: null, ...over }),
});

beforeEach(() => {
  clearCachedBlobUrls();
  assetFetch.mockReset();
  assetFetch.mockResolvedValue({ ok: true, status: 200, blob: async () => new Blob([PAGE]) });
});

const openCard = (over: Record<string, unknown> = {}) => {
  const rendered = render(
    <SharedFileCard
      toolInput={{ path: '/tmp/ui-redesign-proposals.html' }}
      toolResult={sharedFile({ name: 'ui-redesign-proposals.html', mimeType: 'text/html', ...over })}
    />,
  );
  fireEvent.click(rendered.getByRole('button', { name: 'Open' }));
  return rendered;
};

const awaitFrame = () => waitFor(() => {
  const frame = document.querySelector('[data-naru="shared-file-html"]') as HTMLIFrameElement | null;
  assert.ok(frame, 'the page should render in a frame');
  return frame;
});

test('an HTML page opens rendered in a sandboxed frame, never in a tab', async () => {
  const open = vi.fn();
  vi.stubGlobal('open', open);
  vi.stubGlobal('fetch', vi.fn(async () => ({ text: async () => PAGE })));

  openCard();
  const frame = await awaitFrame();

  assert.equal(frame.getAttribute('srcdoc'), PAGE);
  const sandbox = (frame.getAttribute('sandbox') ?? '').split(/\s+/);
  assert.ok(sandbox.includes('allow-scripts'), 'a mock-up stays clickable');
  // The whole point: an opaque origin, so the page cannot read naru's token or
  // reach this document, and cannot navigate naru away.
  assert.ok(!sandbox.includes('allow-same-origin'));
  assert.ok(!sandbox.includes('allow-top-navigation'));
  assert.equal(open.mock.calls.length, 0, 'nothing is opened in a tab');
  vi.unstubAllGlobals();
});

test('[Source] shows the markup instead, and [Page] goes back', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ text: async () => PAGE })));

  const { getByRole } = openCard();
  await awaitFrame();

  fireEvent.click(getByRole('button', { name: 'Source' }));
  const pre = await waitFor(() => {
    const found = document.querySelector('[data-naru="shared-file-preview"] pre');
    assert.ok(found, 'the markup should be shown as text');
    return found;
  });
  assert.equal(pre.textContent, PAGE);
  assert.equal(document.querySelector('[data-naru="shared-file-html"]'), null);

  fireEvent.click(getByRole('button', { name: 'Page' }));
  await awaitFrame();
  vi.unstubAllGlobals();
});

test('a page named .html but stored as plain text still previews rendered', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ text: async () => PAGE })));

  openCard({ mimeType: 'text/plain', name: 'saved-page.HTML' });
  await awaitFrame();
  vi.unstubAllGlobals();
});

test('a page too large to render still offers the download', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ text: async () => PAGE })));

  openCard({ size: 6 * 1024 * 1024 });
  const dialog = await waitFor(() => {
    const found = document.querySelector('[data-naru="shared-file-preview"]');
    assert.ok(found);
    return found;
  });
  assert.equal(document.querySelector('[data-naru="shared-file-html"]'), null);
  assert.match(dialog.textContent ?? '', /Too large to preview/);
  assert.ok(
    [...dialog.querySelectorAll('button')].some((button) => /Download/.test(button.textContent ?? '')),
    'the dialog keeps its download button',
  );
  vi.unstubAllGlobals();
});
