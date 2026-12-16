import assert from 'node:assert/strict';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { ThemeProvider } from '@/shared/context/ThemeContext';
import type { Project } from '@/shared/types';
import { writeQuickAskProjectId } from '@/shared/quickAskTarget';
import { CommandPalette, PaletteOpsProvider, QUICK_ASK_EVENT, takePendingQuickAsk } from '@/modules/command-palette';

const project = (projectId: string, displayName: string, lastActivity?: string, extra: Partial<Project> = {}) =>
  ({ projectId, displayName, name: displayName, fullPath: `/p/${projectId}`, sessions: lastActivity ? [{ id: `${projectId}-s`, lastActivity }] : [], ...extra }) as unknown as Project;

function renderPalette(props: { selectedProject: Project | null; projects: Project[]; onStartNewChat: (p: Project) => void }) {
  return render(
    <ThemeProvider>
      <PaletteOpsProvider>
        <MemoryRouter>
          <CommandPalette
            selectedProject={props.selectedProject}
            projects={props.projects}
            onStartNewChat={props.onStartNewChat}
            onOpenSettings={() => undefined}
            onSelectProject={() => undefined}
          />
        </MemoryRouter>
      </PaletteOpsProvider>
    </ThemeProvider>,
  );
}

const openQuickAsk = () => act(() => { window.dispatchEvent(new CustomEvent(QUICK_ASK_EVENT)); });

beforeEach(async () => {
  // jsdom has neither; cmdk's list measures itself and scrolls the selected row.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => undefined;
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 }));
  await i18n.changeLanguage('ko');
});

afterEach(() => {
  for (const id of ['a', 'b', 's']) takePendingQuickAsk(id);
  writeQuickAskProjectId(null);
  delete (window as Window & { __naruQuickAsk?: unknown }).__naruQuickAsk;
  vi.restoreAllMocks();
});

test('Alt+Space event opens the palette in quick-ask mode and Enter sends the text to a new chat in the open project', async () => {
  const onStartNewChat = vi.fn();
  const a = project('a', 'naru');
  renderPalette({ selectedProject: a, projects: [a, project('b', 'other', '2026-11-06T00:00:00Z')], onStartNewChat });

  openQuickAsk();
  const input = await screen.findByPlaceholderText('새 세션에 보낼 말, 또는 검색…');
  fireEvent.change(input, { target: { value: 'README 첫 줄 알려 줘' } });

  const row = await screen.findByText('naru에서 새 세션으로 보내기');
  // The send row is first and selected, so a plain Enter picks it.
  await waitFor(() => assert.equal(row.closest('[cmdk-item]')?.getAttribute('aria-selected'), 'true'));
  fireEvent.keyDown(input, { key: 'Enter' });

  assert.equal(onStartNewChat.mock.calls.length, 1);
  assert.equal((onStartNewChat.mock.calls[0][0] as Project).projectId, 'a');
  assert.equal(takePendingQuickAsk('b'), null);
  assert.equal(takePendingQuickAsk('a'), 'README 첫 줄 알려 줘');
  await waitFor(() => assert.equal(screen.queryByPlaceholderText('새 세션에 보낼 말, 또는 검색…'), null));
});

test('with no open project the quick ask goes to the most recently used project on this computer', async () => {
  const onStartNewChat = vi.fn();
  renderPalette({
    selectedProject: null,
    projects: [
      project('a', 'old', '2026-10-01T00:00:00Z'),
      project('b', 'recent', '2026-11-05T00:00:00Z'),
      project('c', 'remote newest', '2026-11-06T00:00:00Z', { computerId: 'rm', computerName: 'RM' }),
    ],
    onStartNewChat,
  });

  openQuickAsk();
  const input = await screen.findByPlaceholderText('새 세션에 보낼 말, 또는 검색…');
  fireEvent.change(input, { target: { value: 'hello' } });
  await screen.findByText('recent에서 새 세션으로 보내기');
  fireEvent.keyDown(input, { key: 'Enter' });
  assert.equal((onStartNewChat.mock.calls[0][0] as Project).projectId, 'b');
});

test('Cmd/Ctrl+K stays a plain search: no send row, and a second Alt+Space closes the quick box', async () => {
  const a = project('a', 'naru');
  renderPalette({ selectedProject: a, projects: [a], onStartNewChat: vi.fn() });

  act(() => { fireEvent.keyDown(document, { key: 'k', ctrlKey: true }); });
  const input = await screen.findByPlaceholderText('입력해서 무엇이든 검색…');
  fireEvent.change(input, { target: { value: 'naru' } });
  assert.equal(screen.queryByText('naru에서 새 세션으로 보내기'), null);
  act(() => { fireEvent.keyDown(document, { key: 'k', ctrlKey: true }); });
  await waitFor(() => assert.equal(screen.queryByPlaceholderText('입력해서 무엇이든 검색…'), null));

  openQuickAsk();
  await screen.findByPlaceholderText('새 세션에 보낼 말, 또는 검색…');
  openQuickAsk();
  await waitFor(() => assert.equal(screen.queryByPlaceholderText('새 세션에 보낼 말, 또는 검색…'), null));

  // Pressed from another app (naru was not in front): it opens, and stays open.
  act(() => { window.dispatchEvent(new CustomEvent(QUICK_ASK_EVENT, { detail: { toggle: false } })); });
  await screen.findByPlaceholderText('새 세션에 보낼 말, 또는 검색…');
  act(() => { window.dispatchEvent(new CustomEvent(QUICK_ASK_EVENT, { detail: { toggle: false } })); });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(screen.queryByPlaceholderText('새 세션에 보낼 말, 또는 검색…'));
});

test('by default the quick ask goes to the open project, and no second line is offered', async () => {
  const onStartNewChat = vi.fn();
  const open = project('a', 'naru');
  renderPalette({ selectedProject: open, projects: [project('s', 'notes'), open], onStartNewChat });

  openQuickAsk();
  const input = await screen.findByPlaceholderText('새 세션에 보낼 말, 또는 검색…');
  fireEvent.change(input, { target: { value: '오늘 환율' } });
  const only = await screen.findAllByText('naru에서 새 세션으로 보내기');
  assert.equal(only.length, 1);
  assert.equal(screen.queryByText('notes에서 새 세션으로 보내기'), null);
  fireEvent.keyDown(input, { key: 'Enter' });
  assert.equal((onStartNewChat.mock.calls[0][0] as Project).projectId, 'a');
  assert.equal(takePendingQuickAsk('a'), '오늘 환율');
});

test('a project chosen in Settings comes first; the open project is the line below', async () => {
  writeQuickAskProjectId('s');
  const onStartNewChat = vi.fn();
  const open = project('a', 'naru');
  const chosen = project('s', 'notes', undefined, { fullPath: '/Users/me/Documents/notes' });
  renderPalette({ selectedProject: open, projects: [open, chosen], onStartNewChat });

  openQuickAsk();
  const input = await screen.findByPlaceholderText('새 세션에 보낼 말, 또는 검색…');
  fireEvent.change(input, { target: { value: '오늘 환율' } });
  const first = await screen.findByText('notes에서 새 세션으로 보내기');
  await screen.findByText('naru에서 새 세션으로 보내기');
  await waitFor(() => assert.equal(first.closest('[cmdk-item]')?.getAttribute('aria-selected'), 'true'));
  fireEvent.keyDown(input, { key: 'Enter' });
  assert.equal((onStartNewChat.mock.calls[0][0] as Project).projectId, 's');
  assert.equal(takePendingQuickAsk('s'), '오늘 환율');

  // ↓ then Enter: the open project instead.
  openQuickAsk();
  const again = await screen.findByPlaceholderText('새 세션에 보낼 말, 또는 검색…');
  fireEvent.change(again, { target: { value: '이 저장소 테스트 돌려 줘' } });
  await screen.findByText('naru에서 새 세션으로 보내기');
  fireEvent.keyDown(again, { key: 'ArrowDown' });
  fireEvent.keyDown(again, { key: 'Enter' });
  assert.equal((onStartNewChat.mock.calls[1][0] as Project).projectId, 'a');
});

test('with no project open, the one chosen in Settings is used', async () => {
  writeQuickAskProjectId('b');
  const onStartNewChat = vi.fn();
  renderPalette({ selectedProject: null, projects: [project('s', 'inbox'), project('b', 'notes')], onStartNewChat });
  openQuickAsk();
  const input = await screen.findByPlaceholderText('새 세션에 보낼 말, 또는 검색…');
  fireEvent.change(input, { target: { value: 'memo' } });
  await screen.findByText('notes에서 새 세션으로 보내기');
  fireEvent.keyDown(input, { key: 'Enter' });
  assert.equal((onStartNewChat.mock.calls[0][0] as Project).projectId, 'b');
});

test('a request the desktop app left before the page loaded opens the box when the palette mounts', async () => {
  (window as Window & { __naruQuickAsk?: unknown }).__naruQuickAsk = { toggle: true, at: Date.now() };
  renderPalette({ selectedProject: null, projects: [project('s', 'notes')], onStartNewChat: vi.fn() });
  await screen.findByPlaceholderText('새 세션에 보낼 말, 또는 검색…');
  assert.equal((window as Window & { __naruQuickAsk?: unknown }).__naruQuickAsk, undefined);
});

class FakeMediaRecorder {
  static isTypeSupported = () => true;
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  start() {
    this.state = 'recording';
  }

  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob([new Uint8Array(1200)], { type: this.mimeType }) });
    this.onstop?.();
  }
}

test('voice quick ask opens recording immediately, Enter sends directly, Esc cancels without closing, and Alt+M inserts', async () => {
  const stopTrack = vi.fn();
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue({
        getTracks: () => [{ stop: stopTrack }],
      }),
    },
  });
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/api/voice/health')) {
      return new Response(JSON.stringify({ configured: true, speech: false }), { status: 200 });
    }
    if (url.includes('/api/voice/transcribe')) {
      return new Response(JSON.stringify({ text: '오늘 회의 요약해 줘' }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  });

  try {
    const onStartNewChat = vi.fn();
    renderPalette({ selectedProject: project('a', 'naru'), projects: [project('a', 'naru'), project('s', 'notes')], onStartNewChat });

    // Wait for /api/voice/health so the palette knows voice is ready.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    // 1. Alt+Shift+Space (voice: true) starts recording immediately; Enter sends straight to a new chat.
    act(() => { window.dispatchEvent(new CustomEvent(QUICK_ASK_EVENT, { detail: { toggle: false, voice: true } })); });
    await screen.findByText('듣는 중');
    fireEvent.keyDown(window, { key: 'Enter', code: 'Enter' });

    await waitFor(() => assert.equal(onStartNewChat.mock.calls.length, 1));
    assert.equal((onStartNewChat.mock.calls[0][0] as Project).projectId, 'a');
    assert.equal(takePendingQuickAsk('a'), '오늘 회의 요약해 줘');

    // 2. Open with Alt+Space, start with Alt+M, cancel with Esc (keeps palette open).
    openQuickAsk();
    await screen.findByPlaceholderText('새 세션에 보낼 말, 또는 검색…');
    fireEvent.keyDown(window, { code: 'KeyM', altKey: true });
    await screen.findByText('듣는 중');
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    await waitFor(() => assert.equal(screen.queryByText('듣는 중'), null));
    assert.ok(screen.getByPlaceholderText('새 세션에 보낼 말, 또는 검색…'), 'Escape only cancelled recording');

    // 3. Alt+M start, Alt+M stop -> fills the input without sending.
    fireEvent.keyDown(window, { code: 'KeyM', altKey: true });
    await screen.findByText('듣는 중');
    fireEvent.keyDown(window, { code: 'KeyM', altKey: true });
    await waitFor(() => {
      const input = screen.getByPlaceholderText('새 세션에 보낼 말, 또는 검색…') as HTMLInputElement;
      assert.equal(input.value, '오늘 회의 요약해 줘');
    });
    assert.equal(onStartNewChat.mock.calls.length, 1);
  } finally {
    vi.unstubAllGlobals();
  }
});
