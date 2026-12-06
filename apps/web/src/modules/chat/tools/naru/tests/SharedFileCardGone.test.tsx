import assert from 'node:assert/strict';

import { render, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import SharedFileCard from '@/modules/chat/tools/naru/SharedFileCard';
import { clearCachedBlobUrls } from '@/modules/chat/utils/assetBlobCache';

const assetFetch = vi.fn();
vi.mock('@/shared/api', () => ({
  assetFetch: (...args: unknown[]) => assetFetch(...args),
}));

/**
 * naru (specs/file-transfer.md P1): the retention sweep deletes a stored asset
 * once it is old enough, but the tool call stays in the transcript forever. The
 * card has to say the copy was cleaned up — and name the path it came from —
 * rather than show a broken image or an HTTP error, and it must not offer
 * buttons that can only 404.
 */

URL.createObjectURL = vi.fn(() => 'blob:shared-file');
URL.revokeObjectURL = vi.fn();

const sharedFile = (over: Record<string, unknown> = {}) => ({
  content: JSON.stringify({
    sent: true, name: 'shot.png', asset: 'id-gone.png', size: 2259, mimeType: 'image/png', caption: null, ...over,
  }),
});

beforeEach(() => {
  // The blob cache outlives a single test, so each case starts from empty.
  clearCachedBlobUrls();
  assetFetch.mockReset();
});

test('an image whose asset was cleaned up names the original path and drops the buttons', async () => {
  assetFetch.mockResolvedValue({ ok: false, status: 404 });

  const { container } = render(
    <SharedFileCard toolInput={{ path: '/Users/me/shots/shot.png' }} toolResult={sharedFile()} />,
  );

  const card = await waitFor(() => {
    const found = container.querySelector('[data-naru="shared-file-gone"]');
    assert.ok(found, 'the card should switch to its cleaned-up state');
    return found;
  });

  assert.match(card.textContent ?? '', /\/Users\/me\/shots\/shot\.png/);
  assert.equal(container.querySelector('[data-naru="shared-file-download"]'), null);
  assert.equal(container.querySelector('img'), null);
});

test('a non-image finds out when it is clicked, so the transcript stays quiet', async () => {
  assetFetch.mockResolvedValue({ ok: false, status: 404 });

  const { container } = render(
    <SharedFileCard
      toolInput={{ path: '/tmp/report.zip' }}
      toolResult={sharedFile({ name: 'report.zip', asset: 'id-gone.zip', mimeType: 'application/zip' })}
    />,
  );

  // Nothing is fetched for a non-image until the user asks for it: a probe per
  // card on every transcript load would undo the caching this came with.
  assert.equal(assetFetch.mock.calls.length, 0);
  assert.ok(container.querySelector('[data-naru="shared-file-download"]'));

  (container.querySelector('[data-naru="shared-file-download"]') as HTMLButtonElement).click();

  await waitFor(() => assert.ok(container.querySelector('[data-naru="shared-file-gone"]')));
  assert.equal(container.querySelector('[data-naru="shared-file-download"]'), null);
});

test('a real failure still reads as an error, not as a cleanup', async () => {
  assetFetch.mockResolvedValue({ ok: false, status: 500 });

  const { container } = render(
    <SharedFileCard toolInput={{ path: '/Users/me/shots/shot.png' }} toolResult={sharedFile({ asset: 'id-broken.png' })} />,
  );

  await waitFor(() => assert.ok(container.querySelector('[data-naru="shared-file"]')));
  assert.equal(container.querySelector('[data-naru="shared-file-gone"]'), null);
  assert.ok(container.querySelector('[data-naru="shared-file-download"]'));
});
