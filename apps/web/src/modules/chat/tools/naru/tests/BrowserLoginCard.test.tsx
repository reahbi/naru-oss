import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import i18n from '@/modules/i18n/config';
import BrowserLoginCard, { parseBrowserLoginResult } from '@/modules/chat/tools/naru/BrowserLoginCard';

const authenticatedFetch = vi.fn();
vi.mock('@/shared/api', () => ({
  authenticatedFetch: (...args: unknown[]) => authenticatedFetch(...args),
}));
vi.mock('@/modules/browser-live/BrowserLiveViewer', () => ({
  default: ({ open, handoff }: { open: boolean; handoff?: { id: string } }) => (open ? <div data-testid="viewer">{handoff?.id}</div> : null),
}));

// naru (M13, docs/specs/browser-login.md §6.6): the login card in the chat.

const SESSION = '11111111-2222-4333-8444-555555555555';
const request = {
  requested: true,
  id: 'h-1',
  sessionId: SESSION,
  machine: '허브 Mac',
  browser: 'aside',
  tab: 'TAB1',
  site: '쿠팡',
  why: 'no_saved_login',
  whyText: 'Aside에 저장된 계정이 없어요',
  reason: '장바구니를 보려면 로그인해야 해요',
  status: 'waiting',
  message: 'End this turn now.',
};
const result = (value: unknown) => ({ content: JSON.stringify([{ type: 'text', text: JSON.stringify(value) }]) });
const handoffResponse = (status: string) => ({ ok: true, status: 200, json: async () => ({ handoff: { ...request, status } }) });

beforeEach(async () => {
  await i18n.changeLanguage('ko');
  authenticatedFetch.mockReset();
  authenticatedFetch.mockResolvedValue(handoffResponse('waiting'));
});

test('the tool result is read however the transcript wrapped it', () => {
  assert.equal(parseBrowserLoginResult(result(request))?.id, 'h-1');
  assert.equal(parseBrowserLoginResult({ content: JSON.stringify(request) })?.site, '쿠팡');
  assert.equal(parseBrowserLoginResult({ content: 'Only browser "aside" can be handed' }), null);
});

test('the card says what, why and where, opens the browser, and 다 했어요 ends it', async () => {
  const { getByText, getByTestId, container } = render(<BrowserLoginCard toolInput={{ site: '쿠팡' }} toolResult={result(request)} />);
  getByText('로그인이 필요해요 · 쿠팡');
  getByText('Aside에 저장된 계정이 없어요 · 허브 Mac');
  fireEvent.click(getByText('브라우저 열기'));
  assert.equal(getByTestId('viewer').textContent, 'h-1');

  authenticatedFetch.mockResolvedValue(handoffResponse('done'));
  fireEvent.click(getByText('다 했어요'));
  await waitFor(() => assert.equal(container.querySelector('[data-naru="browser-login"]')?.getAttribute('data-status'), 'done'));
  const call = authenticatedFetch.mock.calls.find(([url]) => String(url).endsWith('/done'));
  assert.equal(call?.[0], `/api/browser-login/sessions/${SESSION}/handoffs/h-1/done`);
  assert.equal(call?.[1]?.method, 'POST');
  await waitFor(() => getByText('로그인 끝남'));
});

test('an expired request offers 다시 열기; 안 할래요 shows 로그인 안 함', async () => {
  authenticatedFetch.mockResolvedValue(handoffResponse('expired'));
  const expired = render(<BrowserLoginCard toolInput={{}} toolResult={result(request)} />);
  await waitFor(() => expired.getByText('다시 열기'));
  expired.getByText('시간이 지나 닫혔어요', { exact: false });
  expired.unmount();

  authenticatedFetch.mockReset();
  authenticatedFetch.mockResolvedValueOnce(handoffResponse('waiting')).mockResolvedValue(handoffResponse('failed'));
  const card = render(<BrowserLoginCard toolInput={{}} toolResult={result(request)} />);
  fireEvent.click(card.getByText('안 할래요'));
  await waitFor(() => card.getByText('로그인 안 함'));
});

test('while the tool runs, and when it failed', () => {
  render(<BrowserLoginCard toolInput={{ site: '쿠팡' }} toolResult={null} />).getByText('로그인을 부탁하는 중…');
  render(<BrowserLoginCard toolInput={{ site: '쿠팡' }} toolResult={{ content: 'no session id yet', isError: true }} />).getByText(/로그인을 부탁하지 못했어요 · 쿠팡/);
});
