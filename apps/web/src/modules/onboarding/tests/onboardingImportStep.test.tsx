import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';

const {
  projectImportCandidates,
  importProjectHistory,
  completeOnboarding,
  providerAuth,
} = vi.hoisted(() => ({
  projectImportCandidates: vi.fn(),
  importProjectHistory: vi.fn(async () => new Response(JSON.stringify({ success: true, importedProjects: [] }), { status: 200 })),
  completeOnboarding: vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
  providerAuth: {
    providerAuthStatus: {
      claude: { authenticated: true, email: 'me@example.com', method: 'oauth', error: null, loading: false },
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
      updateGitConfig: async () => new Response('{}', { status: 200 }),
      completeOnboarding,
    },
    github: { status: async () => new Response('{}', { status: 404 }) },
    voice: { setup: async () => new Response('{}', { status: 404 }) },
    projectImportCandidates,
    importProjectHistory,
  },
}));

vi.mock('@/modules/provider-auth', async () => ({
  ProviderLoginModal: () => null,
  CliSetupModal: () => null,
  useProviderAuthStatus: () => providerAuth,
  useLoginWindowRecheck: () => {},
}));

const { Onboarding } = await import('@/modules/onboarding');

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  projectImportCandidates.mockReset();
  importProjectHistory.mockClear();
  completeOnboarding.mockClear();
});

describe('Onboarding selective AI history import step', () => {
  it('offers provider-filtered project selection and imports only selected providers & folders on finish', async () => {
    projectImportCandidates.mockResolvedValue(json({
      providers: [
        { provider: 'claude', sessionCount: 3, projectCount: 1 },
        { provider: 'codex', sessionCount: 2, projectCount: 1 },
        { provider: 'gemini', sessionCount: 1, projectCount: 1 },
      ],
      projects: [
        {
          path: '/Users/alice/alpha',
          displayName: 'alpha',
          isGitRepo: true,
          isRegistered: false,
          recommended: true,
          totalSessions: 4,
          lastActivityAt: '2027-01-02T00:00:00Z',
          byProvider: { claude: 3, gemini: 1 },
        },
        {
          path: '/Users/alice/codex-only',
          displayName: 'codex-only',
          isGitRepo: false,
          isRegistered: false,
          recommended: false,
          totalSessions: 2,
          lastActivityAt: '2027-01-01T00:00:00Z',
          byProvider: { codex: 2 },
        },
      ],
    }));

    const onComplete = vi.fn();
    const { container } = render(<Onboarding hasInstallProject onComplete={onComplete} />);

    // Wait for step to appear in progress bar
    await waitFor(() => expect(screen.getByText(/Projects \(optional\)|기존 작업 \(선택\)/)).toBeTruthy());

    // Advance from AI connections -> Import projects step
    fireEvent.click(screen.getByRole('button', { name: /Next|다음/ }));
    expect(container.querySelector('[data-naru="onboarding-import-step"]')).toBeTruthy();
    expect(container.querySelector('[data-naru="import-install-project-note"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-naru="import-project-row"]').length).toBe(2);

    // Uncheck Codex: codex-only folder disappears from list
    fireEvent.click(container.querySelector('[data-naru="import-provider-codex"]') as HTMLElement);
    expect(container.querySelectorAll('[data-naru="import-project-row"]').length).toBe(1);

    // Pick alpha
    fireEvent.click(container.querySelector('[data-project-path="/Users/alice/alpha"]') as HTMLElement);

    // Advance to Git step and skip to finish
    fireEvent.click(screen.getByRole('button', { name: /Next|다음/ }));
    fireEvent.click(container.querySelector('[data-naru="onboarding-skip"]') as HTMLElement);

    await waitFor(() => expect(completeOnboarding).toHaveBeenCalledTimes(1));
    expect(importProjectHistory).toHaveBeenCalledWith({
      providers: ['claude', 'gemini'],
      projectPaths: ['/Users/alice/alpha'],
      mode: 'replace',
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('skips the import step when no existing AI projects are found', async () => {
    projectImportCandidates.mockResolvedValue(json({ providers: [], projects: [] }));

    render(<Onboarding />);
    await waitFor(() => expect(projectImportCandidates).toHaveBeenCalledTimes(1));

    expect(screen.queryByText(/Projects \(optional\)|기존 작업 \(선택\)/)).toBeNull();
  });
});
