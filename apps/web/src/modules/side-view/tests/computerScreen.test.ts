import { beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '@/modules/i18n/config';
import { canTurnOnScreen, readScreenStatus, screenGuideOs, screenLoginItemsPath, screenOffPath, screenPermissionsPath, screenSetupPath, screenStatusPath, watchingOwnScreen } from '@/modules/side-view/computerScreen';
import { remoteRowState } from '@/modules/side-view/RemoteScreenButton';
import {
  closeComputerScreen,
  openComputerScreen,
  remoteScreenBridge,
  remoteShortcutKeys,
  SHOW_SIDE_BROWSER_EVENT,
  subscribeOpenRemoteScreens,
  type OpenRemoteScreen,
} from '@/modules/side-view/remoteScreen';
import { screenShareSentence } from '@/modules/side-view/ScreenShareRow';
import { LOCAL_COMPUTER_ID } from '@/shared/naruComputer';

// naru (docs/specs/computer-screen.md): the page side of a computer's whole screen — the
// header's [원격] button and the Settings rows.

describe('computer screen helpers', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ko');
  });

  it('asks this server, or another computer through the hub', () => {
    expect(screenStatusPath(null)).toBe('/api/side-view/screen/status');
    expect(screenStatusPath(LOCAL_COMPUTER_ID)).toBe('/api/side-view/screen/status');
    expect(screenStatusPath('rm pc')).toBe('/c/rm%20pc/api/side-view/screen/status');
  });

  it('reads a ready answer and shows only a tailnet viewer address', () => {
    const ready = readScreenStatus({ state: 'ready', platform: 'darwin', url: 'https://my-mac.tail1234.ts.net:7443', version: '2.0.0', needs: [] });
    expect(ready).toEqual({ state: 'ready', platform: 'darwin', url: 'https://my-mac.tail1234.ts.net:7443', version: '2.0.0', needs: [], setup: null, permissionPane: false, on: false, selfStarts: false });
    // That computer's naru runs it with itself, and (a Mac) it still starts by itself at sign-in.
    const managed = readScreenStatus({ state: 'ready', platform: 'darwin', url: 'https://my-mac.tail1234.ts.net:7443', needs: [], on: true, selfStarts: true });
    expect([managed?.on, managed?.selfStarts]).toEqual([true, true]);
    expect(screenOffPath('rm')).toBe('/c/rm/api/side-view/screen/off');
    expect(screenLoginItemsPath(LOCAL_COMPUTER_ID)).toBe('/api/side-view/screen/login-items');
    // "ready" with an address that will not be opened is not ready.
    const odd = readScreenStatus({ state: 'ready', platform: 'darwin', url: 'https://example.com/', needs: [] });
    expect(odd?.state).toBe('needs-action');
    expect(odd?.url).toBeNull();
    expect(odd?.needs).toEqual(['network']);
  });

  it('keeps only the needs it knows, and no address until ready', () => {
    const status = readScreenStatus({ state: 'needs-action', platform: 'darwin', url: 'https://my-mac.tail1234.ts.net:7443', needs: ['accessibility', 'bogus', 'screen-recording'] });
    expect(status?.needs).toEqual(['screen-recording', 'accessibility']);
    expect(status?.url).toBeNull();
  });

  it('treats an unknown answer as no answer', () => {
    expect(readScreenStatus(null)).toBeNull();
    expect(readScreenStatus({ state: 'whatever' })).toBeNull();
    expect(readScreenStatus('ready')).toBeNull();
  });

  it('picks the step list by the computer\'s system', () => {
    expect(screenGuideOs('darwin')).toBe('mac');
    expect(screenGuideOs('win32')).toBe('windows');
    expect(screenGuideOs('linux')).toBeNull();
  });

  it('notices when the person sits at the computer whose screen would be shown', () => {
    expect(watchingOwnScreen(null, 'localhost')).toBe(true);
    expect(watchingOwnScreen(LOCAL_COMPUTER_ID, '127.0.0.1')).toBe(true);
    expect(watchingOwnScreen(null, 'my-mac.tail1234.ts.net')).toBe(false);
    expect(watchingOwnScreen('other-computer', 'localhost')).toBe(false);
  });

  it('offers [켜기] only when that computer can set it up itself and is not already at it', () => {
    expect(screenSetupPath(null)).toBe('/api/side-view/screen/setup');
    expect(screenSetupPath('d3')).toBe('/c/d3/api/side-view/screen/setup');
    const off = (setup: unknown, state = 'not-installed') => readScreenStatus({ state, platform: 'win32', needs: [], setup });
    expect(canTurnOnScreen(off({ state: 'idle', step: null, error: null }))).toBe(true);
    expect(canTurnOnScreen(off({ state: 'idle' }, 'stopped'))).toBe(true);
    // A failed try can be tried again; a running one cannot be started twice.
    expect(canTurnOnScreen(off({ state: 'failed', step: 'verify', error: 'signature' }))).toBe(true);
    expect(canTurnOnScreen(off({ state: 'working', step: 'download', error: null }))).toBe(false);
    // An older naru there says nothing about setup: no button.
    expect(off(undefined)?.setup).toBeNull();
    expect(canTurnOnScreen(off(undefined))).toBe(false);
    expect(canTurnOnScreen(off({ state: 'idle' }, 'needs-action'))).toBe(false);
    expect(canTurnOnScreen(null)).toBe(false);
    // Unknown words in the answer are dropped, not shown.
    expect(off({ state: 'failed', step: 'bogus', error: 'bogus' })?.setup).toEqual({ state: 'failed', step: null, error: null });
  });

  it('says where the sharing stands in one plain sentence', () => {
    const t = (key: string, options?: Record<string, unknown>) => String(i18n.t(`settings:${key}`, options as never));
    const say = (body: unknown, extra: { working?: boolean; problem?: 'unreachable' | 'outdated' | null; loading?: boolean } = {}) =>
      screenShareSentence(t, { status: readScreenStatus(body), problem: extra.problem ?? null, loading: extra.loading ?? false, working: extra.working ?? false });
    expect(say(null, { loading: true })).toBe('확인하는 중…');
    expect(say(null, { problem: 'outdated' })).toContain('업데이트');
    expect(say({ state: 'not-installed', platform: 'darwin', needs: [], setup: { state: 'idle' } })).toBe('꺼져 있어요.');
    expect(say({ state: 'ready', platform: 'win32', url: 'https://pc.tail1234.ts.net:7443', needs: [] })).toContain('켜져 있어요');
    // A Windows install waits for a person's [예]: say so while it runs and when it did not finish.
    const windows = { state: 'not-installed', platform: 'win32', needs: [] };
    expect(say({ ...windows, setup: { state: 'working', step: 'install' } }, { working: true })).toContain('[예]');
    expect(say({ ...windows, setup: { state: 'failed', step: 'install', error: 'install' } })).toContain('[예]');
    expect(say({ state: 'not-installed', platform: 'darwin', needs: [], setup: { state: 'failed', step: 'verify', error: 'signature' } })).toContain('서명');
    expect(say({ state: 'needs-action', platform: 'darwin', needs: ['screen-recording', 'accessibility'], setup: { state: 'idle' } }))
      .toBe('거의 됐어요. 남은 것: 화면 기록 허용 · 손쉬운 사용 허용. 그 Mac에서 TailRemote 창의 [Grant]를 눌러 켜 주세요. 한 번만 하면 됩니다.');
  });

  it('offers [권한 창 열기] only for a Mac that says it can show the settings page', () => {
    expect(screenPermissionsPath(null)).toBe('/api/side-view/screen/permissions');
    expect(screenPermissionsPath('air')).toBe('/c/air/api/side-view/screen/permissions');
    const needs = { state: 'needs-action', platform: 'darwin', needs: ['screen-recording'], setup: { state: 'idle' } };
    expect(readScreenStatus(needs)?.permissionPane).toBe(false);
    expect(readScreenStatus({ ...needs, permissionPane: true })?.permissionPane).toBe(true);
    // Only while something is missing.
    expect(readScreenStatus({ state: 'ready', platform: 'darwin', url: 'https://my-mac.tail1234.ts.net:7443', needs: [], permissionPane: true })?.permissionPane).toBe(false);
    const t = (key: string, options?: Record<string, unknown>) => String(i18n.t(`settings:${key}`, options as never));
    const sentence = screenShareSentence(t, { status: readScreenStatus({ ...needs, permissionPane: true }), problem: null, loading: false, working: false });
    expect(sentence).toContain('[권한 창 열기]');
    expect(sentence).not.toContain('[Grant]');
  });

  it('gives each computer in the [원격] menu one state', () => {
    const share = (body: unknown, extra: { loading?: boolean; working?: boolean; problem?: 'unreachable' | 'outdated' | null } = {}) =>
      ({ status: readScreenStatus(body), problem: extra.problem ?? null, loading: extra.loading ?? false, working: extra.working ?? false });
    const ready = { state: 'ready', platform: 'win32', url: 'https://pc.tail1234.ts.net:7443', needs: [] };
    expect(remoteRowState(share(ready), false)).toBe('ready');
    // The computer the person sits at is listed but not opened (a screen inside its own picture).
    expect(remoteRowState(share(ready), true)).toBe('own');
    expect(remoteRowState(share(null, { loading: true }), false)).toBe('checking');
    expect(remoteRowState(share(null, { problem: 'outdated' }), false)).toBe('outdated');
    expect(remoteRowState(share(null, { problem: 'unreachable' }), false)).toBe('unreachable');
    expect(remoteRowState(share({ state: 'not-installed', platform: 'darwin', needs: [] }), false)).toBe('off');
    expect(remoteRowState(share({ state: 'stopped', platform: 'darwin', needs: [] }), false)).toBe('off');
    expect(remoteRowState(share({ state: 'not-installed', platform: 'darwin', needs: [], setup: { state: 'working', step: 'download' } }, { working: true }), false)).toBe('working');
    expect(remoteRowState(share({ state: 'needs-action', platform: 'darwin', needs: ['accessibility'] }), false)).toBe('needs');
    expect(remoteRowState(share({ state: 'unsupported', platform: 'linux', needs: [] }), false)).toBe('unsupported');
  });

  it('opens the screen in a window of its own: the app\'s, a browser popup, or an older app\'s side-browser tab', async () => {
    const url = 'https://pc.tail1234.ts.net:7443';
    const target = { sessionId: 'session-1', computerId: 'd3', title: '집 Windows — 원격' };
    const calls: string[] = [];
    const bridge = {
      open: vi.fn(async (...args: unknown[]) => { calls.push(`open ${JSON.stringify(args)}`); return 'tab-1'; }),
      focus: vi.fn(async (sessionId: string) => { calls.push(`focus ${sessionId}`); }),
    };
    const openWindow = vi.fn();

    // The desktop app: its own window, whatever else is there. The side browser is left alone.
    const appWindow = { open: vi.fn(async () => 'opened'), close: vi.fn(async () => true) };
    expect(openComputerScreen(url, { ...target, name: '집 Windows', platform: 'win32' }, { appWindow, bridge: bridge as never, openWindow })).toBe('app-window');
    expect(appWindow.open).toHaveBeenCalledWith({ key: 'd3', url, title: '집 Windows — 원격', name: '집 Windows', platform: 'win32' });
    expect(bridge.open).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
    expect(remoteScreenBridge({ naruDesktop: { remoteScreen: appWindow } })).toBe(appWindow);
    expect(remoteScreenBridge({ naruDesktop: {} })).toBeNull();
    closeComputerScreen('d3', { appWindow });
    expect(appWindow.close).toHaveBeenCalledWith('d3');

    // An app from before the own window: a tab of the conversation's side browser, shown.
    const shown: unknown[] = [];
    const listen = (event: Event) => shown.push((event as CustomEvent).detail);
    window.addEventListener(SHOW_SIDE_BROWSER_EVENT, listen);
    try {
      expect(openComputerScreen(url, target, { appWindow: null, bridge: bridge as never, openWindow })).toBe('side-browser');
      await Promise.resolve();
      await Promise.resolve();
      expect(calls).toEqual([`open ${JSON.stringify(['session-1', url, { newTab: true }])}`, 'focus session-1']);
      expect(shown).toEqual([{ sessionId: 'session-1' }]);
    } finally {
      window.removeEventListener(SHOW_SIDE_BROWSER_EVENT, listen);
    }

    // A plain browser, or no conversation to hold the tab: one popup window per computer.
    expect(openComputerScreen(url, target, { appWindow: null, bridge: null, openWindow })).toBe('window');
    expect(openComputerScreen(url, { sessionId: null, computerId: null, title: 'x' }, { appWindow: null, bridge: bridge as never, openWindow })).toBe('window');
    expect(openWindow.mock.calls.map((call) => call.slice(0, 2))).toEqual([[url, 'naru-screen-d3'], [url, 'naru-screen-local']]);
  });

  it('formats platform shortcut keys and tracks open windows across app bridge and browser popups', async () => {
    expect(remoteShortcutKeys('MacIntel')).toEqual({ returnNaru: '⌃⌥N', capture: '⌃⌥K', guide: '⌃⌥H', hangul: '⌃⌥Space' });
    expect(remoteShortcutKeys('Win32')).toEqual({ returnNaru: 'Ctrl+Alt+N', capture: 'Ctrl+Alt+K', guide: 'Ctrl+Alt+H', hangul: 'Ctrl+Alt+Space' });

    // Desktop app bridge subscription
    const bridgeState: { push: ((items: OpenRemoteScreen[]) => void) | null } = { push: null };
    const seen: OpenRemoteScreen[][] = [];
    const unsubApp = subscribeOpenRemoteScreens((items) => seen.push(items), {
      appWindow: {
        open: vi.fn(async () => 'opened'),
        list: vi.fn(async () => [{ key: 'win-pc', name: '원격 Windows', captureMode: false }]),
        onState: (cb) => { bridgeState.push = cb; return () => { bridgeState.push = null; }; },
      },
    });
    await Promise.resolve();
    expect(seen.at(-1)).toEqual([{ key: 'win-pc', name: '원격 Windows', captureMode: false }]);
    bridgeState.push?.([{ key: 'win-pc', name: '원격 Windows', captureMode: true }]);
    expect(seen.at(-1)).toEqual([{ key: 'win-pc', name: '원격 Windows', captureMode: true }]);
    unsubApp();

    // Plain browser popup tracking
    const popupSeen: OpenRemoteScreen[][] = [];
    const fakePopup = { closed: false, close: vi.fn(function (this: { closed: boolean }) { this.closed = true; }), focus: vi.fn() };
    const unsubPop = subscribeOpenRemoteScreens((items) => popupSeen.push(items), { appWindow: null });
    openComputerScreen('https://pc.tail1234.ts.net:7443', { sessionId: null, computerId: 'win1', title: 'PC — 원격', name: 'PC' }, {
      appWindow: null,
      bridge: null,
      openWindow: () => fakePopup,
    });
    expect(popupSeen.at(-1)?.map((item) => item.key)).toEqual(['win1']);
    closeComputerScreen('win1', { appWindow: null });
    expect(fakePopup.close).toHaveBeenCalled();
    expect(popupSeen.at(-1)).toEqual([]);
    unsubPop();
  });

  it('has every [원격] line in both languages', async () => {
    const keys = [
      'hint',
      'hintActive',
      'title',
      'thisComputer',
      'closeWindow',
      'typingTip',
      'settings',
      'windowTitle',
      'guide.heading',
      'guide.returnNaru',
      'guide.keyLock',
      'guide.helpWindow',
      'guide.keyLockHint',
      'guide.browserNote',
      ...['checking', 'ready', 'open', 'openCapture', 'own', 'working', 'needs', 'off', 'unsupported', 'outdated', 'unreachable'].map((state) => `state.${state}`),
    ];
    for (const language of ['ko', 'en']) {
      await i18n.changeLanguage(language);
      for (const key of keys) {
        const full = `naruRemote.${key}`;
        expect(i18n.t(`chat:${full}`), `${language} ${key}`).not.toBe(full);
      }
    }
  });
});
