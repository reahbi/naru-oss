import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import '@/modules/i18n';
import AgentConnectionsStep from '@/modules/onboarding/AgentConnectionsStep';
import type { ProviderAuthStatusMap } from '@/shared/types';

const missing = { installed: false, authenticated: false, email: null, method: null, error: 'Claude Code CLI is not installed', loading: false };
const signedOut = { installed: true, authenticated: false, email: null, method: null, error: 'Codex not configured', loading: false };

const statuses = {
  claude: missing,
  // Cursor says `installed: true` even when its CLI is missing; the text decides.
  cursor: { ...missing, installed: true, error: 'Cursor CLI not found or not installed' },
  codex: signedOut,
  opencode: { ...missing, error: 'OpenCode not installed' },
  gemini: { ...missing, error: 'Antigravity CLI (agy) is not installed' },
} as ProviderAuthStatusMap;

describe('AgentConnectionsStep install buttons (ai-cli-install)', () => {
  it('offers Install for Claude and Gemini, Sign in for the Codex that comes with naru', () => {
    const onInstall = vi.fn();
    const onLogin = vi.fn();
    const { container } = render(
      <AgentConnectionsStep providerStatuses={statuses} onOpenProviderLogin={onLogin} onOpenProviderInstall={onInstall} />,
    );

    const installButtons = [...container.querySelectorAll('[data-naru="onboarding-install"]')];
    expect(installButtons.map((button) => button.getAttribute('data-provider'))).toEqual(['claude', 'gemini']);
    expect(container.querySelector('[data-naru="onboarding-first-ai-tip"]')).not.toBeNull();

    fireEvent.click(installButtons[0]);
    expect(onInstall).toHaveBeenCalledWith('claude');

    // "Codex not configured" used to read as "not installed" and hid this button.
    const loginButtons = screen.getAllByRole('button', { name: /^(login|로그인)$/i });
    expect(loginButtons).toHaveLength(1);
    fireEvent.click(loginButtons[0]);
    expect(onLogin).toHaveBeenCalledWith('codex');
    expect(screen.queryByText('Codex not configured')).toBeNull();
  });

  it('shows no Install button when the host offers none', () => {
    const { container } = render(<AgentConnectionsStep providerStatuses={statuses} onOpenProviderLogin={() => {}} />);
    expect(container.querySelector('[data-naru="onboarding-install"]')).toBeNull();
    expect(container.querySelector('[data-naru="onboarding-first-ai-tip"]')).toBeNull();
  });
});
