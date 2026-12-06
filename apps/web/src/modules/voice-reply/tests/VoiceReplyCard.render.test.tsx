import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';

const { mockAuthenticatedFetch } = vi.hoisted(() => ({
  mockAuthenticatedFetch: vi.fn(),
}));

vi.mock('@/shared/api', () => ({
  authenticatedFetch: mockAuthenticatedFetch,
}));

vi.mock('@/shared/context/WebSocketContext', () => ({
  useWebSocket: () => ({ subscribe: () => () => {} }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

import VoiceReplyCard from '../VoiceReplyCard';
import { resetSpeechStoreForTests } from '../speechStore';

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
});
