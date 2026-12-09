import assert from 'node:assert/strict';

import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import { useVoiceInput } from '@/modules/chat/hooks/useVoiceInput';
import { useVoiceRecordingKeys } from '@/modules/chat/hooks/useVoiceRecordingKeys';
import VoiceRecordingBar from '@/modules/chat/composer/VoiceRecordingBar';
import { resetAllShortcuts, useShortcut, useShortcutLabel } from '@/shared/shortcuts';
import type { PermissionMode, Project } from '@/shared/types';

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

function Harness({
  onTranscript,
  onDocumentEscape,
}: {
  onTranscript: (text: string, send?: boolean) => void;
  onDocumentEscape?: () => void;
}) {
  const shortcutLabel = useShortcutLabel('voiceInput');
  const { state, elapsedSec, toggle, stop, cancel } = useVoiceInput(onTranscript);
  useShortcut('voiceInput', () => toggle());
  useVoiceRecordingKeys({
    recording: state === 'recording',
    onConfirmSend: () => stop({ send: true }),
    onCancel: cancel,
  });

  if (onDocumentEscape) {
    // Mirrors useEscapeToAbortSession (document capture phase).
    document.onkeydown = (event) => {
      if (event.key === 'Escape') onDocumentEscape();
    };
  }

  return (
    <VoiceRecordingBar
      state={state}
      elapsedSec={elapsedSec}
      onCancel={cancel}
      shortcutLabel={shortcutLabel}
    />
  );
}

let fetchUrls: string[] = [];
let stopTrack: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  await i18n.changeLanguage('ko');
  fetchUrls = [];
  stopTrack = vi.fn();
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
    fetchUrls.push(url);
    if (url.includes('/api/voice/transcribe')) {
      return new Response(JSON.stringify({ text: '오늘 할 일 정리해 줘' }), { status: 200 });
    }
    if (url.includes('/files')) {
      return new Response('[]', { status: 200 });
    }
    return new Response('{}', { status: 200 });
  });
});

afterEach(() => {
  document.onkeydown = null;
  resetAllShortcuts();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('Alt+M starts recording, shows the bar, and a second Alt+M inserts without sending', async () => {
  const onTranscript = vi.fn();
  render(<Harness onTranscript={onTranscript} />);

  fireEvent.keyDown(window, { code: 'KeyM', altKey: true });
  await screen.findByText('듣는 중');
  assert.ok(screen.getByText(/Alt\+M 입력/));
  assert.ok(screen.getByText(/Enter 바로 전송/));
  assert.ok(screen.getByText(/Esc 취소/));

  fireEvent.keyDown(window, { code: 'KeyM', altKey: true });
  await waitFor(() => assert.equal(onTranscript.mock.calls.length, 1));
  assert.deepEqual(onTranscript.mock.calls[0], ['오늘 할 일 정리해 줘', false]);
  assert.equal(stopTrack.mock.calls.length, 1);
});

test('Enter while recording stops and submits immediately', async () => {
  const onTranscript = vi.fn();
  render(<Harness onTranscript={onTranscript} />);

  fireEvent.keyDown(window, { code: 'KeyM', altKey: true });
  await screen.findByText('듣는 중');

  fireEvent.keyDown(window, { key: 'Enter', code: 'Enter' });
  await waitFor(() => assert.equal(onTranscript.mock.calls.length, 1));
  assert.deepEqual(onTranscript.mock.calls[0], ['오늘 할 일 정리해 줘', true]);
});

test('Escape while recording discards audio without transcribing and does not propagate to document Escape', async () => {
  const onTranscript = vi.fn();
  const onDocumentEscape = vi.fn();
  render(<Harness onTranscript={onTranscript} onDocumentEscape={onDocumentEscape} />);

  fireEvent.keyDown(window, { code: 'KeyM', altKey: true });
  await screen.findByText('듣는 중');

  act(() => {
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
  });
  await waitFor(() => assert.equal(screen.queryByText('듣는 중'), null));
  assert.equal(onTranscript.mock.calls.length, 0);
  assert.equal(onDocumentEscape.mock.calls.length, 0);
  const transcribeCalls = fetchUrls.filter((url) => url.includes('/api/voice/transcribe'));
  assert.equal(transcribeCalls.length, 0);
});

test('desktop dictation send does not set naruVoiceTurn on chat.send', async () => {
  const sent: Array<{ type: string; content?: string; options?: Record<string, unknown> }> = [];
  const project: Project = { projectId: 'project-1', displayName: 'Project One', fullPath: '/tmp/project-one' };
  const { result } = renderHook(() =>
    useChatComposerState({
      selectedProject: project,
      selectedSession: { id: 'session-existing' },
      currentSessionId: 'session-existing',
      provider: 'claude',
      permissionMode: 'default',
      cyclePermissionMode: () => undefined,
      resolvePermissionModeForProvider: () => 'default' as PermissionMode,
      currentProviderModel: 'test-model',
      currentProviderEffort: 'medium',
      isLoading: false,
      canAbortSession: false,
      tokenBudget: null,
      sendMessage: (message) => {
        sent.push(message as { type: string; content?: string; options?: Record<string, unknown> });
      },
      onSessionEstablished: () => undefined,
      scrollToBottom: () => undefined,
      addMessage: () => undefined,
      setIsUserScrolledUp: () => undefined,
      setPendingPermissionRequests: () => undefined,
    }));

  await act(async () => {
    result.current.handleVoiceTranscript('받아쓰기로 보낸 질문', true);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  await waitFor(() => assert.equal(sent.filter((m) => m.type === 'chat.send').length, 1));
  const chatSend = sent.find((m) => m.type === 'chat.send');
  assert.equal(chatSend?.content, '받아쓰기로 보낸 질문');
  assert.equal('naruVoiceTurn' in (chatSend?.options ?? {}), false);
});
