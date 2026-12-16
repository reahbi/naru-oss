import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (typeof opts?.defaultValue === 'string') {
        return opts.defaultValue.replace(/\{\{(\w+)\}\}/g, (_, k) => String(opts[k] ?? ''));
      }
      return key;
    },
    i18n: { language: 'ko', resolvedLanguage: 'ko' },
  }),
}));

const MOCK_RUNNER = {
  id: 'sumuk',
  runner: {
    defaultVariant: 'scholar-boat',
    variants: [
      {
        id: 'scholar-boat',
        label: { ko: '선비 나룻배', en: 'Scholar Boat' },
        inkMask: true,
        run: { file: '/runners/sumuk/scholar-glide.webp', frames: 6, frameWidth: 180, frameHeight: 132 },
        turbo: { file: '/runners/sumuk/scholar-turbo.webp', frames: 6, frameWidth: 180, frameHeight: 132 },
        idle: { file: '/runners/sumuk/scholar-idle.webp', frameWidth: 180, frameHeight: 132 },
      },
      {
        id: 'ink-horse',
        label: { ko: '먹물 천리마', en: 'Ink-Wash Horse' },
        inkMask: true,
        run: { file: '/runners/sumuk/horse-gallop.webp', frames: 6, frameWidth: 180, frameHeight: 132 },
      },
    ],
  },
};

vi.mock('@/shared/context/UiStyleContext', () => ({
  useThemeRunner: () => MOCK_RUNNER,
}));

vi.mock('@/shared/api', () => ({
  authenticatedFetch: vi.fn(() => Promise.resolve(new Response(JSON.stringify({}), { status: 200 }))),
}));

import {
  clearTokenVelocityStore,
  estimateTokensFromText,
  gearForVelocity,
  recordTokenActivity,
  recordTokenBudget,
  sampleSessionVelocity,
} from '@/modules/chat/utils/tokenVelocityBus';
import TokenRunnerTrack, { runnerFpsForVelocity } from '@/modules/chat/composer/TokenRunnerTrack';
import PlanUsageOverviewStrip from '@/modules/chat/composer/PlanUsageOverviewStrip';
import {
  resetGlobalTokenMeterForTests,
  setGlobalTokenMeterForTests,
} from '@/shared/hooks/useGlobalTokenMeter';
import * as uiStyle from '@/shared/uiStyle';

describe('tokenVelocityBus & runner speed mapping', () => {
  beforeEach(() => {
    clearTokenVelocityStore();
  });

  it('estimates tokens from Korean and Latin text and tracks sliding-window velocity per session', () => {
    expect(estimateTokensFromText('안녕하세요')).toBeGreaterThanOrEqual(3);
    expect(estimateTokensFromText('const x = 1234;')).toBeGreaterThanOrEqual(3);

    const t0 = 10_000;
    recordTokenActivity('sess-a', 40, t0);
    recordTokenActivity('sess-a', 50, t0 + 1000);
    recordTokenActivity('sess-b', 10, t0 + 500);

    const a = sampleSessionVelocity('sess-a', t0 + 1500);
    const b = sampleSessionVelocity('sess-b', t0 + 1500);
    expect(a.rawTokensPerSec).toBeGreaterThan(45);
    expect(a.turnTokens).toBe(90);
    expect(b.turnTokens).toBe(10);
  });

  it('captures token_budget increments and maps velocity to 4 gears & smooth FPS', () => {
    const t0 = 20_000;
    recordTokenBudget('sess-c', 1000, t0);
    recordTokenBudget('sess-c', 1120, t0 + 1000);
    const sample = sampleSessionVelocity('sess-c', t0 + 1200);
    expect(sample.rawTokensPerSec).toBeGreaterThan(80);

    expect(gearForVelocity(0)).toBe('idle');
    expect(gearForVelocity(12)).toBe('walk');
    expect(gearForVelocity(42)).toBe('trot');
    expect(gearForVelocity(85)).toBe('turbo');

    expect(runnerFpsForVelocity(0, false)).toBe(0);
    expect(runnerFpsForVelocity(12, false)).toBeLessThan(runnerFpsForVelocity(50, false));
    expect(runnerFpsForVelocity(90, true)).toBeGreaterThan(18);
  });
});

describe('TokenRunnerTrack & global token meter UI', () => {
  beforeEach(() => {
    vi.spyOn(uiStyle, 'loadRunnerAssetUrl').mockResolvedValue('blob:mock-runner');
    uiStyle.writeTokenRunnerEnabled(true);
    resetGlobalTokenMeterForTests();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetGlobalTokenMeterForTests();
  });

  it('stays completely hidden when idle, runs cleanly without ↻/× buttons for THIS session, cycles on sprite click, and previews on toggle-ON', async () => {
    setGlobalTokenMeterForTests({
      date: '2026-12-16',
      todayTotalTokens: 1_850_000,
      tokensPerSec: 82,
      activeSessions: 3,
      byProvider: {
        claude: { todayTokens: 1_150_000, tokensPerSec: 52, activeSessions: 2 },
        gemini: { todayTokens: 700_000, tokensPerSec: 30, activeSessions: 1 },
      },
    });

    const { container, rerender } = render(
      <TokenRunnerTrack
        scopeKey="sess-1"
        velocity={{ tokensPerSec: 0, gear: 'idle', turnTokens: 0 }}
        isProcessing={false}
        tokenUsage={{ used: 64_000, total: 200_000 }}
        previewNonce={0}
      />,
    );

    // Idle session renders nothing at all (0px), even when other sessions are busy.
    expect(container.querySelector('[data-naru="token-runner"]')).toBeNull();

    // Toggling ON while idle bumps previewNonce and shows a brief preview sprint without fake tok/s.
    rerender(
      <TokenRunnerTrack
        scopeKey="sess-1"
        velocity={{ tokensPerSec: 0, gear: 'idle', turnTokens: 0 }}
        isProcessing={false}
        tokenUsage={{ used: 64_000, total: 200_000 }}
        previewNonce={1}
      />,
    );

    await waitFor(() => {
      const root = container.querySelector('[data-naru="token-runner"]');
      expect(root?.getAttribute('data-state')).toBe('preview');
    });
    expect(container.querySelector('[data-naru="token-runner-preview-label"]')).toBeTruthy();
    expect(container.querySelector('[data-naru="token-runner-speed"]')).toBeNull();

    // When THIS session runs, it displays this session's speed, turn tokens, and session total — with zero ×/↻ icons.
    rerender(
      <TokenRunnerTrack
        scopeKey="sess-1"
        velocity={{ tokensPerSec: 78, gear: 'turbo', turnTokens: 1_450 }}
        isProcessing={true}
        tokenUsage={{ used: 64_000, total: 200_000 }}
        previewNonce={1}
      />,
    );

    await waitFor(() => {
      const root = container.querySelector('[data-naru="token-runner"]');
      expect(root?.getAttribute('data-state')).toBe('turbo');
    });

    expect(container.querySelector('[data-naru="token-runner-speed"]')?.textContent).toBe('78 tok/s');
    expect(container.querySelector('[data-naru="token-runner-turn"]')?.textContent).toBe('+1.4K');
    expect(container.querySelector('[data-naru="token-runner-session"]')?.textContent).toContain('64K');
    expect(container.querySelector('[data-ink-mask="true"]')).toBeTruthy();
    expect(container.querySelector('[data-naru="token-runner-hide"]')).toBeNull();
    expect(container.querySelectorAll('button')).toHaveLength(1);

    // Clicking the running sprite cycles to the next variant cleanly.
    fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    await waitFor(() => {
      expect(container.querySelector('[data-naru="token-runner"]')?.getAttribute('data-variant')).toBe('ink-horse');
    });

    // Disabling sess-1 via scope preference hides ONLY sess-1, leaving other sessions intact.
    uiStyle.writeSessionRunnerEnabled('sess-1', false);
    await waitFor(() => {
      expect(container.querySelector('[data-naru="token-runner"]')).toBeNull();
    });
    expect(uiStyle.readSessionRunnerEnabled('sess-1')).toBe(false);
    expect(uiStyle.readSessionRunnerEnabled('sess-2')).toBe(true);
    expect(uiStyle.readSessionRunnerEnabled(null)).toBe(true);
  });

  it('never renders an empty box when sprite loading/decoding fails', async () => {
    vi.mocked(uiStyle.loadRunnerAssetUrl).mockResolvedValue(null);
    uiStyle.writeSessionRunnerEnabled('sess-broken', true);

    const { container } = render(
      <TokenRunnerTrack
        scopeKey="sess-broken"
        velocity={{ tokensPerSec: 60, gear: 'trot', turnTokens: 320 }}
        isProcessing={true}
        tokenUsage={{ used: 12_000, total: 200_000 }}
      />,
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector('[data-naru="token-runner"]')).toBeNull();
  });

  it('shows overall and per-provider today tokens in PlanUsageOverviewStrip', () => {
    setGlobalTokenMeterForTests({
      date: '2026-12-16',
      todayTotalTokens: 1_800_000,
      tokensPerSec: 96,
      activeSessions: 2,
      byProvider: {
        claude: { todayTokens: 1_100_000, tokensPerSec: 54, activeSessions: 1 },
        gemini: { todayTokens: 700_000, tokensPerSec: 42, activeSessions: 1 },
      },
    });

    const { container } = render(
      <PlanUsageOverviewStrip
        activeProvider="claude"
        providers={[
          {
            provider: 'claude',
            displayName: 'Claude',
            installed: true,
            authenticated: true,
            planTier: 'paid',
            planLabel: 'Max',
            available: true,
            status: 'ready',
            activePaid: true,
            usage: null,
            accountPool: null,
          },
          {
            provider: 'gemini',
            displayName: 'Gemini',
            installed: true,
            authenticated: true,
            planTier: 'paid',
            planLabel: 'Ultra',
            available: true,
            status: 'ready',
            activePaid: true,
            usage: null,
            accountPool: null,
          },
        ]}
      />,
    );

    const totalPill = container.querySelector('[data-naru="usage-overview-total-tokens"]');
    expect(totalPill?.textContent).toContain('1.8M');
    expect(totalPill?.textContent).toContain('96 tok/s');

    const claudeRow = container.querySelector('[data-naru="usage-overview-provider-tokens"][data-provider="claude"]');
    const geminiRow = container.querySelector('[data-naru="usage-overview-provider-tokens"][data-provider="gemini"]');
    expect(claudeRow?.textContent).toContain('1.1M');
    expect(claudeRow?.textContent).toContain('54 tok/s');
    expect(geminiRow?.textContent).toContain('700K');
    expect(geminiRow?.textContent).toContain('42 tok/s');
  });
});
