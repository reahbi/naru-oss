import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

/**
 * naru: the app's own keyboard shortcuts.
 *
 * One table of defaults, the user's changes on top (Settings > Shortcuts,
 * stored with the other preferences), and one window listener that hands a
 * pressed key to whichever screen registered for it with `useShortcut`.
 */
export type ShortcutCombo = {
  /**
   * `KeyboardEvent.code`, the physical key: a Korean IME or the Option layer
   * on a Mac changes `event.key` ("ㅓ", "∆") but not this.
   */
  code: string;
  /** Cmd on macOS, Ctrl everywhere else. */
  mod?: boolean;
  /** The Control key on macOS. Elsewhere Control is `mod`. */
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
};

export type ShortcutGroup = 'move' | 'chat' | 'screen';

type ShortcutDefinition = {
  group: ShortcutGroup;
  mac: ShortcutCombo;
  other: ShortcutCombo;
  /** Runs with a dialog on top (the palette's key also shuts the palette). */
  overDialogs?: boolean;
  /**
   * With Settings open: 'close' shuts it and runs, 'run' runs with it open.
   * Anything else waits until Settings is closed.
   */
  inSettings?: 'close' | 'run';
  /** Left to the shell while the terminal has the cursor (Ctrl+L, Ctrl+B… are the shell's own keys). */
  yieldInTerminal?: boolean;
  /** Left to the code editor while it has the cursor (Alt+↑ moves a line there, Cmd+[ indents). */
  yieldInEditor?: boolean;
  /** A held key keeps going (walking down the session list). */
  repeats?: boolean;
};

const both = (combo: ShortcutCombo) => ({ mac: combo, other: combo });

export const SHORTCUTS = {
  nextFinished: { group: 'move', ...both({ code: 'KeyJ', mod: true }), inSettings: 'close' },
  nextNeedsYou: { group: 'move', ...both({ code: 'KeyJ', mod: true, shift: true }), inSettings: 'close' },
  previousSession: { group: 'move', ...both({ code: 'ArrowUp', alt: true }), yieldInEditor: true, repeats: true },
  nextSession: { group: 'move', ...both({ code: 'ArrowDown', alt: true }), yieldInEditor: true, repeats: true },
  // The browser's own Back and Forward keys: opening a session is a history entry.
  sessionBack: { group: 'move', mac: { code: 'BracketLeft', mod: true }, other: { code: 'ArrowLeft', alt: true }, yieldInTerminal: true, yieldInEditor: true },
  sessionForward: { group: 'move', mac: { code: 'BracketRight', mod: true }, other: { code: 'ArrowRight', alt: true }, yieldInTerminal: true, yieldInEditor: true },
  goHome: { group: 'move', ...both({ code: 'KeyH', mod: true, shift: true }), inSettings: 'close' },
  newChat: { group: 'chat', ...both({ code: 'KeyO', mod: true, shift: true }), inSettings: 'close' },
  focusComposer: { group: 'chat', ...both({ code: 'KeyL', mod: true }), yieldInTerminal: true },
  voiceInput: { group: 'chat', ...both({ code: 'KeyM', alt: true }), overDialogs: true, inSettings: 'close' },
  commandPalette: { group: 'chat', ...both({ code: 'KeyK', mod: true }), overDialogs: true, inSettings: 'run' },
  // The browser's own find key: the transcript only renders what is near the
  // screen, so the browser's find misses most of a long conversation.
  findInChat: { group: 'chat', ...both({ code: 'KeyF', mod: true }), yieldInTerminal: true, yieldInEditor: true, inSettings: 'close' },
  nextTab: { group: 'screen', mac: { code: 'Tab', ctrl: true }, other: { code: 'Tab', mod: true }, repeats: true },
  previousTab: { group: 'screen', mac: { code: 'Tab', ctrl: true, shift: true }, other: { code: 'Tab', mod: true, shift: true }, repeats: true },
  toggleSidebar: { group: 'screen', ...both({ code: 'KeyB', mod: true }), yieldInTerminal: true },
  openSettings: { group: 'screen', ...both({ code: 'Comma', mod: true }), inSettings: 'run' },
  shortcutsHelp: { group: 'screen', ...both({ code: 'Slash', shift: true }), inSettings: 'run' },
} satisfies Record<string, ShortcutDefinition>;

export type ShortcutId = keyof typeof SHORTCUTS;

export const SHORTCUT_IDS = Object.keys(SHORTCUTS) as ShortcutId[];

export const SHORTCUT_GROUPS: ShortcutGroup[] = ['move', 'chat', 'screen'];

export const shortcutGroupOf = (id: ShortcutId): ShortcutGroup => SHORTCUTS[id].group;

const definitionOf = (id: ShortcutId): ShortcutDefinition => SHORTCUTS[id];

export const isMacPlatform = (): boolean =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

// ── combos ───────────────────────────────────────────────────────────────

type KeyLike = Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'> & { key?: string };

/**
 * Remote desktops and on-screen keyboards can send a key with no `code`.
 * A plain Latin letter or digit still says which key it was.
 */
const codeOf = (event: KeyLike): string => {
  if (event.code) return event.code;
  const key = event.key ?? '';
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return '';
};

const MODIFIER_CODES = /^(Meta|Control|Alt|Shift|OS)(Left|Right)?$|^(CapsLock|Fn|NumLock|ContextMenu)$/;

/** Shift, Alt… on their own: the user is still on the way to a key. */
export const isModifierKey = (event: Pick<KeyboardEvent, 'code'>): boolean => MODIFIER_CODES.test(event.code);

/** The pressed key as a combo, or null for a modifier on its own. */
export function comboFromEvent(event: KeyLike): ShortcutCombo | null {
  const code = codeOf(event);
  if (!code || isModifierKey({ code })) return null;
  const mac = isMacPlatform();
  // The Windows key belongs to Windows: a combo with it is never ours.
  if (!mac && event.metaKey) return null;
  const combo: ShortcutCombo = { code };
  if (mac ? event.metaKey : event.ctrlKey) combo.mod = true;
  if (mac && event.ctrlKey) combo.ctrl = true;
  if (event.altKey) combo.alt = true;
  if (event.shiftKey) combo.shift = true;
  return combo;
}

export const sameCombo = (a: ShortcutCombo | null, b: ShortcutCombo | null): boolean =>
  Boolean(a && b)
  && a!.code === b!.code
  && Boolean(a!.mod) === Boolean(b!.mod)
  && Boolean(a!.ctrl) === Boolean(b!.ctrl)
  && Boolean(a!.alt) === Boolean(b!.alt)
  && Boolean(a!.shift) === Boolean(b!.shift);

/** No Cmd, Ctrl or Alt: a key that also types a character. */
const isBareCombo = (combo: ShortcutCombo): boolean => !combo.mod && !combo.ctrl && !combo.alt;

const KEY_LABELS: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Enter: '↵',
  Escape: 'Esc',
  Backspace: '⌫',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};

const keyLabel = (combo: ShortcutCombo): string => {
  // "?" reads better than "Shift+/".
  if (combo.code === 'Slash' && combo.shift && isBareCombo(combo)) return '?';
  return KEY_LABELS[combo.code] ?? combo.code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
};

/** "⌘J" on a Mac, "Ctrl+J" elsewhere. */
export function formatCombo(combo: ShortcutCombo | null): string {
  if (!combo) return '';
  const key = keyLabel(combo);
  const shift = combo.shift && key !== '?';
  if (isMacPlatform()) {
    return `${combo.ctrl ? '⌃' : ''}${combo.alt ? '⌥' : ''}${shift ? '⇧' : ''}${combo.mod ? '⌘' : ''}${key}`;
  }
  return [(combo.mod || combo.ctrl) && 'Ctrl', combo.alt && 'Alt', shift && 'Shift', key].filter(Boolean).join('+');
}

// ── the user's changes ───────────────────────────────────────────────────

/**
 * Per platform, because the same account is opened from a Mac and from
 * Windows (the hub's screen in another computer's app). `null` = no key.
 */
type ShortcutOverrides = Partial<Record<'mac' | 'other', Partial<Record<ShortcutId, ShortcutCombo | null>>>>;

const platformKey = (): 'mac' | 'other' => (isMacPlatform() ? 'mac' : 'other');

const cleanCombo = (value: unknown): ShortcutCombo | null | undefined => {
  if (value === null) return null;
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.code !== 'string' || !raw.code) return undefined;
  const combo: ShortcutCombo = { code: raw.code };
  if (raw.mod === true) combo.mod = true;
  if (raw.ctrl === true) combo.ctrl = true;
  if (raw.alt === true) combo.alt = true;
  if (raw.shift === true) combo.shift = true;
  return combo;
};

type Bindings = Record<ShortcutId, ShortcutCombo | null>;

let cachedSource: unknown;
let cachedPlatform = '';
let cachedBindings: Bindings | null = null;

/** The key each shortcut answers to right now: the user's, else the default. `null` = none. */
export function getShortcutBindings(): Bindings {
  const source = readUserPreference<unknown>('shortcuts', null);
  const platform = platformKey();
  if (cachedBindings && source === cachedSource && platform === cachedPlatform) return cachedBindings;

  const stored = source && typeof source === 'object' ? (source as ShortcutOverrides)[platform] : undefined;
  const bindings = {} as Bindings;
  for (const id of SHORTCUT_IDS) {
    const override = stored && Object.prototype.hasOwnProperty.call(stored, id) ? cleanCombo(stored[id]) : undefined;
    bindings[id] = override === undefined ? definitionOf(id)[platform] : override;
  }
  cachedSource = source;
  cachedPlatform = platform;
  cachedBindings = bindings;
  return bindings;
}

export const getShortcutDefault = (id: ShortcutId): ShortcutCombo => definitionOf(id)[platformKey()];

export const isShortcutModified = (id: ShortcutId): boolean => {
  const current = getShortcutBindings()[id];
  return current === null || !sameCombo(current, getShortcutDefault(id));
};

function writeOverride(id: ShortcutId, combo: ShortcutCombo | null | undefined) {
  const source = readUserPreference<ShortcutOverrides | null>('shortcuts', null);
  const all: ShortcutOverrides = source && typeof source === 'object' ? { ...source } : {};
  const platform = platformKey();
  const mine = { ...(all[platform] ?? {}) };
  if (combo === undefined || (combo !== null && sameCombo(combo, getShortcutDefault(id)))) delete mine[id];
  else mine[id] = combo;
  all[platform] = mine;
  writeUserPreference('shortcuts', all);
}

/** `null` leaves the shortcut without a key. */
export const setShortcut = (id: ShortcutId, combo: ShortcutCombo | null) => writeOverride(id, combo);

export const resetShortcut = (id: ShortcutId) => writeOverride(id, undefined);

export function resetAllShortcuts() {
  const source = readUserPreference<ShortcutOverrides | null>('shortcuts', null);
  const all: ShortcutOverrides = source && typeof source === 'object' ? { ...source } : {};
  all[platformKey()] = {};
  writeUserPreference('shortcuts', all);
}

/** Re-renders when a shortcut changes (here, in another tab, or on another device). */
export function useShortcutBindings(): Bindings {
  return useSyncExternalStore(subscribeToUserPreferences, getShortcutBindings, getShortcutBindings);
}

/** The key to show in a hint, '' when the shortcut has none. */
export function useShortcutLabel(id: ShortcutId): string {
  return formatCombo(useShortcutBindings()[id]);
}

export const formatShortcut = (id: ShortcutId): string => formatCombo(getShortcutBindings()[id]);

/** Does this key press belong to this shortcut right now? Exact: an extra modifier is a different key. */
export function matchesShortcut(event: KeyLike, id: ShortcutId): boolean {
  return sameCombo(comboFromEvent(event), getShortcutBindings()[id]);
}

// ── what a new key may be ────────────────────────────────────────────────

export type ShortcutProblem =
  | { kind: 'needs-modifier' }
  | { kind: 'reserved' }
  | { kind: 'conflict'; with: ShortcutId };

const EDITING_KEYS = new Set(['KeyC', 'KeyV', 'KeyX', 'KeyZ', 'KeyA', 'KeyY', 'KeyF']);
// The desktop app's own menu: computers 1–9, reload, quit, close, hide, minimise.
const APP_MENU_KEYS = new Set(['KeyR', 'KeyQ', 'KeyW', 'KeyH', 'KeyM', ...Array.from({ length: 9 }, (_, index) => `Digit${index + 1}`)]);

/** Why this key cannot be given to this shortcut, or null when it can. */
export function shortcutProblem(id: ShortcutId, combo: ShortcutCombo): ShortcutProblem | null {
  const functionKey = /^F\d{1,2}$/.test(combo.code);
  if (isBareCombo(combo) && !functionKey) return { kind: 'needs-modifier' };
  if (combo.code === 'Escape' || combo.code === 'Enter' || combo.code === 'Space') return { kind: 'reserved' };
  // ⌘F is find's own key, so find may take it back.
  const ownFindKey = id === 'findInChat' && combo.code === 'KeyF';
  if (combo.mod && !combo.alt && !combo.ctrl && !combo.shift && !ownFindKey && (EDITING_KEYS.has(combo.code) || APP_MENU_KEYS.has(combo.code))) {
    return { kind: 'reserved' };
  }
  const bindings = getShortcutBindings();
  const taken = SHORTCUT_IDS.find((other) => other !== id && sameCombo(bindings[other], combo));
  return taken ? { kind: 'conflict', with: taken } : null;
}

/**
 * Keys a browser keeps for itself (new tab, new window, close tab, next tab):
 * they reach naru only in the desktop app.
 */
export function isBrowserOwnedCombo(combo: ShortcutCombo | null): boolean {
  if (!combo || combo.alt) return false;
  if (combo.code === 'Tab') return Boolean(combo.mod || combo.ctrl);
  return Boolean(combo.mod) && !combo.ctrl && (combo.code === 'KeyN' || combo.code === 'KeyT' || combo.code === 'KeyW');
}

/** Is this shortcut, on this key, left to the shell while the terminal has the cursor? */
export function shortcutYieldsToTerminal(id: ShortcutId, combo: ShortcutCombo | null): boolean {
  // Cmd is never the shell's, so a Mac's Cmd keys stay ours inside the terminal.
  return Boolean(combo) && Boolean(definitionOf(id).yieldInTerminal) && !(isMacPlatform() && combo!.mod);
}

// ── the one listener ─────────────────────────────────────────────────────

type ShortcutHandler = (event: KeyboardEvent) => void;

const handlers = new Map<ShortcutId, ShortcutHandler[]>();
let settings: { isOpen: boolean; close: () => void } = { isOpen: false, close: () => {} };
let paused = 0;
let listening = false;

const isTyping = (target: HTMLElement | null): boolean =>
  Boolean(target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)));

function onKeyDown(event: KeyboardEvent) {
  if (paused > 0 || isModifierKey(event)) return;
  const combo = comboFromEvent(event);
  if (!combo) return;
  const bindings = getShortcutBindings();
  const id = SHORTCUT_IDS.find((candidate) => sameCombo(bindings[candidate], combo));
  if (!id) return;
  const definition = definitionOf(id);

  const target = event.target instanceof HTMLElement ? event.target : null;
  if (isBareCombo(combo) && isTyping(target)) return;
  if (shortcutYieldsToTerminal(id, combo) && target?.closest('.xterm')) return;
  if (definition.yieldInEditor && target?.closest('.cm-editor')) return;

  // Nothing on screen can do this right now: the key is not ours to take.
  const handler = handlers.get(id)?.at(-1);
  if (!handler) return;

  // Ours from here on, even when it ends up doing nothing: it must not fall
  // through to the browser (Ctrl+J opens Downloads) or to the shell.
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat && !definition.repeats) return;

  // A confirmation or a viewer on top keeps the choice it is asking for.
  const dialogs = document.querySelectorAll('[aria-modal="true"]').length;
  if (dialogs > (settings.isOpen ? 1 : 0) && !definition.overDialogs) return;
  if (settings.isOpen) {
    if (definition.inSettings === 'close') settings.close();
    else if (definition.inSettings !== 'run') return;
  }
  handler(event);
}

function listen() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  // Capture phase: ahead of the terminal, the editors and the composer, which
  // is where the cursor is when the key is pressed.
  window.addEventListener('keydown', onKeyDown, true);
}

/**
 * Runs `handler` when the shortcut's key is pressed while this component is
 * mounted. The key is whatever the user set, and none at all when they
 * cleared it. Pass `enabled: false` while the component cannot act.
 */
export function useShortcut(id: ShortcutId, handler: ShortcutHandler, enabled = true) {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });

  useEffect(() => {
    if (!enabled) return undefined;
    listen();
    const entry: ShortcutHandler = (event) => latest.current(event);
    handlers.set(id, [...(handlers.get(id) ?? []), entry]);
    return () => {
      handlers.set(id, (handlers.get(id) ?? []).filter((candidate) => candidate !== entry));
    };
  }, [id, enabled]);
}

/** Tells the listener whether Settings is on top, and how to shut it on the way somewhere. */
export function useShortcutSettingsState(isOpen: boolean, close: () => void) {
  const latestClose = useRef(close);
  useLayoutEffect(() => {
    latestClose.current = close;
  });
  useEffect(() => {
    settings = { isOpen, close: () => latestClose.current() };
    return () => {
      settings = { isOpen: false, close: () => {} };
    };
  }, [isOpen]);
}

/** Shuts Settings when it is open; false when there was nothing to shut. */
export function closeSettingsIfOpen(): boolean {
  if (!settings.isOpen) return false;
  settings.close();
  return true;
}

/** While a new key is being recorded, no shortcut runs. Returns the resume function. */
export function pauseShortcuts(): () => void {
  paused += 1;
  let resumed = false;
  return () => {
    if (resumed) return;
    resumed = true;
    paused -= 1;
  };
}
