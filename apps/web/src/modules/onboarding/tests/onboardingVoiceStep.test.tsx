import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';

const base = {
  supported: true, engine: 'cohere', sizeMB: 3400, configured: false, local: false,
  state: 'idle', step: null, percent: null, error: null, detail: null,
};

const { voice, providerAuth } = vi.hoisted(() => ({
  voice: {
    status: {} as Record<string, unknown>,
    setup: vi.fn(),
    installSetup: vi.fn(),
  },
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
      completeOnboarding: async () => new Response('{}', { status: 200 }),
    },
    github: { status: async () => new Response('{}', { status: 404 }) },
    voice: {
      setup: voice.setup,
      installSetup: voice.installSetup,
    },
  },
}));

vi.mock('@/modules/provider-auth', async () => ({
  ProviderLoginModal: () => null,
  CliSetupModal: () => null,
  useProviderAuthStatus: () => providerAuth,
  useLoginWindowRecheck: () => {},
}));

const { Onboarding } = await import('@/modules/onboarding');
const { DictationSetupCard, resetDictationSetupForTests } = await import('@/modules/dictation-setup');
const { UiPreferencesProvider, useUiPreferenceOr } = await import('@/shared/context/UiPreferencesContext');

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  resetDictationSetupForTests();
  voice.setup.mockReset();
  voice.installSetup.mockReset();
});

describe('first run offers speak-to-type on a computer that can install it', () => {
  it('adds the step, installs in the background, and lets the user move on', async () => {
    voice.status = { ...base };
    voice.setup.mockImplementation(async () => json(voice.status));
    voice.installSetup.mockImplementation(async () => {
      voice.status = { ...base, state: 'installing', step: 'download', percent: 12 };
      return json(voice.status, 202);
    });

    const { container } = render(<Onboarding />);
    await waitFor(() => expect(screen.getByText('Speak (optional)')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(container.querySelector('[data-naru="onboarding-voice-step"]')).toBeTruthy();
    expect(screen.getByText('Cohere Transcribe 2')).toBeTruthy();
    expect(screen.getByText(/About 3\.4GB download/)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Install on this computer' }));
    });
    expect(voice.installSetup).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-naru="dictation-setup"]')?.getAttribute('data-state')).toBe('installing');
    expect(screen.getByText('12%')).toBeTruthy();

    // The install keeps going; the user goes on to the last step.
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(screen.getByLabelText(/^Name/)).toBeTruthy();
  });

  it('leaves the step out when naru already has a speech engine', async () => {
    voice.setup.mockImplementation(async () => json({ ...base, configured: true, local: false }));
    render(<Onboarding />);
    await waitFor(() => expect(voice.setup).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText('Speak (optional)')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(screen.getByLabelText(/^Name/)).toBeTruthy();
  });

  it('leaves the step out on a computer that cannot install one', async () => {
    voice.setup.mockImplementation(async () => json({ ...base, supported: false, engine: null, sizeMB: 0 }));
    render(<Onboarding />);
    await waitFor(() => expect(voice.setup).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText('Speak (optional)')).toBeNull();
  });
});

describe('the speak-to-type card', () => {
  it('explains a failure in plain words and offers to try again', async () => {
    voice.setup.mockImplementation(async () => json({ ...base, engine: 'whisper', sizeMB: 600, state: 'failed', error: 'disk', detail: '300 MB free' }));
    render(<DictationSetupCard />);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Free about 1 GB'));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('says whose engine is in use when one is set', async () => {
    voice.setup.mockImplementation(async () => json({ ...base, configured: true, local: false }));
    render(<DictationSetupCard />);
    expect(await screen.findByText('Another of your computers turns what you say into text.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Install on this computer' })).toBeNull();
  });

  it('turns voice on when the user chooses to install (it starts off for a new user)', async () => {
    voice.setup.mockImplementation(async () => json({ ...base }));
    voice.installSetup.mockImplementation(async () => json({ ...base, state: 'installing', step: 'prepare' }, 202));
    function VoiceSwitch() {
      return <span data-testid="voice-on">{String(useUiPreferenceOr('voiceEnabled', false))}</span>;
    }
    render(
      <UiPreferencesProvider>
        <VoiceSwitch />
        <DictationSetupCard />
      </UiPreferencesProvider>,
    );
    expect(screen.getByTestId('voice-on').textContent).toBe('false');
    const button = await screen.findByRole('button', { name: 'Install on this computer' });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(screen.getByTestId('voice-on').textContent).toBe('true');
  });
});
