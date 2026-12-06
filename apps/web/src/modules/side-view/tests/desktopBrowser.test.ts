import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '@/modules/i18n/config';
import { browserPaneBridge, failureText, overlayCovers, readRecent, rememberRecent, serverDown, startServerRequest, tunnelPathFor } from '@/modules/side-view/desktopBrowser';
import { LOCAL_COMPUTER_ID } from '@/shared/naruComputer';

// naru (M17 §15): the page side of the desktop app's real browser pane.

function memoryStorage() {
  const data = new Map<string, string>();
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
}

describe('desktop browser pane helpers', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ko');
  });
  it('finds the bridge only in the desktop app', () => {
    expect(browserPaneBridge({})).toBeNull();
    expect(browserPaneBridge({ naruDesktop: {} })).toBeNull();
    const bridge = { attach: () => undefined };
    expect(browserPaneBridge({ naruDesktop: { browserPane: bridge } })).toBe(bridge);
  });

  it('tunnels to this server, or to another computer through the hub', () => {
    expect(tunnelPathFor(null)).toBe('/side-view-tunnel');
    expect(tunnelPathFor(LOCAL_COMPUTER_ID)).toBe('/side-view-tunnel');
    expect(tunnelPathFor('rm pc')).toBe('/c/rm%20pc/side-view-tunnel');
  });

  it('keeps recent addresses as origins (plus path), newest first, no duplicates', () => {
    const storage = memoryStorage();
    rememberRecent('http://localhost:3107/', storage);
    rememberRecent('https://example.com/a?b=1', storage);
    rememberRecent('http://localhost:3107/', storage);
    rememberRecent('about:blank', storage);
    expect(readRecent(storage)).toEqual(['http://localhost:3107', 'https://example.com/a']);
  });

  it('says a stopped test server plainly, naming the computer (ko and en)', async () => {
    expect(failureText({ code: -120, description: 'ERR_SOCKS_CONNECTION_FAILED', url: 'http://localhost:3107/' }, 'Mac Studio'))
      .toBe('Mac Studio의 localhost:3107에서 응답이 없어요. 테스트 서버가 꺼져 있을 수 있어요.');
    expect(failureText({ code: -105, description: 'ERR_NAME_NOT_RESOLVED', url: 'https://nope.invalid/' }, null)).toContain('찾을 수 없어요');
    expect(failureText(null, null)).toBe('');

    await i18n.changeLanguage('en');
    expect(failureText({ code: -120, description: 'ERR_SOCKS_CONNECTION_FAILED', url: 'http://localhost:3107/' }, 'Mac Studio'))
      .toBe('No response from localhost:3107 on Mac Studio. The test server may be off.');
    expect(failureText({ code: -105, description: 'ERR_NAME_NOT_RESOLVED', url: 'https://nope.invalid/' }, null)).toContain('Could not find');
  });

  it('offers to start the server only when a localhost address did not answer', () => {
    expect(serverDown({ code: -102, description: 'ERR_CONNECTION_REFUSED', url: 'http://localhost:5173/' })).toBe(true);
    expect(serverDown({ code: -120, description: 'ERR_SOCKS_CONNECTION_FAILED', url: 'http://127.0.0.1:3000/a' })).toBe(true);
    expect(serverDown({ code: -102, description: 'ERR_CONNECTION_REFUSED', url: 'https://example.com/' })).toBe(false);
    expect(serverDown({ code: -105, description: 'ERR_NAME_NOT_RESOLVED', url: 'http://localhost:5173/' })).toBe(false);
    expect(serverDown(null)).toBe(false);
  });

  it('asks the AI to start the dev server and open it in the side view', () => {
    const fresh = startServerRequest();
    expect(fresh).toContain('테스트 서버를 켜고 옆 화면 브라우저에 열어 줘');
    expect(fresh).toContain('계속 켜져 있게');
    expect(startServerRequest('http://localhost:5173/login')).toContain('localhost:5173이(가) 응답하지 않아');
  });

  it('sees a naru menu over the pane, but not one elsewhere or inside the panel', () => {
    document.body.innerHTML = `
      <div id="panel"><div role="menu" id="inside"></div></div>
      <div role="menu" id="menu"></div>`;
    const place = (id: string, rect: { x: number; y: number; width: number; height: number }) => {
      (document.getElementById(id) as HTMLElement).getBoundingClientRect = () => ({ ...rect, left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height, toJSON: () => rect }) as DOMRect;
    };
    const stage = { x: 600, y: 100, width: 500, height: 600 };
    place('inside', { x: 650, y: 120, width: 100, height: 100 });
    place('menu', { x: 100, y: 100, width: 200, height: 200 });
    const panel = document.getElementById('panel');
    expect(overlayCovers(stage, document, panel)).toBe(false);
    place('menu', { x: 550, y: 150, width: 200, height: 200 });
    expect(overlayCovers(stage, document, panel)).toBe(true);
  });
});
