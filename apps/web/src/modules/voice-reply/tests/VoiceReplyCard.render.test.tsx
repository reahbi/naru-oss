import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';

const { mockAuthenticatedFetch, mockToggleRemote, wsListeners } = vi.hoisted(() => ({
  mockAuthenticatedFetch: vi.fn(),
  mockToggleRemote: vi.fn(),
  wsListeners: new Set<(event: unknown) => void>(),
}));

vi.mock('@/shared/api', () => ({
  authenticatedFetch: mockAuthenticatedFetch,
}));

vi.mock('@/shared/context/WebSocketContext', () => ({
  useWebSocket: () => ({
    subscribe: (listener: (event: unknown) => void) => {
      wsListeners.add(listener);
      return () => wsListeners.delete(listener);
    },
  }),
}));

vi.mock('@/modules/chat/utils/voicePlayer', () => ({
  voicePlayer: {
    getSnapshot: () => ({ state: 'idle', error: null }),
    subscribe: () => () => {},
    unlock: vi.fn(),
    toggleRemote: mockToggleRemote,
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

import VoiceReplyCard from '../VoiceReplyCard';
import { resetSpeechStoreForTests, useSpeechSync } from '../speechStore';

const resultFor = (speechId: string, extra: Record<string, unknown> = {}) => ({
  content: [{ type: 'text', text: JSON.stringify({ queued: true, speechId, ...extra }) }],
});

const jsonResponse = (data: unknown, ok = true) => ({
  ok,
  status: ok ? 200 : 404,
  json: async () => data,
});

describe('VoiceReplyCard statuses', () => {
  beforeEach(() => {
    resetSpeechStoreForTests();
    mockAuthenticatedFetch.mockReset();
    mockToggleRemote.mockReset();
    wsListeners.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows waiting state without spinning when background work is running', async () => {
    mockAuthenticatedFetch.mockResolvedValue(jsonResponse({ status: 'waiting' }));
    const { container } = render(<VoiceReplyCard toolResult={resultFor('sp-wait', { waitingForBackgroundWork: true })} />);
    await waitFor(() => {
      const card = container.querySelector('[data-naru="voice-reply"]');
      expect(card?.getAttribute('data-status')).toBe('waiting');
      expect(card?.textContent).toContain('Voice reply will be ready when work finishes');
    });
    expect(container.querySelector('.animate-spin')).toBeNull();
  });

  it('stops spinning and shows unavailable when the server reports missing and HEAD returns 404', async () => {
    mockAuthenticatedFetch
      .mockResolvedValueOnce(jsonResponse({ status: 'missing' }))
      .mockResolvedValueOnce({ ok: false, status: 404 });
    const { container } = render(<VoiceReplyCard toolResult={resultFor('sp-miss')} />);
    await waitFor(() => {
      const card = container.querySelector('[data-naru="voice-reply"]');
      expect(card?.getAttribute('data-status')).toBe('missing');
      expect(card?.textContent).toContain('Voice reply unavailable');
    });
    expect(container.querySelector('.animate-spin')).toBeNull();
    expect(mockAuthenticatedFetch).toHaveBeenCalledTimes(2);
  });

  it('recovers to ready when /status says missing locally but remote HEAD finds the asset', async () => {
    mockAuthenticatedFetch
      .mockResolvedValueOnce(jsonResponse({ status: 'missing' }))
      .mockResolvedValueOnce({ ok: true, status: 200 });
    const { container } = render(<VoiceReplyCard toolResult={resultFor('sp-remote')} />);
    await waitFor(() => {
      const card = container.querySelector('[data-naru="voice-reply"]');
      expect(card?.getAttribute('data-status')).toBe('ready');
    });
  });

  it('hides the card when a held narration was cancelled', async () => {
    mockAuthenticatedFetch.mockResolvedValueOnce(jsonResponse({ status: 'cancelled' }));
    const { container } = render(<VoiceReplyCard toolResult={resultFor('sp-cancel')} />);
    await waitFor(() => {
      expect(container.querySelector('[data-naru="voice-reply"]')).toBeNull();
    });
  });

  it('marks speech ready on speech_ready without auto-playing on desktop, and plays only on click', async () => {
    window.history.replaceState({}, '', '/session/sess-1');
    mockAuthenticatedFetch.mockResolvedValue(jsonResponse({ status: 'pending' }));

    function Harness() {
      useSpeechSync();
      return <VoiceReplyCard toolResult={resultFor('sp-manual')} />;
    }

    const { container } = render(<Harness />);
    act(() => {
      wsListeners.forEach((listener) => listener({ kind: 'speech_ready', sessionId: 'sess-1', speechId: 'sp-manual' }));
    });

    await waitFor(() => {
      const card = container.querySelector('[data-naru="voice-reply"]');
      expect(card?.getAttribute('data-status')).toBe('ready');
    });
    expect(mockToggleRemote).not.toHaveBeenCalled();
    expect(mockAuthenticatedFetch.mock.calls.some(([url]) => String(url).includes('/played'))).toBe(false);

    const playButton = container.querySelector('[data-naru="voice-reply-play"]') as HTMLButtonElement;
    fireEvent.click(playButton);

    expect(mockToggleRemote).toHaveBeenCalledTimes(1);
    expect(mockAuthenticatedFetch.mock.calls.some(([url]) => String(url).includes('/api/voice-reply/sp-manual/played'))).toBe(true);
  });
});
