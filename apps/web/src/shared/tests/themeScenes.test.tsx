import assert from 'node:assert/strict';

import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { UiStyleProvider, useScenes, useThemeArt, useThemeWords } from '@/shared/context/UiStyleContext';
import { NaruLogo, SumukBoat, SumukLandscape, useThemeVerse } from '@/shared/ui';
import { readUserPreference, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';
import { endThemeTry, startThemeTry, writeUiStyle } from '@/shared/uiStyle';

/**
 * Theme packs P0b (docs/specs/theming.md §2.3–§2.6): a pack picks scenes (layout
 * variants the code has), writes its own words, and brings pictures. What is worth
 * guarding: a built-in look gets exactly its old scenes (so nothing moves), a pack's
 * scenes reach `<html>` where index.css keys on them, a pack's words win over its
 * base's only where it wrote one, and its pictures are painted only once this
 * browser has them (never a token in a URL).
 */

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const requested: string[] = [];

const STYLE = {
  id: 'snow-photo',
  name: { ko: '눈 사진', en: 'Snow photo' },
  base: 'warm',
  first: 'light',
  css: ':root[data-naru-ui="snow-photo"] { --background: 0 0% 100%; }',
  terminal: { light: { minimumContrastRatio: 4.5, theme: {} }, dark: { minimumContrastRatio: 1, theme: {} }, black: { minimumContrastRatio: 1, theme: {} } },
  scenes: { firstScreen: 'landscape', wordmark: 'tile', flowMap: 'list', tabs: 'stroke', rail: 'plain', providerLogo: 'colour' },
  words: { ko: { verses: [['젖은 길 위에', '불빛이 번진다']], listLabel: '불 켜진 창', flowQuietCount: '꺼진 창 {{count}}' } },
  art: { landscape: { mode: 'photo', anchor: 'bottom', width: 1600, height: 900, veil: { light: 0, dark: 0.7 } }, boat: { width: 108, height: 124 } },
};

vi.mock('@/shared/api', () => ({
  api: { user: { preferences: async () => new Response(JSON.stringify({ preferences: {} }), { status: 200 }), savePreferences: async () => new Response('{}') } },
  authenticatedFetch: async (url: string) => {
    requested.push(url);
    if (url === '/api/theme/packs/snow-photo/style') return { ok: true, json: async () => STYLE };
    if (url === '/api/theme/packs/chat-own/style') return { ok: true, json: async () => ({ ...STYLE, id: 'chat-own', art: { chat: { width: 1920, height: 1080 } } }) };
    if (url === '/api/theme/packs/kitty-coding/style') return { ok: true, json: async () => ({ ...STYLE, id: 'kitty-coding', art: {}, icon: true }) };
    if (url === '/api/theme/packs/kitty-coding/icon') {
      const bytes = Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0));
      return { ok: true, blob: async () => new window.Blob([bytes], { type: 'image/png' }) };
    }
    if (url === '/api/theme/packs/chat-none/style') return { ok: true, json: async () => ({ ...STYLE, id: 'chat-none', art: { ...STYLE.art, chat: { none: true } } }) };
    if (url === '/api/theme/packs/chat-own/art/chat') {
      const bytes = Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0));
      return { ok: true, blob: async () => new window.Blob([bytes], { type: 'image/png' }) };
    }
    if (url === '/api/theme/drafts/d0123456789/style') return { ok: true, json: async () => ({ ...STYLE, id: 'cat-draft', art: {} }) };
    if (url === '/api/theme/packs/my-ink-wash/style') return { ok: true, json: async () => ({ ...STYLE, id: 'my-ink-wash', base: 'sumuk', css: '', terminal: null, colors: 'base', art: {}, words: {}, scenes: undefined }) };
    const art = url.match(/^\/api\/theme\/packs\/snow-photo\/art\/(landscape|boat)$/);
    if (art) {
      const bytes = Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0));
      return { ok: true, blob: async () => new window.Blob([bytes], { type: 'image/png' }) };
    }
    return { ok: false, json: async () => ({ error: 'no' }) };
  },
}));

function Probe() {
  const scenes = useScenes();
  const words = useThemeWords();
  const art = useThemeArt();
  const verse = useThemeVerse();
  return (
    <div>
      <span data-testid="scenes">{JSON.stringify(scenes)}</span>
      <span data-testid="voice">{words.voice}</span>
      <span data-testid="list-label">{words.word('listLabel') ?? '-'}</span>
      <span data-testid="quiet">{words.word('quiet') ?? '-'}</span>
      <span data-testid="count">{words.word('flowQuietCount', { count: 3 }) ?? '-'}</span>
      <span data-testid="verse">{verse ? verse.lines.join('/') : '-'}</span>
      <span data-testid="art">{JSON.stringify(art)}</span>
      <SumukLandscape verse={verse} />
      <SumukBoat />
    </div>
  );
}

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  resetUserPreferences();
  requested.length = 0;
  document.getElementById('naru-theme-pack')?.remove();
  await i18n.changeLanguage('ko');
});

test('a built-in look keeps exactly its old scenes and words', async () => {
  writeUserPreference('uiStyle', 'sumuk');
  render(<UiStyleProvider><Probe /></UiStyleProvider>);
  const root = document.documentElement;
  assert.equal(root.getAttribute('data-naru-scene-first-screen'), 'landscape');
  assert.equal(root.getAttribute('data-naru-scene-tabs'), 'stroke');
  assert.equal(root.getAttribute('data-naru-scene-provider-logo'), 'mono');
  assert.equal(screen.getByTestId('voice').textContent, 'sumuk');
  assert.equal(screen.getByTestId('verse').textContent, '선비는/노를 젓지 않는다');
  assert.deepEqual(JSON.parse(screen.getByTestId('art').textContent!), { landscape: { mode: 'mask', anchor: 'bottom-right', width: 1024, height: 572 }, boat: false, character: 'mask', chat: 'landscape' });
  assert.ok(document.querySelector('.naru-landscape-ink'), 'the ink landscape is drawn');
  assert.ok(document.querySelector('svg'), 'the drawn boat');

  act(() => writeUserPreference('uiStyle', 'warm'));
  await waitFor(() => assert.equal(root.getAttribute('data-naru-scene-first-screen'), 'centered'));
  assert.equal(root.getAttribute('data-naru-scene-flow-map'), 'list');
  assert.equal(screen.getByTestId('voice').textContent, 'plain');
  assert.equal(screen.getByTestId('verse').textContent, '-', 'no verse in the plain voice');
});

test('a pack: its scenes on <html>, its words where it wrote one, its pictures once they arrive', async () => {
  writeUserPreference('uiStyle', 'snow-photo');
  render(<UiStyleProvider><Probe /></UiStyleProvider>);
  const root = document.documentElement;
  await waitFor(() => assert.equal(root.getAttribute('data-naru-scene-first-screen'), 'landscape'));
  assert.equal(root.dataset.naruBase, 'warm');
  assert.equal(root.getAttribute('data-naru-scene-tabs'), 'stroke', 'a scene the pack picked over its base');
  assert.equal(screen.getByTestId('list-label').textContent, '불 켜진 창');
  assert.equal(screen.getByTestId('quiet').textContent, '-', 'not written: the base voice answers');
  assert.equal(screen.getByTestId('count').textContent, '꺼진 창 3');
  assert.equal(screen.getByTestId('verse').textContent, '젖은 길 위에/불빛이 번진다');

  await waitFor(() => assert.equal(JSON.parse(screen.getByTestId('art').textContent!).boat, true));
  const css = document.getElementById('naru-theme-pack')?.textContent ?? '';
  assert.match(css, /--naru-art-landscape: url\("data:image\/png;base64,/);
  assert.match(css, /--naru-art-boat: url\("data:image\/png;base64,/);
  assert.ok(document.querySelector('[data-naru="theme-landscape-photo"]'), 'the photo first screen');
  assert.ok(document.querySelector('.naru-landscape-veil'), 'with its film');
  assert.ok(document.querySelector('[data-naru="theme-boat"]'), 'the pack boat replaces the drawn one');
  assert.ok(requested.every((url) => !/token=/.test(url)), 'pictures come with the header, not a token in the URL');

  // The next visit paints the pictures from this browser's copy before the server answers.
  const cached = JSON.parse(localStorage.getItem('naru-theme-pack-cache')!);
  assert.deepEqual(cached.artSlots.sort(), ['boat', 'landscape']);
});

test('in English, a pack with only Korean words falls back to the base voice', async () => {
  await i18n.changeLanguage('en');
  writeUserPreference('uiStyle', 'snow-photo');
  render(<UiStyleProvider><Probe /></UiStyleProvider>);
  await waitFor(() => assert.equal(document.documentElement.getAttribute('data-naru-scene-first-screen'), 'landscape'));
  assert.equal(screen.getByTestId('list-label').textContent, '-');
  assert.equal(screen.getByTestId('verse').textContent, '-');
});

test('the window bar colour is the look\'s ground, read from its token', async () => {
  const { hslTripletToHex } = await import('@/shared/uiStyle');
  assert.equal(hslTripletToHex('40 26% 95%'), '#f6f3ef');
  assert.equal(hslTripletToHex('0 0% 8%'), '#141414');
  assert.equal(hslTripletToHex('221.2 83.2% 53.3%'), '#2563eb');
  assert.equal(hslTripletToHex('red'), null);
});

test('the chat backdrop: nothing unless turned on, then the theme picture, faint, behind the chat', async () => {
  const { ChatBackdropLayer } = await import('@/shared/ui');
  writeUserPreference('uiStyle', 'sumuk');
  const view = render(<UiStyleProvider><ChatBackdropLayer /></UiStyleProvider>);
  assert.equal(document.querySelector('[data-naru="chat-backdrop"]'), null, 'off by default');
  act(() => writeUserPreference('chatBackdrop', 'faint'));
  await waitFor(() => assert.ok(document.querySelector('[data-naru="chat-backdrop"]')));
  assert.equal(document.querySelector('[data-naru="chat-backdrop"]')?.getAttribute('data-strength'), 'faint');
  assert.ok(document.querySelector('[data-naru="chat-backdrop"] .naru-landscape-ink'), 'the 수묵 ink landscape');
  act(() => writeUserPreference('uiStyle', 'warm'));
  await waitFor(() => assert.equal(document.querySelector('[data-naru="chat-backdrop"]'), null, 'a look without a picture lays nothing'));
  act(() => writeUserPreference('chatBackdrop', 'something else'));
  view.unmount();
});

test('a copy of 수묵 wears 수묵\'s own colours (data-naru-colors) and the 수묵 terminal', async () => {
  writeUserPreference('uiStyle', 'my-ink-wash');
  render(<UiStyleProvider><Probe /></UiStyleProvider>);
  await waitFor(() => assert.equal(document.documentElement.dataset.naruUi, 'my-ink-wash'));
  assert.equal(document.documentElement.dataset.naruColors, 'sumuk');
  assert.equal(document.documentElement.dataset.naruBase, 'sumuk');
  act(() => writeUserPreference('uiStyle', 'snow-photo'));
  await waitFor(() => assert.equal(document.documentElement.dataset.naruUi, 'snow-photo'));
  assert.equal(document.documentElement.dataset.naruColors, undefined, 'a pack with its own colours drops it');
});

test('입어 보고 일하기: the whole app wears a board draft, writes nothing, and takes it off', async () => {
  writeUserPreference('uiStyle', 'snow-photo');
  render(<UiStyleProvider><Probe /></UiStyleProvider>);
  const root = document.documentElement;
  await waitFor(() => assert.equal(root.dataset.naruUi, 'snow-photo'));
  act(() => startThemeTry('d0123456789'));
  await waitFor(() => assert.equal(root.dataset.naruUi, 'theme-preview'));
  assert.ok(requested.includes('/api/theme/drafts/d0123456789/style'), 'the draft\'s composed pack');
  writeUiStyle('warm');
  assert.equal(readUserPreference('uiStyle', ''), 'snow-photo', 'trying on never changes the stored look');
  act(() => endThemeTry());
  await waitFor(() => assert.equal(root.dataset.naruUi, 'snow-photo'));
  assert.equal(sessionStorage.getItem('naru-theme-try'), null);
});

test('대화 배경: a theme\'s own chat picture shows blurred and very faint before the user ever chose; "비우기" lays nothing', async () => {
  const { ChatBackdropLayer } = await import('@/shared/ui');
  writeUserPreference('uiStyle', 'chat-own');
  const view = render(<UiStyleProvider><ChatBackdropLayer /></UiStyleProvider>);
  await waitFor(() => assert.equal(document.querySelector('[data-naru="chat-backdrop"]')?.getAttribute('data-picture'), 'own'));
  const layer = document.querySelector('[data-naru="chat-backdrop"]')!;
  assert.equal(layer.getAttribute('data-strength'), 'faint', 'never chosen: very faint');
  assert.match((layer.querySelector('.naru-chat-photo') as HTMLElement).style.filter, /blur/);
  act(() => writeUserPreference('chatBackdrop', 'off'));
  await waitFor(() => assert.equal(document.querySelector('[data-naru="chat-backdrop"]'), null, 'the user turned it off'));
  act(() => { writeUserPreference('chatBackdrop', 'soft'); writeUserPreference('uiStyle', 'chat-none'); });
  await waitFor(() => assert.equal(document.documentElement.dataset.naruUi, 'chat-none'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(document.querySelector('[data-naru="chat-backdrop"]'), null, 'a theme that empties it lays nothing, even with a photo first screen');
  view.unmount();
});

test('테마 아이콘: a pack with its own icon replaces NaruLogo and favicon, and other looks restore 수묵', async () => {
  const link = document.createElement('link');
  link.rel = 'icon';
  link.type = 'image/svg+xml';
  link.href = '/favicon.svg';
  document.head.appendChild(link);
  try {
    writeUserPreference('uiStyle', 'kitty-coding');
    const view = render(<UiStyleProvider><NaruLogo /></UiStyleProvider>);
    await waitFor(() => assert.match((view.container.querySelector('img') as HTMLImageElement).getAttribute('src') ?? '', /^data:image\/png;base64,/));
    assert.match(link.getAttribute('href') ?? '', /^data:image\/png;base64,/);
    assert.equal(link.getAttribute('type'), 'image/png');

    act(() => writeUserPreference('uiStyle', 'classic'));
    await waitFor(() => assert.equal(view.container.querySelector('img')?.getAttribute('src'), '/logo-128.png'));
    assert.equal(link.getAttribute('href'), '/favicon.svg');
    assert.equal(link.getAttribute('type'), 'image/svg+xml');
    view.unmount();
  } finally {
    link.remove();
  }
});
