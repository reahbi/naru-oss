import assert from 'node:assert/strict';

import { beforeEach, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import '@/modules/i18n';
import AppearanceSettingsTab from '@/modules/settings/tabs/AppearanceSettingsTab';
import ChatSettingsTab from '@/modules/settings/tabs/ChatSettingsTab';
import ThemeSettingsTab from '@/modules/settings/tabs/ThemeSettingsTab';
import { ChatAppearanceProvider } from '@/shared/context/ChatAppearanceContext';
import { ThemeProvider } from '@/shared/context/ThemeContext';
import { UiStyleProvider } from '@/shared/context/UiStyleContext';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import {
  DEFAULT_CHAT_APPEARANCE,
  findChatWidth,
  readChatAppearance,
  writeChatAppearance,
} from '@/shared/chatAppearance';
import { readUiStyle } from '@/shared/uiStyle';
import { readUserPreference, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

/**
 * The chat column's width and text size, which Settings > Appearance writes and
 * the document reads back as custom properties.
 *
 * What is worth guarding: a stored value the code no longer knows (an id from a
 * newer client, a font size dropped from the list) must fall back to stock
 * CloudCLI rather than leaving `max-width` or the type scale undefined, and the
 * select has to reach `<html>` — the transcript is styled from there, so a
 * change that only lands in React state would do nothing at all.
 */

vi.mock('@/shared/api', () => {
  const ok = async () => new Response('{}', {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

  return {
    // The Theme tab asks for packs, drafts and models; none here.
    authenticatedFetch: async () => new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } }),
    api: {
      user: {
        preferences: async () => new Response(JSON.stringify({ preferences: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
        savePreferences: ok,
        drafts: ok,
        saveDraft: ok,
        deleteDraft: ok,
      },
    },
  };
});

const cssVariables = () => ({
  width: document.documentElement.style.getPropertyValue('--naru-chat-width'),
  scale: document.documentElement.style.getPropertyValue('--naru-chat-font-scale'),
});

const renderAppearanceTab = () => render(
  <MemoryRouter>
  <ThemeProvider>
    <ChatAppearanceProvider>
      <UiStyleProvider>
      <UiPreferencesProvider>
        <AppearanceSettingsTab
          projectSortOrder="name"
          onProjectSortOrderChange={() => {}}
          codeEditorSettings={{
            wordWrap: false,
            showMinimap: true,
            lineNumbers: true,
            fontSize: '12',
          }}
          onCodeEditorWordWrapChange={() => {}}
          onCodeEditorShowMinimapChange={() => {}}
          onCodeEditorLineNumbersChange={() => {}}
          onCodeEditorFontSizeChange={() => {}}
        />
        {/* The chat column's width and font moved to Settings > Chat on 2026-11-13. */}
        <ChatSettingsTab />
        {/* The look moved to Settings > Theme (theming P1). */}
        <ThemeSettingsTab />
      </UiPreferencesProvider>
      </UiStyleProvider>
    </ChatAppearanceProvider>
  </ThemeProvider>
  </MemoryRouter>,
);

beforeEach(() => {
  resetUserPreferences();
  localStorage.clear();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-naru-ui');
  document.getElementById('naru-classic-fonts')?.remove();
});

test('the pair is stored as one preference and read back', () => {
  writeChatAppearance({ widthId: 'full', fontSize: 18 });

  assert.deepEqual(readUserPreference('chatAppearance', null), { widthId: 'full', fontSize: 18 });
  assert.deepEqual(readChatAppearance(), { widthId: 'full', fontSize: 18 });
});

test('a width id or font size this client does not know falls back to stock CloudCLI', () => {
  writeUserPreference('chatAppearance', { widthId: 'ultrawide', fontSize: 11 });

  assert.deepEqual(readChatAppearance(), DEFAULT_CHAT_APPEARANCE);
  assert.equal(findChatWidth('ultrawide').value, '54.25rem');
  // A read must never write: the fallback is what this client renders, not a
  // choice to push over the one a newer client made.
  assert.deepEqual(readUserPreference('chatAppearance', null), { widthId: 'ultrawide', fontSize: 11 });
});

test('the stored choice is on the document before the first paint', () => {
  writeChatAppearance({ widthId: 'wide', fontSize: 16 });

  renderAppearanceTab();

  assert.deepEqual(cssVariables(), { width: '68rem', scale: String(16 / 14) });
});

test('picking a width and a size in Settings reaches the document and the store', () => {
  renderAppearanceTab();

  assert.deepEqual(cssVariables(), { width: '54.25rem', scale: '1' });

  fireEvent.change(screen.getByLabelText('Chat width'), { target: { value: 'full' } });
  fireEvent.change(screen.getByLabelText('Chat font size'), { target: { value: '20' } });

  assert.deepEqual(cssVariables(), { width: '100%', scale: String(20 / 14) });
  assert.deepEqual(readUserPreference('chatAppearance', null), { widthId: 'full', fontSize: 20 });
});

/*
 * The look (naru's or stock CloudCLI's), which the user asked to keep
 * switchable for comparison. It lives on `<html>` as an attribute that
 * index.css keys the stock tokens off, so the select must reach the attribute;
 * and stock's Google Fonts must load only for the classic look, since the
 * default look is meant to work with no outside request at all.
 */
test('the default look is 수묵 (since 2026-11-28) and loads no outside fonts', () => {
  renderAppearanceTab();

  assert.equal(readUiStyle(), 'sumuk');
  assert.equal(document.documentElement.dataset.naruUi, 'sumuk');
  assert.equal(document.getElementById('naru-classic-fonts'), null);
});

test('picking the CloudCLI look reaches the document, the store and its fonts, and switching back keeps them', () => {
  renderAppearanceTab();

  fireEvent.click(document.querySelector('[data-theme-id="classic"]')!);

  assert.equal(document.documentElement.dataset.naruUi, 'classic');
  assert.equal(readUserPreference('uiStyle', null), 'classic');
  const link = document.getElementById('naru-classic-fonts') as HTMLLinkElement | null;
  assert.ok(link?.href.includes('Encode+Sans'));

  fireEvent.click(document.querySelector('[data-theme-id="sumuk"]')!);

  assert.equal(document.documentElement.dataset.naruUi, 'sumuk');
  assert.equal(readUserPreference('uiStyle', null), 'sumuk');
  assert.equal(document.querySelectorAll('#naru-classic-fonts').length, 1);

  // The looks left behind are in the history, newest first, and undo goes back one.
  assert.deepEqual((readUserPreference('themeHistory', []) as { id: string }[]).map((entry) => entry.id), ['classic', 'sumuk']);
  fireEvent.click(document.querySelector('[data-naru="theme-undo"]')!);
  assert.equal(readUserPreference('uiStyle', null), 'classic');
  assert.equal(document.documentElement.dataset.naruUi, 'classic');
  assert.deepEqual((readUserPreference('themeHistory', []) as { id: string }[]).map((entry) => entry.id), ['sumuk']);
});

test('picking the 수묵 look reaches the document and the store and loads no outside fonts', () => {
  writeUserPreference('uiStyle', 'warm');
  renderAppearanceTab();

  fireEvent.click(document.querySelector('[data-theme-id="sumuk"]')!);

  assert.equal(readUiStyle(), 'sumuk');
  assert.equal(document.documentElement.dataset.naruUi, 'sumuk');
  assert.equal(readUserPreference('uiStyle', null), 'sumuk');
  assert.equal(document.getElementById('naru-classic-fonts'), null);
});

test('a stored value that cannot be a look falls back to the default (수묵) without writing', () => {
  writeUserPreference('uiStyle', 'Neon Rain!');

  assert.equal(readUiStyle(), 'sumuk');
  assert.equal(readUserPreference('uiStyle', null), 'Neon Rain!');
});

test('a theme pack id is kept as the look (docs/specs/theming.md); whether this computer has it is the provider\'s call', () => {
  writeUserPreference('uiStyle', 'neon-rain');

  assert.equal(readUiStyle(), 'neon-rain');
});
