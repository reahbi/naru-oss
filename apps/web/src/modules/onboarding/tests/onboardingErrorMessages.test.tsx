import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import '@/modules/i18n';

// The git-config route hands failures to the global error middleware, which
// answers with the structured AppError envelope.
const { updateGitConfig, completeOnboarding, providerAuth } = vi.hoisted(() => ({
  updateGitConfig: vi.fn(async () => new Response(
    JSON.stringify({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } }),
    { status: 500, headers: { 'Content-Type': 'application/json' } },
  )),
  completeOnboarding: vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
  // Stable references: Onboarding refreshes the statuses from an effect.
  providerAuth: {
    providerAuthStatus: {
      claude: { authenticated: false, email: null, method: null, error: 'not installed', loading: false },
      cursor: { authenticated: false, email: null, method: null, error: 'not installed', loading: false },
      codex: { authenticated: false, email: null, method: null, error: 'not installed', loading: false },
      opencode: { authenticated: false, email: null, method: null, error: 'not installed', loading: false },
      gemini: { authenticated: false, email: null, method: null, error: 'not installed', loading: false },
    },
    checkProviderAuthStatus: async () => {},
    refreshProviderAuthStatuses: async () => {},
  },
}));

vi.mock('@/shared/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  api: {
    user: {
      gitConfig: async () => new Response(JSON.stringify({ success: true }), { status: 200 }),
      updateGitConfig,
      completeOnboarding,
    },
  },
}));

vi.mock('@/modules/provider-auth', async () => ({
  ProviderLoginModal: () => null,
  CliSetupModal: () => null,
  useProviderAuthStatus: () => providerAuth,
  useLoginWindowRecheck: (await import('@/modules/provider-auth/hooks/useLoginWindowRecheck')).useLoginWindowRecheck,
}));

const { Onboarding } = await import('@/modules/onboarding');
const { default: AgentConnectionCard } = await import('@/modules/onboarding/AgentConnectionCard');
const { default: AgentConnectionsStep } = await import('@/modules/onboarding/AgentConnectionsStep');

describe('Onboarding surfaces server errors as text', () => {
  it('starts on AI connections with a collapsible install hint when none are connected, then saves git identity on step 2', async () => {
    const { container } = render(<Onboarding />);

    expect(container.querySelector('[data-naru="onboarding-no-agent-hint"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));

    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Triage' } });
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'triage@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /Start naru/ }));

    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Internal server error');
    expect(updateGitConfig).toHaveBeenCalledWith('Triage', 'triage@example.com');
  });

  it('hides the install hint once at least one AI is connected', () => {
    const { container } = render(
      <AgentConnectionsStep
        providerStatuses={{
          ...providerAuth.providerAuthStatus,
          claude: { authenticated: true, email: 'me@example.com', method: 'oauth', error: null, loading: false },
        }}
        onOpenProviderLogin={() => {}}
      />,
    );

    expect(container.querySelector('[data-naru="onboarding-no-agent-hint"]')).toBeNull();
  });

  it('localizes Gemini "Not signed in" status instead of showing the raw English CLI message', () => {
    render(
      <AgentConnectionCard
        provider="gemini"
        title="Gemini (Antigravity)"
        status={{
          authenticated: false,
          email: null,
          method: null,
          loading: false,
          error: "Not signed in. Click Login (runs `agy`) to sign in with Google.",
        }}
        connectedClassName=""
        iconContainerClassName=""
        loginButtonClassName=""
        onLogin={() => {}}
      />,
    );

    expect(screen.getByText('Not connected')).toBeTruthy();
    expect(screen.queryByText(/Not signed in/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Login' })).toBeTruthy();
  });
});
