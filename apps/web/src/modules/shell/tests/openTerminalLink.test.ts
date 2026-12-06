import { describe, expect, it, vi } from 'vitest';

import { looksLikeSignIn, openTerminalLink } from '@/modules/shell/utils/openTerminalLink';

const bridgeWith = (openLink?: (options: { url: string; tunnelPath: string }) => Promise<unknown>) => ({
  naruDesktop: { browserPane: { version: openLink ? 3 : 2, attach: () => undefined, ...(openLink ? { openLink } : {}) } },
});

describe('openTerminalLink', () => {
  it('opens a plain new tab outside the desktop app — never a blank window it then points somewhere', () => {
    const open = vi.fn();
    openTerminalLink('https://accounts.google.com/o/oauth2/auth?x=1', { open });
    expect(open).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/auth?x=1', '_blank', 'noopener,noreferrer');
  });

  it('asks the desktop app to open it as if on the page’s own computer', async () => {
    const open = vi.fn();
    const openLink = vi.fn(() => Promise.resolve({ forwardedPort: 51234 }));
    openTerminalLink('https://accounts.google.com/o/oauth2/auth', { open, ...bridgeWith(openLink) });
    expect(openLink).toHaveBeenCalledWith({ url: 'https://accounts.google.com/o/oauth2/auth', tunnelPath: '/side-view-tunnel' });
    await Promise.resolve();
    expect(open).not.toHaveBeenCalled();
  });

  it('falls back to a tab when the app cannot (an older app, or it refused)', async () => {
    const open = vi.fn();
    openTerminalLink('http://localhost:3000/', { open, ...bridgeWith() });
    expect(open).toHaveBeenCalledWith('http://localhost:3000/', '_blank', 'noopener,noreferrer');

    const refused = vi.fn();
    openTerminalLink('http://localhost:3000/', { open: refused, ...bridgeWith(() => Promise.reject(new Error('not allowed'))) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('ignores anything but http and https', () => {
    const open = vi.fn();
    openTerminalLink('file:///etc/passwd', { open });
    openTerminalLink('javascript:alert(1)', { open });
    openTerminalLink('not a url', { open });
    expect(open).not.toHaveBeenCalled();
  });
});

describe('looksLikeSignIn', () => {
  it('knows the sign-in pages agy, Claude and Codex print', () => {
    expect(looksLikeSignIn('https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=http%3A%2F%2Flocalhost%3A5000%2Foauth-callback')).toBe(true);
    expect(looksLikeSignIn('https://claude.ai/oauth/authorize?code=true&client_id=x')).toBe(true);
    expect(looksLikeSignIn('https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_x')).toBe(true);
  });

  it('passes over other links a CLI prints', () => {
    expect(looksLikeSignIn('https://antigravity.google/docs/cli')).toBe(false);
    expect(looksLikeSignIn('http://localhost:3000/')).toBe(false);
    expect(looksLikeSignIn('not a url')).toBe(false);
  });
});
