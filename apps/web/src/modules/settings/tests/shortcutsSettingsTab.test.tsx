import assert from 'node:assert/strict';

import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { getShortcutBindings, resetAllShortcuts, useShortcut } from '@/shared/shortcuts';
import ShortcutsSettingsTab from '@/modules/settings/tabs/naru/ShortcutsSettingsTab';

// jsdom reports no Mac, so keys read "Ctrl+J".
const rowOf = (id: string) => document.querySelector(`[data-naru-shortcut="${id}"]`) as HTMLElement;
const keyOf = (id: string) => rowOf(id).querySelector('[data-naru="shortcut-key"]') as HTMLButtonElement;
const press = (code: string, extra: KeyboardEventInit = {}) => fireEvent.keyDown(window, { code, ...extra });

beforeEach(async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 200 }));
  await i18n.changeLanguage('ko');
});

afterEach(() => {
  resetAllShortcuts();
  vi.restoreAllMocks();
});

test('every shortcut is listed with its key, in Korean, plus the fixed ones', () => {
  render(<ShortcutsSettingsTab />);
  assert.equal(document.querySelectorAll('[data-naru-shortcut]').length, 17);
  assert.equal(keyOf('findInChat').textContent, 'Ctrl+F');
  assert.ok(within(rowOf('findInChat')).getByText('이 대화에서 찾기'));
  assert.equal(keyOf('voiceInput').textContent, 'Alt+M');
  assert.ok(within(rowOf('voiceInput')).getByText('음성 입력 시작·중지'));
  assert.equal(keyOf('nextFinished').textContent, 'Ctrl+J');
  assert.equal(keyOf('sessionBack').textContent, 'Alt+←');
  assert.equal(keyOf('shortcutsHelp').textContent, '?');
  assert.ok(within(rowOf('nextFinished')).getByText('다음 완료 세션 열기'));
  assert.ok(within(rowOf('nextTab')).getByText(/브라우저에서는 브라우저가 이 키를/));
  assert.ok(within(rowOf('focusComposer')).getByText(/터미널이 이 키를/));
  assert.equal(document.querySelectorAll('[data-naru-shortcut-fixed]').length, 6);
  const quickVoice = document.querySelector('[data-naru-shortcut-fixed="quickVoiceAsk"]') as HTMLElement;
  assert.ok(within(quickVoice).getByText('어느 앱에서든 말로 빠른 입력'));
  assert.ok(within(quickVoice).getByText('Alt+Shift+Space'));
  const finishedWheel = document.querySelector('[data-naru-shortcut-fixed="finishedWheel"]') as HTMLElement;
  assert.ok(within(finishedWheel).getByText('최근에 끝난 세션 순으로'));
  assert.ok(within(finishedWheel).getByText('Alt + 마우스 휠'));
  assert.ok(within(document.querySelector('[data-naru-shortcut-fixed="wheel"]') as HTMLElement).getByText('Ctrl + 마우스 휠'));
  assert.equal(screen.queryByText('모두 기본값으로'), null, 'nothing changed yet');
});

test('click the key, press a new one: saved, marked as changed, and no shortcut ran meanwhile', () => {
  const ran: string[] = [];
  function Listener() {
    useShortcut('commandPalette', () => ran.push('palette'));
    return null;
  }
  render(<><Listener /><ShortcutsSettingsTab /></>);
  fireEvent.click(keyOf('nextFinished'));
  assert.ok(within(rowOf('nextFinished')).getByText('새 키를 누르세요'));

  // A modifier on its own is still on the way to a key.
  press('ControlLeft', { ctrlKey: true });
  assert.ok(within(rowOf('nextFinished')).getByText('새 키를 누르세요'));

  // A key another shortcut has is refused, by name, and that shortcut does not run.
  press('KeyK', { ctrlKey: true });
  assert.ok(within(rowOf('nextFinished')).getByText('Ctrl+K는 "검색·빠른 전환"에서 이미 씁니다.'));
  assert.deepEqual(ran, []);

  press('KeyE', { ctrlKey: true });
  assert.equal(keyOf('nextFinished').textContent, 'Ctrl+E');
  assert.deepEqual(getShortcutBindings().nextFinished, { code: 'KeyE', mod: true });
  assert.ok(within(rowOf('nextFinished')).getByText('바꿈'));
  assert.equal(document.querySelector('[data-naru="shortcut-error"]'), null);
  assert.ok(screen.getByText('모두 기본값으로'));
});

test('a bare letter and a copy-paste key are refused; Escape cancels', () => {
  render(<ShortcutsSettingsTab />);
  fireEvent.click(keyOf('goHome'));
  press('KeyE');
  assert.ok(within(rowOf('goHome')).getByText('Ctrl · Alt 중 하나와 함께 눌러 주세요.'));
  press('KeyC', { ctrlKey: true });
  assert.ok(within(rowOf('goHome')).getByText(/Ctrl\+C는 복사·붙여넣기나 앱 메뉴가 쓰는 키/));
  press('Escape');
  assert.equal(keyOf('goHome').textContent, 'Ctrl+Shift+H');
  assert.equal(document.querySelector('[data-naru="shortcut-error"]'), null);
});

test('remove a key, restore it, and restore everything', () => {
  render(<ShortcutsSettingsTab />);
  fireEvent.click(rowOf('toggleSidebar').querySelector('[data-naru="shortcut-clear"]') as HTMLElement);
  assert.equal(keyOf('toggleSidebar').textContent, '없음');
  assert.equal(getShortcutBindings().toggleSidebar, null);

  fireEvent.click(rowOf('toggleSidebar').querySelector('[data-naru="shortcut-reset"]') as HTMLElement);
  assert.equal(keyOf('toggleSidebar').textContent, 'Ctrl+B');

  fireEvent.click(keyOf('newChat'));
  press('KeyY', { ctrlKey: true, altKey: true });
  assert.equal(keyOf('newChat').textContent, 'Ctrl+Alt+Y');
  fireEvent.click(screen.getByText('모두 기본값으로'));
  assert.equal(keyOf('newChat').textContent, 'Ctrl+Shift+O');
  assert.equal(screen.queryByText('모두 기본값으로'), null);
});
