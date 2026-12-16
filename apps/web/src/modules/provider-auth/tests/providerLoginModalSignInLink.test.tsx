import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

let reportAuthUrl: ((url: string) => void) | null = null;
const opened: string[] = [];

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('@/modules/standalone-shell', () => ({
  StandaloneShell: ({ onAuthUrl }: { onAuthUrl?: (url: string) => void }) => {
    reportAuthUrl = onAuthUrl ?? null;
    return <div data-testid="standalone-shell" />;
  },
}));
vi.mock('@/modules/shell/utils/openTerminalLink', async (original) => ({
  ...(await original<typeof import('@/modules/shell/utils/openTerminalLink')>()),
  openTerminalLink: (url: string) => opened.push(url),
}));

import ProviderLoginModal from '@/modules/provider-auth/ProviderLoginModal';

describe('ProviderLoginModal — the sign-in address the CLI printed', () => {
  test('appears as a button once the terminal prints a sign-in page, and opens it', () => {
    render(<ProviderLoginModal isOpen={true} onClose={() => undefined} provider="claude" />);
    expect(screen.queryByText('common:misc.openSignInPage')).toBeNull();

    act(() => reportAuthUrl?.('https://claude.com/docs/claude-code'));
    expect(screen.queryByText('common:misc.openSignInPage')).toBeNull();

    const signIn = 'https://claude.ai/oauth/authorize?code=true&client_id=abc&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback';
    act(() => reportAuthUrl?.(signIn));
    fireEvent.click(screen.getByText('common:misc.openSignInPage'));
    expect(opened).toEqual([signIn]);
  });
});
