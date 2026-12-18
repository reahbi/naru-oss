import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ComposerModelMenu from '@/modules/chat/composer/ComposerModelMenu';
import { SessionHandoffBanner } from '@/modules/chat/transcript/SessionHandoffBanner';
import type { SessionHandoffInfo } from '@/shared/types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (opts && typeof opts === 'object') {
        const extra = Object.entries(opts)
          .filter(([k]) => k !== 'defaultValue')
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(',');
        return extra ? `${key}(${extra})` : key;
      }
      return key;
    },
    i18n: { resolvedLanguage: 'ko' },
  }),
}));

vi.mock('@/shared/favoriteModels', () => ({
  useFavoriteModels: () => ({}),
}));

afterEach(() => {
  cleanup();
});

describe('ComposerModelMenu cross-provider handoff', () => {
  it('lists other AI providers and calls onHandoffToProvider with default or picked model', () => {
    const onHandoff = vi.fn();
    render(
      <ComposerModelMenu
        provider="claude"
        effort="default"
        effortOptions={[{ value: 'high' }]}
        onSelectEffort={vi.fn()}
        model="opus"
        modelOptions={[{ value: 'opus', label: 'Opus' }]}
        onSelectModel={vi.fn()}
        modelsLoading={false}
        handoffProviders={[
          {
            provider: 'gemini',
            label: 'Gemini',
            models: [
              { value: 'gemini-4-neon', label: 'Gemini 4 Neon' },
              { value: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
            ],
          },
          {
            provider: 'codex',
            label: 'Codex',
            models: [{ value: 'gpt-5.4', label: 'GPT-5.4' }],
          },
        ]}
        onHandoffToProvider={onHandoff}
      />,
    );

    // Open menu
    fireEvent.click(screen.getByRole('button', { name: /modelMenu/i }));
    expect(screen.getByText('sessionHandoff.sectionHeading')).toBeTruthy();

    // Expand Gemini and pick Gemini 4 Neon
    fireEvent.click(screen.getByRole('menuitem', { name: 'Gemini' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Gemini 4 Neon' }));
    expect(onHandoff).toHaveBeenCalledWith('gemini', 'gemini-4-neon');

    // Re-open menu and pick default model for Codex
    fireEvent.click(screen.getByRole('button', { name: /modelMenu/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Codex' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'sessionHandoff.continueWithDefault' }));
    expect(onHandoff).toHaveBeenCalledWith('codex', null);
  });

  it('disables cross-provider handoff while a reply is in progress', () => {
    render(
      <ComposerModelMenu
        provider="claude"
        effort="default"
        effortOptions={[]}
        onSelectEffort={vi.fn()}
        model="opus"
        modelOptions={[{ value: 'opus', label: 'Opus' }]}
        onSelectModel={vi.fn()}
        modelsLoading={false}
        handoffProviders={[{ provider: 'gemini', label: 'Gemini', models: [] }]}
        onHandoffToProvider={vi.fn()}
        handoffDisabled
        handoffBusy
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /modelMenu/i }));
    expect(screen.getByText('sessionHandoff.busyHint')).toBeTruthy();
    const geminiItem = screen.getByRole('menuitem', { name: 'Gemini' }) as HTMLButtonElement;
    expect(geminiItem.disabled).toBe(true);
  });
});

describe('SessionHandoffBanner', () => {
  const baseHandoff: SessionHandoffInfo = {
    sessionId: 'sess-new',
    sourceSessionId: 'sess-old',
    sourceProvider: 'claude',
    sourceModel: 'opus',
    sourceTitle: 'Auth refactor',
    targetProvider: 'gemini',
    targetModel: 'gemini-4-neon',
    turnCount: 6,
    previewText: '- Turn 6: User: Finish tests | Assistant: Ready to run',
    deliveredAt: null,
    createdAt: '2026-12-13T00:00:00.000Z',
  };

  it('shows pending notice, context toggle, source jump, and continue-now button', () => {
    const onOpenSource = vi.fn();
    const onContinueNow = vi.fn();

    render(
      <SessionHandoffBanner
        handoff={baseHandoff}
        isProcessing={false}
        onOpenSource={onOpenSource}
        onContinueNow={onContinueNow}
      />,
    );

    expect(screen.getByText(/sessionHandoff\.bannerPending/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'sessionHandoff.showContext' }));
    expect(screen.getByText(/Turn 6: User: Finish tests/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'sessionHandoff.openSource' }));
    expect(onOpenSource).toHaveBeenCalledWith('sess-old');

    fireEvent.click(screen.getByRole('button', { name: 'sessionHandoff.continueNow' }));
    expect(onContinueNow).toHaveBeenCalledWith('sessionHandoff.continueNowPrompt');
  });

  it('hides continue-now once the handoff context has been delivered', () => {
    render(
      <SessionHandoffBanner
        handoff={{ ...baseHandoff, deliveredAt: '2026-12-13T00:01:00.000Z' }}
        isProcessing={false}
        onOpenSource={vi.fn()}
        onContinueNow={vi.fn()}
      />,
    );

    expect(screen.getByText(/sessionHandoff\.bannerDelivered/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'sessionHandoff.continueNow' })).toBeNull();
  });
});

describe('SessionHandoffBanner brief states (handoff-summary.md)', () => {
  const base: SessionHandoffInfo = {
    sessionId: 'new-1',
    sourceSessionId: 'src-1',
    sourceProvider: 'claude',
    sourceModel: null,
    sourceTitle: 'Login',
    targetProvider: 'gemini',
    targetModel: 'gemini-4-neon',
    turnCount: 42,
    previewText: '- Turn 1: User: ship login',
    deliveredAt: null,
    createdAt: '2026-12-17T00:00:00.000Z',
  };

  it('says the brief is being written, then offers it once written', () => {
    const { rerender, container } = render(
      <SessionHandoffBanner handoff={{ ...base, summaryStatus: 'pending' }} isProcessing={false} onOpenSource={vi.fn()} />,
    );
    expect(screen.getByText('sessionHandoff.summaryWriting(source=Claude,count=42)')).toBeTruthy();
    expect(container.querySelector('[data-handoff-summary="pending"]')).toBeTruthy();

    rerender(
      <SessionHandoffBanner handoff={{ ...base, summaryStatus: 'ready', summaryText: '## Goal\nShip the login page.' }} isProcessing={false} onOpenSource={vi.fn()} />,
    );
    expect(screen.getByText('sessionHandoff.summaryReady(source=Claude,count=42)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /sessionHandoff.showBrief/ }));
    expect(container.querySelector('[data-naru="session-handoff-preview"]')?.textContent).toContain('Ship the login page.');
  });

  it('says when the brief could not be written', () => {
    render(<SessionHandoffBanner handoff={{ ...base, summaryStatus: 'fallback' }} isProcessing={false} onOpenSource={vi.fn()} />);
    expect(screen.getByText('sessionHandoff.summaryFallback(source=Claude)')).toBeTruthy();
    expect(screen.getByRole('button', { name: /sessionHandoff.showContext/ })).toBeTruthy();
  });
});
