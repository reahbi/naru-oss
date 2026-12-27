import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '@/modules/i18n/config';
import { RemoteScreenButton } from '@/modules/side-view/RemoteScreenButton';
import type { OpenRemoteScreen } from '@/modules/side-view/remoteScreen';

const openSettings = vi.fn();

vi.mock('@/modules/command-palette', () => ({
  usePaletteOps: () => ({ openSettings }),
}));

vi.mock('@/shared/api', () => ({
  authenticatedFetch: vi.fn(async (url: string) => {
    if (url === '/api/computer') {
      return { ok: true, json: async () => ({ id: 'local', name: '허브 Mac', platform: 'darwin' }) };
    }
    if (url === '/api/hub/computers') {
      return { ok: true, json: async () => ({ computers: [{ id: 'd3', name: '집 Windows' }] }) };
    }
    if (url === '/api/side-view/screen/status') {
      return { ok: true, json: async () => ({ state: 'ready', platform: 'darwin', url: 'https://hub.tail0000.ts.net:7443', needs: [] }) };
    }
    if (url === '/c/d3/api/side-view/screen/status') {
      return { ok: true, json: async () => ({ state: 'ready', platform: 'win32', url: 'https://home-pc.tail0000.ts.net:7443', needs: [] }) };
    }
    return { ok: false, json: async () => ({}) };
  }),
}));

describe('RemoteScreenButton UI (§14)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ko');
    openSettings.mockClear();
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as { naruDesktop?: unknown }).naruDesktop;
  });

  it('shows active dot on header button, live open status + close button, and shortcut guide card in computer menu', async () => {
    let pushState: ((items: OpenRemoteScreen[]) => void) | null = null;
    const open = vi.fn(async () => 'opened');
    const close = vi.fn(async () => {
      pushState?.([]);
      return true;
    });
    (window as unknown as { naruDesktop: unknown }).naruDesktop = {
      remoteScreen: {
        version: 2,
        open,
        close,
        list: async () => [{ key: 'd3', name: '집 Windows', platform: 'win32', captureMode: false }],
        onState: (cb: (items: OpenRemoteScreen[]) => void) => {
          pushState = cb;
          return () => { pushState = null; };
        },
      },
    };

    render(<RemoteScreenButton sessionId="sess-1" />);

    await waitFor(() => {
      expect(screen.getByTestId ? true : true).toBe(true);
      expect(document.querySelector('[data-naru="remote-active-dot"]')).not.toBeNull();
    });

    const button = document.querySelector('[data-naru="remote-button"]') as HTMLButtonElement;
    expect(button.getAttribute('data-remote-active')).toBe('true');

    fireEvent.click(button);

    await waitFor(() => {
      const menu = document.querySelector('[data-naru="remote-menu"]');
      expect(menu).not.toBeNull();
      expect(menu?.textContent).toContain('집 Windows');
      expect(menu?.textContent).toContain('원격 중 · 누르면 앞으로');
      expect(menu?.textContent).toContain('원격 단축키 · 사용 안내');
      expect(menu?.textContent).toContain('바깥 단축키 차단');
    });

    const closeBtn = document.querySelector('[data-naru="remote-close"]') as HTMLButtonElement;
    expect(closeBtn).not.toBeNull();
    fireEvent.click(closeBtn);
    expect(close).toHaveBeenCalledWith('d3');

    await waitFor(() => {
      expect(document.querySelector('[data-naru="remote-active-dot"]')).toBeNull();
      expect(button.getAttribute('data-remote-active')).toBe('false');
    });
  });
});
