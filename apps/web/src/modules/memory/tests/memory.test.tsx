import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { MemoryToolCard, MemoryUsedChips } from '@/modules/memory/MemoryChips';
import { splitMemoryTag } from '@/modules/memory/memoryTags';
import { isAlwaysVisibleTool } from '@/modules/chat/utils/turnLine';

afterEach(() => {
  vi.restoreAllMocks();
});

test('[기억: …] 마지막 줄을 떼어 이름으로 돌려준다', () => {
  assert.deepEqual(splitMemoryTag('커밋은 한국어로.\n\n[기억: korean-commits, no-friday-deploy]'), { text: '커밋은 한국어로.', names: ['korean-commits', 'no-friday-deploy'] });
  assert.deepEqual(splitMemoryTag('한국어로 짧게 쓰면 됩니다. [기억: korean-short-commit-messages]'), { text: '한국어로 짧게 쓰면 됩니다.', names: ['korean-short-commit-messages'] });
  assert.deepEqual(splitMemoryTag('본문 중간 [기억: x] 은 그대로\n끝'), { text: '본문 중간 [기억: x] 은 그대로\n끝', names: [] });
  assert.deepEqual(splitMemoryTag('그냥 답'), { text: '그냥 답', names: [] });
});

test('기억 도구는 턴에 접히지 않는다', () => {
  assert.equal(isAlwaysVisibleTool('mcp__naru__memory_save'), true);
  assert.equal(isAlwaysVisibleTool('mcp__naru__memory_forget'), true);
  assert.equal(isAlwaysVisibleTool('Read'), false);
});

const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

test('기억함 칩: 설명과 잊기, 잊기를 누르면 서버에 잊기를 보낸다', async () => {
  await i18n.changeLanguage('ko');
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ ok: true, memory: {} }));
  render(<MemoryToolCard
    toolName="mcp__naru__memory_save"
    toolInput={{ name: 'no-friday-deploy', description: '금요일에는 배포하지 않는다', body: 'x', type: 'project' }}
    toolResult={{ content: 'Saved memory "no-friday-deploy" (project, the user\'s).' }}
    projectId="p1"
  />);
  screen.getByText('기억함: 금요일에는 배포하지 않는다');
  fireEvent.click(screen.getByRole('button', { name: '잊기' }));
  await waitFor(() => assert.equal(fetchMock.mock.calls.length, 1));
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  assert.equal(url, '/api/memory/projects/p1/forget');
  assert.deepEqual(JSON.parse(String(init.body)), { name: 'no-friday-deploy', scope: 'project' });
});

test('바깥 글 때문에 못 저장했으면 "저장되지 않았어요 · 저장"', async () => {
  await i18n.changeLanguage('ko');
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ ok: true, memory: {} }));
  render(<MemoryToolCard
    toolName="mcp__naru__memory_save"
    toolInput={{ name: 'test-cmd', description: '시험은 npm test', body: '시험은 npm test로', type: 'project' }}
    toolResult={{ content: 'Not saved: this conversation read text from outside (WebFetch), so naru …', isError: true }}
    projectId="p1"
  />);
  screen.getByText('기억에 저장되지 않았어요');
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await waitFor(() => assert.equal(fetchMock.mock.calls.length, 1));
  assert.equal((fetchMock.mock.calls[0] as [string])[0], '/api/memory/projects/p1/memories');
});

test('다른 이유로 거절된 저장(비밀 등)은 칩을 띄우지 않는다', async () => {
  const { container } = render(<MemoryToolCard
    toolName="mcp__naru__memory_save"
    toolInput={{ name: 'x', description: 'x' }}
    toolResult={{ content: 'Not saved: It looks like it contains a secret', isError: true }}
    projectId="p1"
  />);
  assert.equal(container.textContent, '');
});

test('기억 참고 칩을 펼치면 한 줄 설명이 보인다', async () => {
  await i18n.changeLanguage('ko');
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
    projectId: 'p1', enabled: true, projectOff: false, tokens: 100, forgotten: [], globalForgotten: [], global: [],
    memories: [{ name: 'korean-commits', description: '커밋 메시지는 한국어로', body: '', type: 'feedback', by: 'user', source: 'gemini', created: '2026-12-09', updated: '2026-12-09' }],
  }));
  render(<MemoryUsedChips names={['korean-commits']} projectId="p1" />);
  fireEvent.click(screen.getByText('기억 참고: korean-commits'));
  await screen.findByText('커밋 메시지는 한국어로');
});
