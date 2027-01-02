// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

import PermissionRequestsBanner from '@/modules/chat/composer/PermissionRequestsBanner';

afterEach(cleanup);

describe('PermissionRequestsBanner reason display', () => {
  it('surfaces reason or description directly in the approval card header', () => {
    render(
      <PermissionRequestsBanner
        pendingPermissionRequests={[
          {
            requestId: 'req-1',
            toolName: 'Bash',
            input: {
              command: 'rm -rf dist',
              description: 'Retry outside sandbox',
            },
            receivedAt: new Date(),
          },
        ]}
        handlePermissionDecision={vi.fn()}
        handleGrantToolPermission={vi.fn(() => ({ success: true }))}
      />,
    );

    expect(screen.getByTestId('permission-reason').textContent).toBe('Retry outside sandbox');
  });

  it('omits the reason line when the tool input carries no reason or description', () => {
    render(
      <PermissionRequestsBanner
        pendingPermissionRequests={[
          {
            requestId: 'req-2',
            toolName: 'Bash',
            input: { command: 'ls -la' },
            receivedAt: new Date(),
          },
        ]}
        handlePermissionDecision={vi.fn()}
        handleGrantToolPermission={vi.fn(() => ({ success: true }))}
      />,
    );

    expect(screen.queryByTestId('permission-reason')).toBeNull();
  });
});
