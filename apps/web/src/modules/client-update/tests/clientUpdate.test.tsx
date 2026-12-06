import assert from 'node:assert/strict';

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import '@/modules/i18n';
import { currentBuild, servedEntry } from '@/modules/client-update/clientBuild';

const page = (src: string) => {
  const doc = document.implementation.createHTMLDocument('x');
  const base = doc.createElement('base');
  base.href = 'https://hub.example/';
  doc.head.append(base);
  const script = doc.createElement('script');
  script.type = 'module';
  script.src = src;
  doc.head.append(script);
  return doc;
};
const html = (entry: string) => new Response(`<!doctype html><script type="module" crossorigin src="/${entry}"></script>`, { status: 200 });

afterEach(() => vi.restoreAllMocks());

test('client build: reads this window\'s entry chunk and its folder; none in dev', () => {
  assert.deepEqual(currentBuild(page('/assets/index-CUh8HS87.js')), { entry: 'assets/index-CUh8HS87.js', base: '/' });
  assert.deepEqual(currentBuild(page('/c/rm/assets/index-AbC.js')), { entry: 'assets/index-AbC.js', base: '/c/rm/' });
  assert.equal(currentBuild(page('/src/main.tsx')), null);
});

test('client build: the served entry, or null when the server cannot say', async () => {
  assert.equal(await servedEntry('/', (async () => html('assets/index-NEW.js')) as typeof fetch), 'assets/index-NEW.js');
  assert.equal(await servedEntry('/', (async () => new Response('login', { status: 401 })) as typeof fetch), null);
  assert.equal(await servedEntry('/', (async () => { throw new Error('offline'); }) as typeof fetch), null);
});

test('client update banner: shows when the server serves a newer screen, and hides on later', async () => {
  vi.doMock('@/shared/context/WebSocketContext', () => ({ useWebSocket: () => ({ isConnected: true }) }));
  vi.doMock('@/modules/client-update/clientBuild', () => ({
    currentBuild: () => ({ entry: 'assets/index-OLD.js', base: '/' }),
    servedEntry: async () => 'assets/index-NEW.js',
  }));
  const { default: Banner } = await import('@/modules/client-update/ClientUpdateBanner');
  render(<Banner />);
  await act(async () => { window.dispatchEvent(new Event('focus')); await new Promise((r) => setTimeout(r, 0)); });
  assert.ok(document.querySelector('[data-naru-client-update="assets/index-NEW.js"]'));
  fireEvent.click(screen.getByLabelText(/나중에|Later/));
  assert.equal(document.querySelector('[data-naru-client-update]'), null);
  vi.doUnmock('@/shared/context/WebSocketContext');
  vi.doUnmock('@/modules/client-update/clientBuild');
});
