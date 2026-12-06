import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import {
  formatCombo,
  formatShortcut,
  getShortcutBindings,
  isBrowserOwnedCombo,
  isShortcutModified,
  matchesShortcut,
  pauseShortcuts,
  resetAllShortcuts,
  resetShortcut,
  setShortcut,
  shortcutProblem,
  useShortcut,
  useShortcutSettingsState,
  type ShortcutId,
} from '@/shared/shortcuts';
import { readUserPreference } from '@/shared/userSettings';

// jsdom reports no Mac, so `mod` is Ctrl throughout.
type Log = { ran: ShortcutId[]; settingsClosed: true[] };

function Harness({ ids, log, settingsOpen = false }: { ids: ShortcutId[]; log: Log; settingsOpen?: boolean }) {
  useShortcutSettingsState(settingsOpen, () => log.settingsClosed.push(true));
  return (
    <>
      {ids.map((id) => <Registration key={id} id={id} log={log} />)}
      <textarea data-testid="composer" />
      <div className="xterm"><textarea data-testid="terminal" /></div>
      <div className="cm-editor"><div data-testid="editor" contentEditable suppressContentEditableWarning /></div>
    </>
  );
}

function Registration({ id, log }: { id: ShortcutId; log: Log }) {
  useShortcut(id, () => log.ran.push(id));
  return null;
}

const setup = (ids: ShortcutId[], settingsOpen = false) => {
  const log: Log = { ran: [], settingsClosed: [] };
  const view = render(<Harness ids={ids} log={log} settingsOpen={settingsOpen} />);
  return { log, view };
};

const key = (code: string, extra: KeyboardEventInit = {}, target: Element | Window = window) =>
  fireEvent.keyDown(target, { code, ...extra });

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 200 }));
});

afterEach(() => {
  resetAllShortcuts();
  vi.restoreAllMocks();
});

test('a default key runs its handler and is consumed', () => {
  const { log } = setup(['nextFinished']);
  assert.equal(key('KeyJ', { ctrlKey: true }), false, 'consumed');
  assert.deepEqual(log.ran, ['nextFinished']);
});

test('an extra modifier is a different shortcut; other keys pass through', () => {
  const { log } = setup(['nextFinished', 'nextNeedsYou']);
  key('KeyJ', { ctrlKey: true, shiftKey: true });
  assert.deepEqual(log.ran, ['nextNeedsYou']);
  assert.equal(key('KeyJ', { ctrlKey: true, altKey: true }), true, 'left alone');
  assert.equal(key('KeyJ'), true);
  assert.equal(key('KeyJ', { ctrlKey: true, metaKey: true }), true, 'the Windows key is never ours');
  assert.equal(log.ran.length, 1);
});

test('the physical key decides, so a Korean IME changing event.key does not matter', () => {
  const { log, view } = setup(['nextFinished']);
  key('KeyJ', { ctrlKey: true, key: 'ㅓ' }, view.getByTestId('composer'));
  assert.deepEqual(log.ran, ['nextFinished']);
});

test('a key that arrives without its physical code is read from its letter', () => {
  const { log } = setup(['nextFinished']);
  fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
  assert.deepEqual(log.ran, ['nextFinished']);
});

test('nobody registered: the key is not taken', () => {
  setup(['nextFinished']);
  assert.equal(key('KeyB', { ctrlKey: true }), true);
});

test('a held key runs once, except where repeating is the point', () => {
  const { log } = setup(['nextFinished', 'nextSession']);
  assert.equal(key('KeyJ', { ctrlKey: true, repeat: true }), false, 'still consumed');
  key('ArrowDown', { altKey: true, repeat: true });
  assert.deepEqual(log.ran, ['nextSession']);
});

test('the shell keeps its own keys while the terminal has the cursor', () => {
  const { log, view } = setup(['focusComposer', 'toggleSidebar', 'nextFinished']);
  const terminal = view.getByTestId('terminal');
  assert.equal(key('KeyL', { ctrlKey: true }, terminal), true, 'Ctrl+L clears the screen there');
  assert.equal(key('KeyB', { ctrlKey: true }, terminal), true);
  key('KeyJ', { ctrlKey: true }, terminal);
  key('KeyL', { ctrlKey: true }, view.getByTestId('composer'));
  assert.deepEqual(log.ran, ['nextFinished', 'focusComposer']);
});

test('the editor keeps Alt+arrows (move a line) while it has the cursor', () => {
  const { log, view } = setup(['previousSession', 'sessionBack']);
  assert.equal(key('ArrowUp', { altKey: true }, view.getByTestId('editor')), true);
  assert.equal(key('ArrowLeft', { altKey: true }, view.getByTestId('editor')), true);
  key('ArrowUp', { altKey: true }, view.getByTestId('composer'));
  assert.deepEqual(log.ran, ['previousSession']);
});

test('"?" opens the list only when nothing is being typed', () => {
  const { log, view } = setup(['shortcutsHelp']);
  assert.equal(key('Slash', { shiftKey: true }, view.getByTestId('composer')), true);
  key('Slash', { shiftKey: true });
  assert.deepEqual(log.ran, ['shortcutsHelp']);
});

test('a dialog on top keeps the key from running, the palette key excepted', () => {
  const dialog = document.createElement('div');
  dialog.setAttribute('aria-modal', 'true');
  document.body.appendChild(dialog);
  try {
    const { log } = setup(['nextFinished', 'commandPalette']);
    assert.equal(key('KeyJ', { ctrlKey: true }), false, 'consumed all the same');
    key('KeyK', { ctrlKey: true });
    assert.deepEqual(log.ran, ['commandPalette']);
  } finally {
    dialog.remove();
  }
});

test('with Settings open: moving keys close it first, screen keys wait', () => {
  const dialog = document.createElement('div');
  dialog.setAttribute('aria-modal', 'true');
  document.body.appendChild(dialog);
  try {
    const { log } = setup(['nextFinished', 'toggleSidebar', 'openSettings'], true);
    key('KeyB', { ctrlKey: true });
    assert.deepEqual(log.ran, []);
    key('KeyJ', { ctrlKey: true });
    assert.deepEqual(log.ran, ['nextFinished']);
    assert.equal(log.settingsClosed.length, 1);
    key('Comma', { ctrlKey: true });
    assert.deepEqual(log.ran, ['nextFinished', 'openSettings']);
    assert.equal(log.settingsClosed.length, 1, 'that one decides for itself');
  } finally {
    dialog.remove();
  }
});

test('a changed key replaces the default, per platform, and can be restored', () => {
  const { log } = setup(['nextFinished']);
  setShortcut('nextFinished', { code: 'KeyE', mod: true });
  assert.equal(isShortcutModified('nextFinished'), true);
  assert.equal(formatShortcut('nextFinished'), 'Ctrl+E');
  assert.deepEqual(readUserPreference('shortcuts', null), { other: { nextFinished: { code: 'KeyE', mod: true } } });

  assert.equal(key('KeyJ', { ctrlKey: true }), true, 'the old key is free again');
  key('KeyE', { ctrlKey: true });
  assert.deepEqual(log.ran, ['nextFinished']);

  resetShortcut('nextFinished');
  assert.equal(isShortcutModified('nextFinished'), false);
  assert.deepEqual(readUserPreference('shortcuts', null), { other: {} });
  key('KeyJ', { ctrlKey: true });
  assert.equal(log.ran.length, 2);
});

test('a removed key answers to nothing, and setting the default back is not a change', () => {
  const { log } = setup(['nextFinished']);
  setShortcut('nextFinished', null);
  assert.equal(getShortcutBindings().nextFinished, null);
  assert.equal(formatShortcut('nextFinished'), '');
  assert.equal(key('KeyJ', { ctrlKey: true }), true);
  assert.deepEqual(log.ran, []);

  setShortcut('nextFinished', { code: 'KeyJ', mod: true });
  assert.equal(isShortcutModified('nextFinished'), false);
});

test('what a new key may not be', () => {
  assert.deepEqual(shortcutProblem('nextFinished', { code: 'KeyK', mod: true }), { kind: 'conflict', with: 'commandPalette' });
  assert.equal(shortcutProblem('nextFinished', { code: 'KeyJ', mod: true }), null, 'its own key is fine');
  assert.deepEqual(shortcutProblem('nextFinished', { code: 'KeyE' }), { kind: 'needs-modifier' });
  assert.deepEqual(shortcutProblem('nextFinished', { code: 'KeyE', shift: true }), { kind: 'needs-modifier' });
  assert.equal(shortcutProblem('nextFinished', { code: 'F6' }), null);
  assert.deepEqual(shortcutProblem('nextFinished', { code: 'KeyC', mod: true }), { kind: 'reserved' });
  assert.deepEqual(shortcutProblem('nextFinished', { code: 'Digit3', mod: true }), { kind: 'reserved' }, 'the desktop app switches computers with it');
  assert.equal(shortcutProblem('nextFinished', { code: 'KeyE', mod: true }), null);
  // ⌘F is the browser's find key: only find in this conversation may take it.
  assert.deepEqual(shortcutProblem('nextFinished', { code: 'KeyF', mod: true }), { kind: 'reserved' });
  assert.equal(shortcutProblem('findInChat', { code: 'KeyF', mod: true }), null);

  // A key taken off one shortcut is free for another.
  setShortcut('commandPalette', null);
  assert.equal(shortcutProblem('nextFinished', { code: 'KeyK', mod: true }), null);
});

test('recording a new key pauses every shortcut', () => {
  const { log } = setup(['nextFinished']);
  const resume = pauseShortcuts();
  assert.equal(key('KeyJ', { ctrlKey: true }), true);
  resume();
  resume();
  key('KeyJ', { ctrlKey: true });
  assert.deepEqual(log.ran, ['nextFinished']);
});

test('keys are written the Windows way off a Mac, and browser-owned keys are known', () => {
  assert.equal(formatCombo({ code: 'KeyJ', mod: true, shift: true }), 'Ctrl+Shift+J');
  assert.equal(formatCombo({ code: 'ArrowLeft', alt: true }), 'Alt+←');
  assert.equal(formatCombo({ code: 'Slash', shift: true }), '?');
  assert.equal(formatCombo({ code: 'Tab', mod: true, shift: true }), 'Ctrl+Shift+Tab');
  assert.equal(formatCombo(null), '');
  assert.equal(isBrowserOwnedCombo({ code: 'Tab', mod: true }), true);
  assert.equal(isBrowserOwnedCombo({ code: 'KeyN', mod: true }), true);
  assert.equal(isBrowserOwnedCombo({ code: 'KeyJ', mod: true }), false);
  assert.equal(matchesShortcut({ code: 'KeyJ', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, 'nextFinished'), true);
});

test('the last screen to register a shortcut is the one that runs', () => {
  const first: Log = { ran: [], settingsClosed: [] };
  const second: Log = { ran: [], settingsClosed: [] };
  const a = render(<Registration id="nextTab" log={first} />);
  const b = render(<Registration id="nextTab" log={second} />);
  key('Tab', { ctrlKey: true });
  assert.deepEqual([first.ran.length, second.ran.length], [0, 1]);
  b.unmount();
  key('Tab', { ctrlKey: true });
  assert.deepEqual([first.ran.length, second.ran.length], [1, 1]);
  a.unmount();
  assert.equal(key('Tab', { ctrlKey: true }), true);
});
