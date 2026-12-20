import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import { PROVIDER_DEFAULT_MODEL_CHANGED_EVENT } from '@/shared/constants';
import ClaudeGatewayContent from '@/modules/settings/tabs/agents-settings/sections/content/ClaudeGatewayContent';
import type { GatewayStatus } from '@/modules/settings/tabs/agents-settings/sections/content/gatewayApi';

// naru: the model gateway's tab under Settings > Models & agents. Its name comes
// from the server; signing in is a device code approved on the gateway's page.

const status = (overrides: Partial<GatewayStatus> = {}): GatewayStatus => ({
  available: true,
  name: 'Gate',
  reachable: true,
  version: '1.2.3',
  accounts: [
    { id: 'dead', email: 'old@example.com', plan: 'Power', used: 7600, limit: 10000, resetsAt: null, state: 'signedOut', detail: null },
    { id: 'live', email: 'me@example.com', plan: 'Free', used: 10, limit: 50, resetsAt: null, state: 'ok', detail: null },
  ],
  accountsError: null,
  models: [{ value: 'gw/claude-x', label: 'Gate · Claude X', description: '1.3x credits' }],
  methods: ['google', 'github', 'builder-id'],
  ...overrides,
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ClaudeGatewayContent', () => {
  it('shows the gateway by its server name, each account with its state, and the models', () => {
    render(<ClaudeGatewayContent status={status()} onChanged={() => {}} />);
    expect(screen.getByText('Gate')).toBeTruthy();
    expect(screen.getByText('Ready · gateway 1.2.3')).toBeTruthy();
    expect(screen.getByText('Sign in again')).toBeTruthy();
    expect(screen.getByText('In use')).toBeTruthy();
    // A signed-out login shows what to do, not stale credits.
    expect(screen.getByText(/This login was ended/)).toBeTruthy();
    expect(screen.getByText('10 / 50 credits used')).toBeTruthy();
    expect(screen.queryByText('7,600 / 10,000 credits used')).toBeNull();
    expect(screen.getByText('Gate · Claude X')).toBeTruthy();
  });

  it('says so when no account can take a turn, and keeps the last account', () => {
    render(<ClaudeGatewayContent
      status={status({ accounts: [{ id: 'dead', email: 'old@example.com', plan: 'Power', used: null, limit: null, resetsAt: null, state: 'signedOut', detail: null }] })}
      onChanged={() => {}}
    />);
    expect(screen.getByText(/No account is signed in that can take a turn/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Remove' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('signs in with a device code, then reloads once the gateway registered it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const onChanged = vi.fn();
    const catalogEvents: Event[] = [];
    const onCatalog = (event: Event) => catalogEvents.push(event);
    window.addEventListener(PROVIDER_DEFAULT_MODEL_CHANGED_EVENT, onCatalog);
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/api/claude-gateway/login')) {
        return new Response(JSON.stringify({ flowId: 'f1', userCode: 'ABCD-EFGH', verificationUri: 'https://example.com/device', verificationUriComplete: 'https://example.com/device?c=1' }));
      }
      return new Response(JSON.stringify({ status: 'registered', signedOut: [] }));
    });

    try {
      render(<ClaudeGatewayContent status={status()} onChanged={onChanged} />);
      fireEvent.click(screen.getByRole('button', { name: 'Google' }));
      await waitFor(() => expect(screen.getByText('ABCD-EFGH')).toBeTruthy());
      expect(open).toHaveBeenCalledWith('https://example.com/device?c=1', '_blank', 'noopener,noreferrer');

      await vi.advanceTimersByTimeAsync(3100);
      await waitFor(() => expect(onChanged).toHaveBeenCalled());
      expect(catalogEvents.length).toBe(1);
      expect(screen.getByText('Signed in. The models below are updated.')).toBeTruthy();
      expect(screen.queryByText('ABCD-EFGH')).toBeNull();
      expect(calls).toEqual(['POST /api/claude-gateway/login', 'GET /api/claude-gateway/login/f1']);
    } finally {
      window.removeEventListener(PROVIDER_DEFAULT_MODEL_CHANGED_EVENT, onCatalog);
      vi.useRealTimers();
    }
  });

  it('restores a server-tracked login when reopened and checks right away on window focus', async () => {
    const onChanged = vi.fn();
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      return new Response(JSON.stringify({ status: 'registered', signedOut: [] }));
    });

    render(<ClaudeGatewayContent
      status={status({
        activeLogin: {
          flowId: 'f2',
          method: 'builder-id',
          userCode: 'BBPV-KLJS',
          verificationUri: 'https://example.com/device',
          verificationUriComplete: 'https://example.com/device?user_code=BBPV-KLJS',
        },
      })}
      onChanged={onChanged}
    />);
    expect(screen.getByText('BBPV-KLJS')).toBeTruthy();

    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(screen.getByText('Signed in. The models below are updated.')).toBeTruthy();
    expect(screen.queryByText('BBPV-KLJS')).toBeNull();
    expect(calls).toEqual(['GET /api/claude-gateway/login/f2']);
  });

  it('starts AWS IAM Identity Center login with start URL and region, and lets the user pick a profile', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const onChanged = vi.fn();
    const requests: Array<{ method: string; url: string; body: unknown }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ method, url, body });
      if (url.endsWith('/api/claude-gateway/login')) {
        return new Response(JSON.stringify({
          flowId: 'idc9',
          userCode: 'SSO9-8888',
          verificationUri: 'https://d-9999.awsapps.com/start/#/device',
          verificationUriComplete: 'https://d-9999.awsapps.com/start/#/device?user_code=SSO9-8888',
        }));
      }
      if (url.endsWith('/api/claude-gateway/login/idc9')) {
        return new Response(JSON.stringify({
          status: 'selecting_profile',
          profiles: [
            { arn: 'arn:aws:codewhisperer:us-east-1:123:profile/P1', profileName: 'Team Pro' },
            { arn: 'arn:aws:codewhisperer:us-east-1:123:profile/P2', profileName: 'Team Power' },
          ],
        }));
      }
      return new Response(JSON.stringify({ status: 'registered', signedOut: [] }));
    });

    render(<ClaudeGatewayContent status={status({ methods: ['google', 'github', 'builder-id', 'idc'] })} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'AWS IAM Identity Center' }));
    fireEvent.change(screen.getByLabelText('SSO start URL'), { target: { value: 'https://d-9999.awsapps.com/start' } });
    fireEvent.change(screen.getByLabelText('Region'), { target: { value: 'ap-northeast-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start sign-in' }));

    await waitFor(() => expect(screen.getByText('SSO9-8888')).toBeTruthy());
    expect(open).toHaveBeenCalledWith('https://d-9999.awsapps.com/start/#/device?user_code=SSO9-8888', '_blank', 'noopener,noreferrer');
    expect(requests[0].body).toEqual({ method: 'idc', startUrl: 'https://d-9999.awsapps.com/start', region: 'ap-northeast-2' });

    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Team Power' })).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Team Power' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(screen.getByText('Signed in. The models below are updated.')).toBeTruthy();
    expect(requests.at(-1)?.url).toContain('/api/claude-gateway/login/idc9/select-profile');
    expect(requests.at(-1)?.body).toEqual({ profileArn: 'arn:aws:codewhisperer:us-east-1:123:profile/P2' });
  });

  it('shows monthly credits used without a cap bar for credit-pool accounts', () => {
    render(
      <ClaudeGatewayContent
        status={status({
          accounts: [
            { id: 'pool1', email: 'pool@example.com', plan: 'Credit Pooling', used: 12.4, limit: null, resetsAt: null, state: 'ok', detail: null },
          ],
        })}
        onChanged={() => {}}
      />,
    );
    expect(screen.getByText('12.4 credits used this month')).toBeTruthy();
    expect(screen.queryByText(/999/)).toBeNull();
  });
});
