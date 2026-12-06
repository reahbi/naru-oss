import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { test, vi } from 'vitest';

import ShellHeader from '@/modules/shell/ShellHeader';

/**
 * naru (2026-11-11): the Shell tab's header says what is running where and
 * carries the terminal colour button beside the bypass toggle.
 */

const renderHeader = (overrides: Partial<Parameters<typeof ShellHeader>[0]> = {}) => {
  const props: Parameters<typeof ShellHeader>[0] = {
    isConnected: true,
    isInitialized: true,
    isRestarting: false,
    hasSession: false,
    sessionDisplayNameShort: null,
    projectName: 'naru-scratch',
    onDisconnect: vi.fn(),
    onRestart: vi.fn(),
    statusConnectedText: 'Connected',
    statusDisconnectedText: 'Disconnected',
    statusNewSessionText: 'New Session',
    statusInitializingText: 'Initializing...',
    statusRestartingText: 'Restarting...',
    showThemeRestartHint: false,
    themeRestartHintText: 'Restart to apply',
    disconnectLabel: 'Disconnect',
    disconnectTitle: 'Disconnect from shell',
    restartLabel: 'Restart',
    restartTitle: 'Restart shell',
    disableRestart: false,
    showBypassToggle: true,
    bypassEnabled: true,
    onToggleBypass: vi.fn(),
    bypassLabel: 'Bypass',
    bypassTitle: 'Bypass on',
    terminalLook: 'auto',
    onCycleTerminalLook: vi.fn(),
    terminalLookLabel: 'Auto',
    terminalLookTitle: 'Terminal colours: Auto — click for Black',
    ...overrides,
  };
  return { props, ...render(<ShellHeader {...props} />) };
};

test('the header names the connection, the project and the session', () => {
  const { container, unmount } = renderHeader();
  assert.ok(screen.getByText('Connected'));
  assert.equal(container.querySelector('[data-naru="shell-where"]')?.textContent, 'naru-scratch · New Session');
  unmount();

  const resumed = renderHeader({ isConnected: false, hasSession: true, sessionDisplayNameShort: 'Fix the login screen' });
  assert.ok(screen.getByText('Disconnected'));
  assert.equal(
    resumed.container.querySelector('[data-naru="shell-where"]')?.textContent,
    'naru-scratch · Fix the login screen',
  );
  assert.equal(screen.queryByText('Disconnect'), null, 'nothing to disconnect from');
});

test('the colour button sits before the bypass toggle, shows the current look and asks for the next', () => {
  const { props, container } = renderHeader({ terminalLook: 'black', terminalLookLabel: 'Black' });

  const lookButton = container.querySelector('[data-naru="shell-terminal-look"]') as HTMLButtonElement;
  assert.equal(lookButton.textContent, 'Black');
  assert.equal(lookButton.dataset.look, 'black');
  assert.equal(lookButton.title, 'Terminal colours: Auto — click for Black');
  // It is not a toggle: the bypass button stays the header's only pressed-state control.
  assert.equal(lookButton.getAttribute('aria-pressed'), null);

  const bypassButton = screen.getByText('Bypass').closest('button') as HTMLButtonElement;
  assert.equal(bypassButton.getAttribute('aria-pressed'), 'true');
  assert.ok(
    lookButton.compareDocumentPosition(bypassButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    'the colour button comes first',
  );

  fireEvent.click(lookButton);
  assert.equal((props.onCycleTerminalLook as ReturnType<typeof vi.fn>).mock.calls.length, 1);
  assert.equal((props.onToggleBypass as ReturnType<typeof vi.fn>).mock.calls.length, 0);
});
