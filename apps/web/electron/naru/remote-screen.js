// naru desktop (docs/specs/computer-screen.md §12, §14, §15): a computer's whole screen in a
// window of its own, wrapped in naru's thin top bar, subtle border, Win/Mac keyboard mode toggle,
// Hangul auto-relay, and compact help side panel. The TailRemote viewer lives in a separate
// sandboxed WebContentsView with NO preload and its own session partition, so the conversation's
// AI and remote page stay strictly isolated.
//
// This file knows nothing of Electron globals: main.js passes BrowserWindow, WebContentsView,
// session, ipcMain, and callbacks.
import fs from 'node:fs/promises';
import path from 'node:path';

import { normalizeLanguage, tr } from './strings.js';

/** The only thing this window ever shows: a computer's viewer on the tailnet (TailRemote's port). */
export function remoteScreenUrl(value) {
  let url;
  try {
    url = new URL(String(value ?? ''));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port !== '7443' || url.username || url.password) return null;
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net$/i.test(url.hostname)) return null;
  return `${url.origin}/`;
}

/** Permissions the viewer page may ever ask for; keyboardLock is additionally gated by captureMode. */
export const REMOTE_SCREEN_PERMISSIONS = new Set(['fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-read', 'clipboard-sanitized-write']);

export function remoteScreenAllowsPermission(permission, { captureMode = false } = {}) {
  if (!REMOTE_SCREEN_PERMISSIONS.has(permission)) return false;
  if (permission === 'keyboardLock') return Boolean(captureMode);
  return true;
}

/** A window that takes most of the screen it opens on, whatever that screen's size. */
export function remoteScreenSize(workArea) {
  const width = Number(workArea?.width) || 1440;
  const height = Number(workArea?.height) || 900;
  return { width: Math.max(640, Math.round(width * 0.85)), height: Math.max(400, Math.round(height * 0.85)) };
}

/** Restores saved window bounds only if they fit visibly inside at least one current display. */
export function clampRemoteBounds(saved, workAreas = []) {
  if (!saved || typeof saved !== 'object') return null;
  const width = Math.round(Number(saved.width));
  const height = Math.round(Number(saved.height));
  const x = Math.round(Number(saved.x));
  const y = Math.round(Number(saved.y));
  if (![x, y, width, height].every(Number.isFinite)) return null;
  if (width < 640 || height < 400) return null;
  if (!Array.isArray(workAreas) || workAreas.length === 0) return { x, y, width, height };
  const visible = workAreas.some((area) => {
    const ax = Number(area?.x) || 0;
    const ay = Number(area?.y) || 0;
    const aw = Number(area?.width) || 0;
    const ah = Number(area?.height) || 0;
    const overlapX = Math.min(x + width, ax + aw) - Math.max(x, ax);
    const overlapY = Math.min(y + height, ay + ah) - Math.max(y, ay);
    return overlapX >= 200 && overlapY >= 120;
  });
  return visible ? { x, y, width, height } : null;
}

export const REMOTE_SCREEN_PARTITION = 'persist:naru-remote-screen';
export const REMOTE_BAR_HEIGHT = 36;
export const REMOTE_BANNER_HEIGHT = 30;
export const REMOTE_FS_HANDLE_HEIGHT = 6;
export const REMOTE_BORDER = 2;

/**
 * Computes the viewer WebContentsView rectangle inside the remote chrome window.
 * Keeps a 2px border on left/right/bottom in windowed mode, a 6px handle at top in fullscreen
 * when the bar is collapsed, and reserves space on the right when the guide panel is open.
 */
export function remoteScreenLayout({ width, height, fullscreen = false, barRevealed = true, bannerVisible = false, guideOpen = false }) {
  const cw = Math.max(200, Math.round(Number(width) || 0));
  const ch = Math.max(120, Math.round(Number(height) || 0));
  const border = fullscreen ? 0 : REMOTE_BORDER;
  const showBar = !fullscreen || barRevealed;
  const top = showBar
    ? REMOTE_BAR_HEIGHT + (bannerVisible ? REMOTE_BANNER_HEIGHT : 0)
    : REMOTE_FS_HANDLE_HEIGHT;
  const rightInset = guideOpen ? Math.min(340, Math.max(260, Math.floor(cw * 0.42))) : 0;
  return {
    x: border,
    y: top,
    width: Math.max(160, cw - border * 2 - rightInset),
    height: Math.max(100, ch - top - border),
  };
}

/** Normalizes an OS/platform identifier to 'mac', 'windows', or null. */
export function normalizeRemoteOs(platform) {
  const value = String(platform || '').toLowerCase();
  if (value === 'darwin' || value === 'mac' || value === 'macos') return 'mac';
  if (value === 'win32' || value === 'windows' || value === 'win') return 'windows';
  return null;
}

/** Normalizes a keyboard mode choice to 'windows', 'mac', or null. */
export function normalizeKeyboardMode(value) {
  const v = String(value || '').toLowerCase();
  if (v === 'windows' || v === 'win') return 'windows';
  if (v === 'mac' || v === 'macos' || v === 'darwin') return 'mac';
  return null;
}

/** True only when local and remote computers are a Windows <-> Mac pair. */
export function isCrossOsPair(localPlatform, remotePlatform) {
  const localOs = normalizeRemoteOs(localPlatform);
  const remoteOs = normalizeRemoteOs(remotePlatform);
  return Boolean(localOs && remoteOs && localOs !== remoteOs);
}

/** Default keyboard mode: match the computer the user is sitting at (Windows -> 'windows', Mac -> 'mac'). */
export function defaultKeyboardMode(localPlatform, remotePlatform) {
  return normalizeRemoteOs(localPlatform) || normalizeRemoteOs(remotePlatform) || 'windows';
}

/**
 * True when TailRemote's native Swap Ctrl / Cmd toggle should be enabled so that copy/paste and
 * standard modifier shortcuts match the user's chosen keyboard mode across Windows <-> Mac.
 */
export function shouldSwapCtrlCmd({ localPlatform, remotePlatform, keyboardMode }) {
  if (!isCrossOsPair(localPlatform, remotePlatform)) return false;
  const localOs = normalizeRemoteOs(localPlatform);
  const mode = normalizeKeyboardMode(keyboardMode) || defaultKeyboardMode(localPlatform, remotePlatform);
  return mode === localOs;
}

/**
 * True when Control+Space should be relayed as a remote Hangul toggle:
 * on Mac -> Windows in Mac keyboard mode, Mac users naturally press Ctrl+Space to switch input
 * language, while Windows does not map Ctrl+Space to IME toggle by default.
 */
export function shouldRelayCtrlSpaceAsHangul({ localPlatform, remotePlatform, keyboardMode }) {
  const localOs = normalizeRemoteOs(localPlatform);
  const remoteOs = normalizeRemoteOs(remotePlatform);
  const mode = normalizeKeyboardMode(keyboardMode) || defaultKeyboardMode(localPlatform, remotePlatform);
  return localOs === 'mac' && remoteOs === 'windows' && mode === 'mac';
}

/**
 * Matches naru's reserved remote-control shortcuts on Electron's before-input-event.
 * Uses physical key codes so shortcuts work identically even under Korean/CJK IMEs.
 */
export function matchRemoteShortcut(input) {
  if (!input || input.type !== 'keyDown' || input.isAutoRepeat) return null;
  const ctrlAltOnly = Boolean(input.control) && Boolean(input.alt) && !input.meta && !input.shift;
  if (!ctrlAltOnly) return null;
  const code = String(input.code || '');
  const key = String(input.key || '').toLowerCase();
  if (code === 'KeyN' || key === 'n') return 'return-naru';
  if (code === 'KeyK' || key === 'k') return 'toggle-capture';
  if (code === 'KeyH' || code === 'Slash' || key === 'h' || key === '/' || key === '?') return 'toggle-guide';
  if (code === 'Space' || key === ' ') return 'toggle-hangul';
  return null;
}

/**
 * Matches dedicated Hangul keys (always), Right Alt / Right Option (when hangulRelay is on),
 * and optionally Ctrl+Space (Mac -> Windows in Mac keyboard mode) so both Windows->Mac and
 * Mac->Windows switch input language with the familiar key.
 * Returns 'trigger' on keyDown, 'swallow' on keyUp (to prevent stray modifier up events), or null.
 */
export function matchRemoteHangulKey(input, { hangulRelay = true, ctrlSpaceAsHangul = false } = {}) {
  if (!input || input.isAutoRepeat) return null;
  const type = input.type;
  if (type !== 'keyDown' && type !== 'keyUp') return null;
  const code = String(input.code || '');
  const key = String(input.key || '');
  if (ctrlSpaceAsHangul && input.control && !input.alt && !input.meta && !input.shift && (code === 'Space' || key === ' ')) {
    return type === 'keyDown' ? 'trigger' : 'swallow';
  }
  if (input.control || input.meta || input.shift) return null;
  if (key === 'HangulMode' || code === 'Lang1') {
    return type === 'keyDown' ? 'trigger' : 'swallow';
  }
  if (hangulRelay && code === 'AltRight') {
    return type === 'keyDown' ? 'trigger' : 'swallow';
  }
  return null;
}

/** Default state for Right Alt/Option -> Hangul auto-relay (on for Korean UI, opt-in elsewhere). */
export function defaultHangulRelayForLanguage(language = 'en') {
  return normalizeLanguage(language) === 'ko';
}

/**
 * Dispatches a clean HangulMode/Lang1 key tap inside TailRemote's viewer page (without touching
 * TailRemote's own code). Releases any currently held modifiers inside TailRemote first so
 * Ctrl+Alt+Space or chorded triggers arrive as a clean unmodified Hangul toggle:
 * - TailRemote 2.5.1+ macOS host: HangulMode -> toggles macOS Korean/English input source
 * - TailRemote 2.2.0+ Windows host: Lang1 -> injects VK_HANGUL regardless of 101/106-key layout
 */
export const REMOTE_HANGUL_DISPATCH_JS = `(() => {
  const stage = document.getElementById('stage');
  const target = stage || document.activeElement || window;
  if (stage && typeof stage.focus === 'function') {
    try { stage.focus({ preventScroll: true }); } catch {}
  }
  const mods = [
    ['ControlLeft', 'Control'],
    ['ControlRight', 'Control'],
    ['AltLeft', 'Alt'],
    ['AltRight', 'Alt'],
    ['ShiftLeft', 'Shift'],
    ['ShiftRight', 'Shift'],
    ['MetaLeft', 'Meta'],
    ['MetaRight', 'Meta'],
  ];
  for (const [code, key] of mods) {
    target.dispatchEvent(new KeyboardEvent('keyup', { key, code, bubbles: true, cancelable: true }));
  }
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'HangulMode', code: 'Lang1', keyCode: 21, which: 21, bubbles: true, cancelable: true }));
  target.dispatchEvent(new KeyboardEvent('keyup', { key: 'HangulMode', code: 'Lang1', keyCode: 21, which: 21, bubbles: true, cancelable: true }));
  return true;
})()`;

/**
 * Synchronizes TailRemote 2.5+'s native Swap Ctrl / Cmd preference without modifying TailRemote
 * itself: writes localStorage (for initial boot) and silently toggles the panel's segmented
 * control (for live sessions) without flashing the dialog or stealing focus from #stage.
 */
export function buildSwapCtrlCmdSyncJs(enabled) {
  const flag = enabled ? '1' : '0';
  const idx = enabled ? 1 : 0;
  return `(() => {
    try { localStorage.setItem('tailremote.swapCtrlCmd', '${flag}'); } catch {}
    const panel = document.getElementById('panel');
    const qualityBtn = document.getElementById('qualityButton');
    if (!panel || !qualityBtn) return { stored: '${flag}', live: false };
    const wasOpen = Boolean(panel.open);
    const prevVis = panel.style.visibility;
    let live = false;
    try {
      if (!wasOpen) {
        panel.style.visibility = 'hidden';
        qualityBtn.click();
      }
      const fieldBtns = panel.querySelectorAll('details .field .segmented button');
      const target = fieldBtns && fieldBtns.length >= 2 ? fieldBtns[${idx}] : null;
      if (target) {
        if (target.getAttribute('aria-pressed') !== 'true') {
          target.click();
        }
        live = true;
      }
    } catch {} finally {
      if (!wasOpen) {
        try { if (panel.open && typeof panel.close === 'function') panel.close(); } catch {}
        panel.style.visibility = prevVis;
        const stage = document.getElementById('stage');
        if (stage && typeof stage.focus === 'function') {
          try { stage.focus({ preventScroll: true }); } catch {}
        }
      }
    }
    return { stored: '${flag}', live };
  })()`;
}

export function remoteShortcutLabels(localPlatform = process.platform) {
  if (localPlatform === 'darwin') {
    return { returnNaru: '⌃⌥N', capture: '⌃⌥K', guide: '⌃⌥H', hangul: '⌃⌥Space' };
  }
  return { returnNaru: 'Ctrl+Alt+N', capture: 'Ctrl+Alt+K', guide: 'Ctrl+Alt+H', hangul: 'Ctrl+Alt+Space' };
}

/** Builds the localized state payload sent to remote-screen-frame.html. */
export function buildRemoteFrameState({
  name,
  platform,
  captureMode,
  hangulRelay = true,
  hangulPulseSeq = 0,
  keyboardMode = null,
  fullscreen,
  barRevealed,
  bannerVisible,
  bannerKind,
  guideOpen,
  language = 'en',
  localPlatform = process.platform,
}) {
  const shortcuts = remoteShortcutLabels(localPlatform);
  const remoteOs = normalizeRemoteOs(platform);
  const localOs = normalizeRemoteOs(localPlatform);
  const crossOs = isCrossOsPair(localPlatform, platform);
  const resolvedMode = normalizeKeyboardMode(keyboardMode) || defaultKeyboardMode(localPlatform, platform);
  const swapCtrlCmd = shouldSwapCtrlCmd({ localPlatform, remotePlatform: platform, keyboardMode: resolvedMode });
  const t = (key, vars) => tr(language, key, vars);

  const keyboardSummaryKey = !crossOs
    ? null
    : localOs === 'windows' && remoteOs === 'mac'
      ? (resolvedMode === 'windows' ? 'remote.kbSummaryWinToMacAsWin' : 'remote.kbSummaryWinToMacAsMac')
      : (resolvedMode === 'mac' ? 'remote.kbSummaryMacToWinAsMac' : 'remote.kbSummaryMacToWinAsWin');
  const keyboardSummary = keyboardSummaryKey ? t(keyboardSummaryKey) : '';

  const bannerKey = bannerKind === 'capture-on'
    ? 'remote.bannerCaptureOn'
    : bannerKind === 'capture-off'
      ? 'remote.bannerCaptureOff'
      : bannerKind === 'keyboard-mode'
        ? (resolvedMode === 'windows' ? 'remote.bannerKbWindows' : 'remote.bannerKbMac')
        : bannerKind === 'fullscreen'
          ? 'remote.bannerFullscreen'
          : 'remote.bannerNormal';

  let hangulTip;
  if (crossOs && localOs === 'windows' && remoteOs === 'mac') {
    hangulTip = resolvedMode === 'windows'
      ? t('remote.tipHangulWinToMacAsWin', { key: shortcuts.hangul })
      : t('remote.tipHangulWinToMacAsMac', { key: shortcuts.hangul });
  } else if (crossOs && localOs === 'mac' && remoteOs === 'windows') {
    hangulTip = resolvedMode === 'mac'
      ? t('remote.tipHangulMacToWinAsMac', { key: shortcuts.hangul })
      : t('remote.tipHangulMacToWinAsWin', { key: shortcuts.hangul });
  } else if (remoteOs === 'windows') {
    hangulTip = t('remote.tipHangulWin', { key: shortcuts.hangul });
  } else if (remoteOs === 'mac') {
    hangulTip = t('remote.tipHangulMac', { key: shortcuts.hangul });
  } else {
    hangulTip = t('remote.tipHangulGeneric', { key: shortcuts.hangul });
  }

  let copyTip;
  if (crossOs && localOs === 'windows' && remoteOs === 'mac') {
    copyTip = resolvedMode === 'windows' ? t('remote.tipCopyWinToMacAsWin') : t('remote.tipCopyWinToMacAsMac');
  } else if (crossOs && localOs === 'mac' && remoteOs === 'windows') {
    copyTip = resolvedMode === 'mac' ? t('remote.tipCopyMacToWinAsMac') : t('remote.tipCopyMacToWinAsWin');
  } else {
    copyTip = t('remote.tipCopySame');
  }

  const typingTips = [hangulTip, copyTip, t('remote.tipFullscreen')];

  return {
    language,
    name: name || '',
    remoteOsLabel: remoteOs === 'mac' ? 'Mac' : remoteOs === 'windows' ? 'Windows' : '',
    isCrossOs: crossOs,
    keyboardMode: resolvedMode,
    swapCtrlCmd,
    keyboardSummary,
    captureMode: Boolean(captureMode),
    hangulRelay: Boolean(hangulRelay),
    hangulPulseSeq: Number(hangulPulseSeq) || 0,
    fullscreen: Boolean(fullscreen),
    barRevealed: Boolean(barRevealed),
    bannerVisible: Boolean(bannerVisible),
    bannerText: t(bannerKey, {
      name: name || '',
      summary: keyboardSummary,
      returnKey: shortcuts.returnNaru,
      captureKey: shortcuts.capture,
      guideKey: shortcuts.guide,
      hangulKey: shortcuts.hangul,
    }),
    guideOpen: Boolean(guideOpen),
    shortcuts,
    strings: {
      badgeNormal: t('remote.badgeNormal'),
      badgeCapture: t('remote.badgeCapture'),
      kbWinShort: t('remote.kbWinShort'),
      kbMacShort: t('remote.kbMacShort'),
      kbWinLabel: t('remote.kbWinLabel'),
      kbMacLabel: t('remote.kbMacLabel'),
      kbModeTitle: t('remote.kbModeTitle'),
      kbModeTooltip: t('remote.kbModeTooltip'),
      hangulBtn: t('remote.hangulBtn'),
      hangulTooltip: t('remote.hangulTooltip', { key: shortcuts.hangul }),
      hangulRelayTitle: t('remote.hangulRelayTitle'),
      hangulRelayDesc: t('remote.hangulRelayDesc'),
      captureOn: t('remote.captureOn'),
      captureOff: t('remote.captureOff'),
      captureTooltip: t('remote.captureTooltip', { key: shortcuts.capture }),
      returnNaru: t('remote.returnNaru'),
      returnTooltip: t('remote.returnTooltip', { key: shortcuts.returnNaru }),
      guideTooltip: t('remote.guideTooltip', { key: shortcuts.guide }),
      endRemote: t('remote.endRemote'),
      endTooltip: t('remote.endTooltip'),
      guideTitle: t('remote.guideTitle'),
      modeOnTitle: t('remote.modeOnTitle'),
      modeOnDesc: t('remote.modeOnDesc'),
      modeOffTitle: t('remote.modeOffTitle'),
      modeOffDesc: t('remote.modeOffDesc'),
      shortcutsHeading: t('remote.shortcutsHeading'),
      typingHeading: t('remote.typingHeading'),
    },
    shortcutItems: [
      { name: t('remote.shortcutReturnName'), key: shortcuts.returnNaru },
      { name: t('remote.shortcutCaptureName'), key: shortcuts.capture },
      { name: t('remote.shortcutHangulName'), key: shortcuts.hangul },
      { name: t('remote.shortcutGuideName'), key: shortcuts.guide },
    ],
    typingTips,
    limitNote: localOs === 'mac' ? t('remote.limitNoteMac') : t('remote.limitNoteWin'),
  };
}

/** Tiny JSON store for per-computer remote window bounds (optional in tests). */
export function createBoundsStore(filePath) {
  let cache = null;
  async function load() {
    if (cache) return cache;
    try {
      const raw = JSON.parse(await fs.readFile(filePath, 'utf8'));
      cache = raw && typeof raw === 'object' ? raw : {};
    } catch {
      cache = {};
    }
    return cache;
  }
  return {
    getSync(key) {
      return cache && typeof cache[key] === 'object' ? cache[key] : null;
    },
    async preload() {
      await load();
    },
    async save(key, bounds) {
      const map = await load();
      map[key] = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      await fs.mkdir(path.dirname(filePath), { recursive: true }).catch(() => undefined);
      await fs.writeFile(filePath, JSON.stringify(map, null, 2), 'utf8').catch(() => undefined);
    },
  };
}

/** Tiny JSON store for per-computer remote keyboard mode & Hangul relay preferences. */
export function createRemotePrefsStore(filePath) {
  let cache = null;
  async function load() {
    if (cache) return cache;
    try {
      const raw = JSON.parse(await fs.readFile(filePath, 'utf8'));
      cache = raw && typeof raw === 'object' ? raw : {};
    } catch {
      cache = {};
    }
    return cache;
  }
  return {
    getSync(key) {
      const entry = cache && typeof cache[key] === 'object' ? cache[key] : null;
      return entry ? { ...entry } : null;
    },
    async preload() {
      await load();
    },
    async save(key, patch) {
      const map = await load();
      const prev = map[key] && typeof map[key] === 'object' ? map[key] : {};
      const next = { ...prev };
      if (patch && 'keyboardMode' in patch) {
        const normalized = normalizeKeyboardMode(patch.keyboardMode);
        if (normalized) next.keyboardMode = normalized;
      }
      if (patch && typeof patch.hangulRelay === 'boolean') {
        next.hangulRelay = patch.hangulRelay;
      }
      map[key] = next;
      await fs.mkdir(path.dirname(filePath), { recursive: true }).catch(() => undefined);
      await fs.writeFile(filePath, JSON.stringify(map, null, 2), 'utf8').catch(() => undefined);
    },
  };
}

/**
 * Makes a remote screen window (main.js passes Electron's BrowserWindow, WebContentsView, session,
 * ipcMain, and paths). Outer BrowserWindow renders naru's thin top bar, subtle border, brief toast,
 * and right-side guide panel; inner WebContentsView runs TailRemote with NO preload and strict
 * origin/navigation confinement.
 */
export function remoteScreenWindowMaker({
  BrowserWindow,
  WebContentsView,
  session,
  ipcMain,
  preloadPath,
  frameHtmlPath,
  getLanguage = () => 'en',
  localPlatform = process.platform,
  savedPrefs = null,
  onPrefsChange = () => {},
  onReturnToNaru = () => {},
  onStateChange = () => {},
  onBoundsChange = () => {},
}) {
  const ses = session.fromPartition(REMOTE_SCREEN_PARTITION);
  const viewerStates = new WeakMap(); // WebContents -> handle state
  const frameControllers = new WeakMap(); // window.webContents -> controller
  let preferredHangulRelay = null; // null -> follow UI language (on for ko, off otherwise)

  const fromViewer = (address) => remoteScreenUrl(address) !== null;
  const captureFor = (contents) => Boolean(viewerStates.get(contents)?.captureMode);

  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(remoteScreenAllowsPermission(permission, { captureMode: captureFor(contents) }) && fromViewer(details?.requestingUrl || ''));
  });
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin) => (
    remoteScreenAllowsPermission(permission, { captureMode: captureFor(contents) }) && fromViewer(requestingOrigin || '')
  ));

  if (ipcMain) {
    ipcMain.removeHandler?.('naru-remote-frame:get-state');
    ipcMain.handle('naru-remote-frame:get-state', (event) => {
      const ctrl = frameControllers.get(event.sender);
      return ctrl ? ctrl.frameState() : null;
    });
    ipcMain.removeAllListeners?.('naru-remote-frame:action');
    ipcMain.on('naru-remote-frame:action', (event, action, arg) => {
      const ctrl = frameControllers.get(event.sender);
      if (!ctrl) return;
      ctrl.handleFrameAction(action, arg);
    });
  }

  return ({ key, url, title, name, platform, width, height, x, y }) => {
    const useLayered = Boolean(WebContentsView && preloadPath && frameHtmlPath);
    const windowOpts = {
      width,
      height,
      ...(Number.isFinite(x) && Number.isFinite(y) ? { x, y } : {}),
      minWidth: 640,
      minHeight: 400,
      title,
      backgroundColor: '#111317',
      autoHideMenuBar: true,
      webPreferences: useLayered
        ? { preload: preloadPath, contextIsolation: true, sandbox: true, nodeIntegration: false }
        : { session: ses, contextIsolation: true, sandbox: true, nodeIntegration: false },
    };
    const window = new BrowserWindow(windowOpts);
    window.setMenuBarVisibility(false);

    const origin = new URL(url).origin;
    const stay = (event, target) => {
      try { if (new URL(target).origin === origin) return; } catch { /* not a URL */ }
      event.preventDefault();
    };
    const lockViewerWebContents = (wc) => {
      wc.on('will-navigate', stay);
      wc.on('will-redirect', stay);
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    };

    // Keep the title naru gave the window.
    window.on('page-title-updated', (event) => event.preventDefault());

    if (!useLayered) {
      lockViewerWebContents(window.webContents);
      viewerStates.set(window.webContents, { captureMode: false });
      void window.loadURL(url).catch(() => undefined);
      return window;
    }

    const viewer = new WebContentsView({
      webPreferences: { session: ses, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    lockViewerWebContents(viewer.webContents);
    window.contentView.addChildView(viewer);

    const stored = typeof savedPrefs === 'function' ? savedPrefs(key) : null;
    const initialMode = normalizeKeyboardMode(stored?.keyboardMode) || defaultKeyboardMode(localPlatform, platform);
    const initialRelay = typeof stored?.hangulRelay === 'boolean'
      ? stored.hangulRelay
      : (preferredHangulRelay === null ? defaultHangulRelayForLanguage(getLanguage()) : preferredHangulRelay);

    const state = {
      key,
      name: name || title || 'naru',
      platform: platform || '',
      captureMode: false,
      keyboardMode: initialMode,
      hangulRelay: initialRelay,
      hangulPulseSeq: 0,
      fullscreen: false,
      barRevealed: true,
      bannerVisible: true,
      bannerKind: 'normal',
      guideOpen: false,
      focused: false,
    };
    viewerStates.set(viewer.webContents, state);

    let bannerTimer = null;
    let hideBarTimer = null;
    let boundsTimer = null;
    let swapRetryTimer = null;

    const clearTimer = (timer) => { if (timer) clearTimeout(timer); return null; };

    const layout = () => {
      if (window.isDestroyed()) return;
      const [cw, ch] = window.getContentSize();
      viewer.setBounds(remoteScreenLayout({
        width: cw,
        height: ch,
        fullscreen: state.fullscreen,
        barRevealed: state.barRevealed,
        bannerVisible: state.bannerVisible,
        guideOpen: state.guideOpen,
      }));
    };

    const frameState = () => buildRemoteFrameState({
      name: state.name,
      platform: state.platform,
      captureMode: state.captureMode,
      hangulRelay: state.hangulRelay,
      hangulPulseSeq: state.hangulPulseSeq,
      keyboardMode: state.keyboardMode,
      fullscreen: state.fullscreen,
      barRevealed: state.barRevealed,
      bannerVisible: state.bannerVisible,
      bannerKind: state.bannerKind,
      guideOpen: state.guideOpen,
      language: getLanguage(),
      localPlatform,
    });

    const pushFrame = () => {
      if (window.isDestroyed()) return;
      window.webContents.send('naru-remote-frame:state', frameState());
    };

    const syncViewerKeyboardLock = () => {
      if (window.isDestroyed() || viewer.webContents.isDestroyed()) return;
      if (!state.fullscreen) return;
      const code = state.captureMode
        ? 'navigator.keyboard?.lock?.()?.catch?.(() => {})'
        : 'navigator.keyboard?.unlock?.()';
      void viewer.webContents.executeJavaScript(code, false).catch(() => undefined);
    };

    const syncViewerSwapCtrlCmd = ({ retry = false } = {}) => {
      if (window.isDestroyed() || viewer.webContents.isDestroyed()) return;
      if (!isCrossOsPair(localPlatform, state.platform)) return;
      const swap = shouldSwapCtrlCmd({
        localPlatform,
        remotePlatform: state.platform,
        keyboardMode: state.keyboardMode,
      });
      void viewer.webContents.executeJavaScript(buildSwapCtrlCmdSyncJs(swap), false)
        .then((res) => {
          if (retry && (!res || !res.live) && !window.isDestroyed() && !viewer.webContents.isDestroyed()) {
            swapRetryTimer = clearTimer(swapRetryTimer);
            swapRetryTimer = setTimeout(() => {
              swapRetryTimer = null;
              syncViewerSwapCtrlCmd({ retry: false });
            }, 1400);
          }
        })
        .catch(() => undefined);
    };

    const showBanner = (kind, durationMs = 4200) => {
      state.bannerKind = kind;
      state.bannerVisible = true;
      bannerTimer = clearTimer(bannerTimer);
      layout();
      pushFrame();
      if (durationMs > 0) {
        bannerTimer = setTimeout(() => {
          bannerTimer = null;
          state.bannerVisible = false;
          layout();
          pushFrame();
        }, durationMs);
      }
    };

    const scheduleBarHide = (delayMs = 1500) => {
      hideBarTimer = clearTimer(hideBarTimer);
      if (!state.fullscreen) return;
      hideBarTimer = setTimeout(() => {
        hideBarTimer = null;
        if (!state.fullscreen || state.guideOpen) return;
        state.barRevealed = false;
        layout();
        pushFrame();
      }, delayMs);
    };

    const focusViewer = () => {
      if (!window.isDestroyed() && !viewer.webContents.isDestroyed()) {
        viewer.webContents.focus();
      }
    };

    const sendHangulToggle = () => {
      if (window.isDestroyed() || viewer.webContents.isDestroyed()) return;
      state.hangulPulseSeq += 1;
      pushFrame();
      void viewer.webContents.executeJavaScript(REMOTE_HANGUL_DISPATCH_JS, false).catch(() => undefined);
    };

    const setHangulRelay = (next) => {
      const value = Boolean(next);
      preferredHangulRelay = value;
      if (state.hangulRelay === value) return;
      state.hangulRelay = value;
      onPrefsChange(key, { hangulRelay: value });
      pushFrame();
    };

    const setKeyboardMode = (next, { announce = true } = {}) => {
      const normalized = normalizeKeyboardMode(next);
      if (!normalized || state.keyboardMode === normalized) return;
      state.keyboardMode = normalized;
      onPrefsChange(key, { keyboardMode: normalized });
      syncViewerSwapCtrlCmd({ retry: true });
      if (announce) showBanner('keyboard-mode', 2800);
      else pushFrame();
      onStateChange();
    };

    const setCaptureMode = (next, { announce = true } = {}) => {
      const value = Boolean(next);
      if (state.captureMode === value) return;
      state.captureMode = value;
      syncViewerKeyboardLock();
      if (announce) showBanner(value ? 'capture-on' : 'capture-off', 3600);
      else pushFrame();
      onStateChange();
    };

    const setGuideOpen = (next) => {
      const value = Boolean(next);
      if (state.guideOpen === value) return;
      state.guideOpen = value;
      if (value && state.fullscreen) {
        hideBarTimer = clearTimer(hideBarTimer);
        state.barRevealed = true;
      } else if (!value && state.fullscreen) {
        scheduleBarHide(1200);
      }
      layout();
      pushFrame();
      if (!value) focusViewer();
    };

    const handleAction = (action, arg) => {
      if (action === 'return-naru') {
        if (state.fullscreen && !window.isDestroyed()) {
          // Leave fullscreen on return so macOS Spaces / Windows fullscreen does not trap the user.
          window.setFullScreen(false);
        }
        onReturnToNaru(key);
        return;
      }
      if (action === 'toggle-capture') {
        setCaptureMode(typeof arg === 'boolean' ? arg : !state.captureMode);
        focusViewer();
        return;
      }
      if (action === 'toggle-hangul') {
        sendHangulToggle();
        focusViewer();
        return;
      }
      if (action === 'toggle-hangul-relay') {
        setHangulRelay(typeof arg === 'boolean' ? arg : !state.hangulRelay);
        return;
      }
      if (action === 'set-keyboard-mode') {
        setKeyboardMode(arg);
        focusViewer();
        return;
      }
      if (action === 'toggle-guide') {
        setGuideOpen(typeof arg === 'boolean' ? arg : !state.guideOpen);
        return;
      }
      if (action === 'dismiss-banner') {
        bannerTimer = clearTimer(bannerTimer);
        state.bannerVisible = false;
        layout();
        pushFrame();
        focusViewer();
        return;
      }
      if (action === 'bar-hover') {
        if (!state.fullscreen) return;
        if (arg) {
          hideBarTimer = clearTimer(hideBarTimer);
          if (!state.barRevealed) {
            state.barRevealed = true;
            layout();
            pushFrame();
          }
        } else {
          scheduleBarHide(1200);
        }
        return;
      }
      if (action === 'close') {
        if (!window.isDestroyed()) window.close();
      }
    };

    const onFrameInput = (event, input) => {
      const matched = matchRemoteShortcut(input);
      if (matched) {
        event.preventDefault();
        handleAction(matched);
      }
    };

    const onViewerInput = (event, input) => {
      const matched = matchRemoteShortcut(input);
      if (matched) {
        event.preventDefault();
        handleAction(matched);
        return;
      }
      const ctrlSpaceAsHangul = shouldRelayCtrlSpaceAsHangul({
        localPlatform,
        remotePlatform: state.platform,
        keyboardMode: state.keyboardMode,
      });
      const hangul = matchRemoteHangulKey(input, { hangulRelay: state.hangulRelay, ctrlSpaceAsHangul });
      if (hangul) {
        event.preventDefault();
        if (hangul === 'trigger') sendHangulToggle();
      }
    };

    const frameWc = window.webContents;
    const viewerWc = viewer.webContents;
    viewerWc.on('will-prevent-unload', (event) => event.preventDefault());
    viewerWc.on('dom-ready', () => syncViewerSwapCtrlCmd({ retry: false }));
    viewerWc.on('did-finish-load', () => syncViewerSwapCtrlCmd({ retry: true }));
    frameWc.on('before-input-event', onFrameInput);
    viewerWc.on('before-input-event', onViewerInput);

    window.on('resize', () => {
      layout();
      if (!window.isFullScreen() && !window.isMinimized()) {
        boundsTimer = clearTimer(boundsTimer);
        boundsTimer = setTimeout(() => {
          boundsTimer = null;
          if (!window.isDestroyed() && !window.isFullScreen() && !window.isMinimized()) {
            onBoundsChange(key, window.getBounds());
          }
        }, 350);
      }
    });
    window.on('move', () => {
      if (!window.isFullScreen() && !window.isMinimized()) {
        boundsTimer = clearTimer(boundsTimer);
        boundsTimer = setTimeout(() => {
          boundsTimer = null;
          if (!window.isDestroyed() && !window.isFullScreen() && !window.isMinimized()) {
            onBoundsChange(key, window.getBounds());
          }
        }, 350);
      }
    });

    const onEnterFull = () => {
      state.fullscreen = true;
      state.barRevealed = true;
      showBanner('fullscreen', 3400);
      syncViewerKeyboardLock();
      scheduleBarHide(3500);
    };
    const onLeaveFull = () => {
      state.fullscreen = false;
      state.barRevealed = true;
      hideBarTimer = clearTimer(hideBarTimer);
      layout();
      pushFrame();
    };
    window.on('enter-full-screen', onEnterFull);
    window.on('leave-full-screen', onLeaveFull);
    viewer.webContents.on('enter-html-fullscreen', onEnterFull);
    viewer.webContents.on('leave-html-fullscreen', onLeaveFull);

    window.on('focus', () => {
      state.focused = true;
      if (!state.guideOpen) focusViewer();
      onStateChange();
    });
    window.on('blur', () => {
      state.focused = false;
      onStateChange();
    });
    window.on('closed', () => {
      bannerTimer = clearTimer(bannerTimer);
      hideBarTimer = clearTimer(hideBarTimer);
      boundsTimer = clearTimer(boundsTimer);
      swapRetryTimer = clearTimer(swapRetryTimer);
      state.focused = false;
      frameControllers.delete(frameWc);
      if (!viewerWc.isDestroyed()) viewerWc.close();
    });

    const controller = {
      frameState,
      handleFrameAction: handleAction,
      getMeta: () => ({
        key: state.key,
        name: state.name,
        platform: state.platform,
        captureMode: state.captureMode,
        keyboardMode: state.keyboardMode,
        focused: state.focused,
      }),
      setCaptureMode,
      setKeyboardMode,
      setHangulRelay,
      sendHangulToggle,
      refreshLanguage: () => {
        if (preferredHangulRelay === null && typeof stored?.hangulRelay !== 'boolean') {
          state.hangulRelay = defaultHangulRelayForLanguage(getLanguage());
        }
        pushFrame();
      },
      focusViewer,
    };
    frameControllers.set(frameWc, controller);
    window.__naruRemoteController = controller;

    window.webContents.on('did-finish-load', () => {
      layout();
      pushFrame();
    });
    void window.loadFile(frameHtmlPath).catch(() => undefined);
    layout();
    void viewer.webContents.loadURL(url).catch(() => undefined);
    // Initial entry toast auto-dismisses after 4.5s.
    bannerTimer = setTimeout(() => {
      bannerTimer = null;
      state.bannerVisible = false;
      layout();
      pushFrame();
    }, 4500);

    return window;
  };
}

export class RemoteScreens {
  /**
   * @param {{
   *   createWindow: (options: { key: string, url: string, title: string, name: string, platform: string, width: number, height: number, x?: number, y?: number }) => any,
   *   workArea?: () => { width: number, height: number },
   *   workAreas?: () => Array<{ x: number, y: number, width: number, height: number }>,
   *   savedBounds?: (key: string) => { x: number, y: number, width: number, height: number } | null,
   *   onChange?: (state: { open: Array<{ key: string, name: string, platform: string, captureMode: boolean, focused: boolean }>, captureActive: boolean, anyFocused: boolean }) => void,
   * }} deps
   */
  constructor({ createWindow, workArea = () => ({ width: 1440, height: 900 }), workAreas = null, savedBounds = null, onChange = null }) {
    this.createWindow = createWindow;
    this.workArea = workArea;
    this.workAreas = workAreas;
    this.savedBounds = savedBounds;
    this.onChange = onChange;
    this.windows = new Map();
    this.meta = new Map();
    this.lastKey = null;
  }

  /** Emits the current open/focus/capture snapshot to subscribers. */
  notify() {
    if (!this.onChange) return;
    const open = this.list();
    const anyFocused = open.some((item) => item.focused);
    const captureActive = open.some((item) => item.focused && item.captureMode);
    this.onChange({ open, captureActive, anyFocused });
  }

  /** Opens that computer's screen, or brings its window back: one window per computer. */
  open({ key, url, title, name, platform } = {}) {
    const address = remoteScreenUrl(url);
    if (!address) throw new Error('not a computer screen address');
    const id = String(key || new URL(address).hostname).slice(0, 120);
    const existing = this.windows.get(id);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      this.lastKey = id;
      this.notify();
      return 'focused';
    }
    const cleanTitle = String(title || 'naru').slice(0, 120);
    const cleanName = String(name || cleanTitle.replace(/\s+[—–-]\s*(?:원격|Remote)$/i, '') || 'naru').slice(0, 120);
    const cleanPlatform = String(platform || '').slice(0, 32);
    const fallbackSize = remoteScreenSize(this.workArea());
    const restored = this.savedBounds ? clampRemoteBounds(this.savedBounds(id), this.workAreas ? this.workAreas() : []) : null;
    const window = this.createWindow({
      key: id,
      url: address,
      title: cleanTitle,
      name: cleanName,
      platform: cleanPlatform,
      ...(restored || fallbackSize),
    });
    this.windows.set(id, window);
    this.meta.set(id, { key: id, name: cleanName, platform: cleanPlatform });
    this.lastKey = id;
    window.on('focus', () => {
      if (this.windows.get(id) === window) {
        this.lastKey = id;
      }
    });
    window.on('closed', () => {
      if (this.windows.get(id) === window) {
        this.windows.delete(id);
        this.meta.delete(id);
        if (this.lastKey === id) {
          this.lastKey = Array.from(this.windows.keys()).at(-1) ?? null;
        }
        this.notify();
      }
    });
    this.notify();
    return 'opened';
  }

  /** Closes one computer's remote screen window if open. */
  close(key) {
    const id = String(key || '').slice(0, 120);
    const existing = this.windows.get(id);
    if (!existing || existing.isDestroyed()) return false;
    existing.close();
    return true;
  }

  /** Brings the most recently used open remote screen window to the front. */
  focusLast() {
    const targetId = (this.lastKey && this.windows.has(this.lastKey))
      ? this.lastKey
      : Array.from(this.windows.keys()).at(-1) ?? null;
    if (!targetId) return false;
    const win = this.windows.get(targetId);
    if (!win || win.isDestroyed()) return false;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    this.lastKey = targetId;
    this.notify();
    return true;
  }

  list() {
    const items = [];
    for (const [id, win] of this.windows.entries()) {
      if (win.isDestroyed()) continue;
      const ctrl = win.__naruRemoteController;
      if (ctrl) {
        items.push(ctrl.getMeta());
      } else {
        const base = this.meta.get(id) || { key: id, name: id, platform: '' };
        items.push({ ...base, captureMode: false, focused: Boolean(win.isFocused?.()) });
      }
    }
    return items;
  }

  isFocused() {
    return this.list().some((item) => item.focused);
  }

  isCaptureActive() {
    return this.list().some((item) => item.focused && item.captureMode);
  }

  setLanguage() {
    for (const win of this.windows.values()) {
      if (!win.isDestroyed()) win.__naruRemoteController?.refreshLanguage?.();
    }
  }

  closeAll() {
    for (const window of Array.from(this.windows.values())) {
      if (!window.isDestroyed()) window.close();
    }
    this.windows.clear();
    this.meta.clear();
    this.lastKey = null;
    this.notify();
  }
}
