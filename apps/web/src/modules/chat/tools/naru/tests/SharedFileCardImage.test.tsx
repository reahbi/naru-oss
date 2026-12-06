import assert from 'node:assert/strict';

import { render, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import SharedFileCard from '@/modules/chat/tools/naru/SharedFileCard';

const assetFetch = vi.fn();
vi.mock('@/shared/api', () => ({
  assetFetch: (...args: unknown[]) => assetFetch(...args),
}));

/**
 * Tapping a shared image used to call window.open on its blob: URL. The desktop
 * app hands a new window to the system browser, and Windows has no handler for
 * the "blob" scheme, so it offered to find an app in the Store. The image now
 * expands in the in-app lightbox and nothing leaves the page.
 */

const OBJECT_URL = 'blob:shared-file';
// jsdom has no object URLs; stubbed for the file, like markdownImage.test.tsx.
URL.createObjectURL = vi.fn(() => OBJECT_URL);
URL.revokeObjectURL = vi.fn();

const result = {
  content: JSON.stringify({
    sent: true, name: 'shot.png', asset: 'id-shot.png', size: 2259, mimeType: 'image/png', caption: 'a shot',
  }),
};

beforeEach(() => {
  assetFetch.mockReset();
  assetFetch.mockResolvedValue({ ok: true, blob: async () => new Blob(['png']) });
});

test('clicking a shared image expands it in the lightbox instead of opening a window', async () => {
  const open = vi.fn();
  vi.stubGlobal('open', open);

  const { findByRole, getByRole } = render(<SharedFileCard toolInput={{ path: '/tmp/shot.png' }} toolResult={result} />);

  const preview = (await findByRole('img')) as HTMLImageElement;
  assert.equal(preview.getAttribute('src'), OBJECT_URL);

  preview.closest('button')!.click();

  await waitFor(() => getByRole('dialog'));
  assert.equal(getByRole('dialog').getAttribute('aria-label'), 'shot.png');
  assert.equal(open.mock.calls.length, 0);

  vi.unstubAllGlobals();
});
