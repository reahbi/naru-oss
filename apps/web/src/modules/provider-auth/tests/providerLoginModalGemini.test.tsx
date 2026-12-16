import assert from 'node:assert/strict';

import { render, screen } from '@testing-library/react';
import { describe, test, vi } from 'vitest';

const standaloneShellCalls: Array<{ command?: string }> = [];

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { provider?: string }) => (opts?.provider ? `${key}:${opts.provider}` : key),
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

vi.mock('@/modules/standalone-shell', () => ({
  StandaloneShell: ({ command }: { command?: string }) => {
    standaloneShellCalls.push({ command });
    return <div data-testid="standalone-shell" data-command={command} />;
  },
}));

import ProviderLoginModal from '@/modules/provider-auth/ProviderLoginModal';

describe('ProviderLoginModal for Antigravity CLI (Gemini)', () => {
  test('opens embedded shell running agy for Google OAuth sign-in', () => {
    standaloneShellCalls.length = 0;

    render(
      <ProviderLoginModal
        isOpen={true}
        onClose={() => undefined}
        provider="gemini"
      />,
    );

    assert.ok(screen.getByText('common:misc.providerLoginTitle:Gemini (Antigravity)'));
    const shell = screen.getByTestId('standalone-shell');
    assert.equal(shell.getAttribute('data-command'), 'agy');
    assert.deepEqual(standaloneShellCalls, [{ command: 'agy' }]);
  });
});
