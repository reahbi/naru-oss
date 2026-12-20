'use strict';
// naru deck plugin (M15, docs/specs/deck.md · docs/specs/deck-universal.md):
// Universal Stream Deck / Mirabox / OpenDeck plugin. Raw plugin protocol, no SDK:
// the host starts us with -port -pluginUUID -registerEvent -info.
// naru side: the desktop app's 127.0.0.1 link, found through its deck.json.

const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const { DeckModel } = require('./model');
const { lookOf, renderKey, renderBackKey, renderHomeKey, renderUsageKey, renderSideKey, renderWindowKey, renderStrip, renderVirtualStripKey, renderInfobar, renderOverlayKey, titleLines } = require('./render');
const { resolveDeviceGeometry, profileForDevice, isOpenDeckHost, seatIndexMap } = require('./devices');
const { resolveSummaryMode, splitVirtualStripCoords, overlayPlan } = require('./summary');
const { createDrawScheduler } = require('./scheduler');
const { createFront, desktopCommand } = require('./front');
const { createHelper } = require('./helper');
const { createWatcher, programName } = require('./windows');
const { createVolume } = require('./volume');
const { createBrightness } = require('./bright');
const { readActiveTheme } = require('./theme-state');
const { setAppRoot } = require('./glyphs');

const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[String(process.argv[i]).replace(/^-/, '')] = process.argv[i + 1];

let hostInfo = {};
try { hostInfo = args.info ? JSON.parse(args.info) : {}; } catch { hostInfo = {}; }
const OPENDECK = isOpenDeckHost(args.pluginUUID, hostInfo);

const LOG = path.join(__dirname, '..', 'logs', 'deck.log');
function log(...parts) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 512 * 1024) fs.renameSync(LOG, `${LOG}.1`);
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`);
  } catch { /* logging must never break the deck */ }
}

function deckFile() {
  if (process.env.NARU_DECK_FILE) return process.env.NARU_DECK_FILE;
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'naru-desktop', 'deck.json');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'naru-desktop', 'deck.json');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'naru-desktop', 'deck.json');
}

// ── Elgato / OpenDeck side ──────────────────────────────────────────────
const elgato = new WebSocket(`ws://127.0.0.1:${args.port}`);
const SIDE_ACTIONS = { 'com.naru.deck.sidetop': 'top', 'com.naru.deck.sidebottom': 'bottom' };
const APP = 'com.naru.deck.app';
const DESKTOP = 'com.naru.deck.desktop';
const WINDOW = 'com.naru.deck.window';
const BACK = 'com.naru.deck.back';
const HOME = 'com.naru.deck.home';
const USAGE = 'com.naru.deck.usage';
const INFOBAR = 'com.naru.deck.infobar';
const VOLUME_KNOB = 1;

const deviceStates = new Map(); // deviceId -> DeviceState
const contextDevice = new Map(); // context -> deviceId
const scheduler = createDrawScheduler();

// Shared host helpers
const helper = process.platform === 'win32' ? createHelper() : null;
const front = createFront({ log, helper });
const desktop = createFront({ log, commandOf: desktopCommand, helper });
const naruFront = createFront({ log, helper });
let naruFrontAt = 0;
const raiseNaru = () => {
  if (process.platform !== 'win32' || Date.now() - naruFrontAt < 3000) return;
  naruFrontAt = Date.now();
  naruFront({}, { onlyFront: true, target: 'naru' });
};

let volumeTurnAt = 0;
const volumeTurning = () => Date.now() - volumeTurnAt < 400;
const volume = createVolume({
  log,
  onChange: (s) => {
    for (const state of deviceStates.values()) {
      if (state.model.overlay?.kind === 'volume' && !volumeTurning()) {
        state.model.showOverlay('volume', s.level, s.muted, VOLUME_KNOB);
        drawDevice(state);
      }
    }
  },
});
const bright = createBrightness({ log });

const watcher = createWatcher({ onChange: (name, running) => { log('window', name, running ? 'open' : 'closed'); drawAll(); } });
const watchWindows = () => {
  const procs = [];
  for (const state of deviceStates.values()) {
    for (const s of state.windowKeys.values()) procs.push(s.process);
  }
  watcher.set(procs);
};

const sendElgato = (event, context, payload) => { if (elgato.readyState === 1) elgato.send(JSON.stringify({ event, context, payload })); };

/** No profile = back to the previous profile (the user's own screen). */
const switchProfile = (deviceId, profile) => {
  if (!deviceId || elgato.readyState !== 1) return;
  if (OPENDECK) {
    // D0-1: OpenDeck restricts switchToProfile to built-in starterpack actions.
    log('switch profile skipped (OpenDeck uses starterpack)', deviceId, profile || '(previous)');
    return;
  }
  elgato.send(JSON.stringify({ event: 'switchToProfile', context: args.pluginUUID, device: deviceId, payload: profile ? { profile, page: 0 } : {} }));
  log('switch profile', deviceId, profile || '(previous)');
};

// ── naru side & shared state ────────────────────────────────────────────
let naru = null;
let naruTimer = null;
let lastNaruState = null;
let lastKnownLang = null;
let activeTheme = readActiveTheme();
const toNaru = (message) => { if (naru?.readyState === 1) naru.send(JSON.stringify(message)); };
const ids = (row) => ({ computerId: row.computerId ?? null, sessionId: row.sessionId });

const keyRenderPx = (geometry) => Math.max(144, Number(geometry?.grid?.keyPx) || 112);

function createDeviceState(deviceId, info = null) {
  const geometry = resolveDeviceGeometry(info);
  const density = geometry.density || 'standard';
  const summaryMode = resolveSummaryMode(geometry, lastNaruState?.settings);
  let state;
  const model = new DeckModel({
    onOpen: (row) => { log('open', deviceId, row.computerId, row.sessionId); toNaru({ type: 'open', ...ids(row) }); raiseNaru(); },
    onSelect: (row, fromSide) => {
      const mode = state ? resolveSummaryMode(state.geometry, model.settings) : summaryMode;
      const toast = Boolean(row && model.settings.pcToastOnPick && (mode === 'full-overlay' || mode === 'infobar-overlay'));
      toNaru(row ? { type: 'select', ...ids(row), fromSide, ...(toast ? { toast: true } : {}) } : { type: 'select' });
    },
    onHide: (row) => { log('hide', deviceId, row.computerId, row.sessionId); toNaru({ type: 'hide', ...ids(row) }); },
    onArchive: (row) => { log('archive', deviceId, row.computerId, row.sessionId); toNaru({ type: 'archive', ...ids(row) }); },
    linesOf: (row) => titleLines(row, lookOf(model.lookSettings(), undefined, model.theme ? null : activeTheme), { density: state.geometry.density }).length,
    visibleLinesOf: (row) => (state.geometry.density === 'compact' ? 2 : (row?.projectName ? 2 : 3)),
    allowFlow: geometry.transport !== 'page-batch',
    visibleTitleLines: density === 'compact' ? 2 : 3,
    summaryMode,
  });
  if (lastKnownLang) model.lang = lastKnownLang;
  if (lastNaruState) model.update(lastNaruState);

  state = {
    id: deviceId,
    geometry,
    model,
    allSeatCoords: new Map(), // context -> { col, row } (every mounted seat key)
    seatIndex: new Map(), // context -> 0..seatCount-1 (active session seats)
    virtualStrip: [], // [{ context, col, row }] (bottom-row virtual strip keys in Mode B)
    virtualStripIndex: new Map(), // context -> 0..N-1
    backCoords: new Map(), // context -> { col, row }
    overlaySlots: new Map(), // context -> overlay role while Mode C/D overlay is active
    homes: new Set(),
    backs: new Set(),
    usageKeys: new Set(),
    infobars: new Set(),
    sideKeys: new Map(), // context -> 'top' | 'bottom'
    appKeys: new Map(), // context -> settings
    windowKeys: new Map(), // context -> settings
    dials: new Map(), // context -> column
    dialScreen: new Map(), // context -> 'main' | 'naru'
    lastImage: new Map(), // context -> last sent image
  };
  deviceStates.set(deviceId, state);
  return state;
}

function applyGeometry(state, info) {
  if (!info) return;
  const next = resolveDeviceGeometry(info);
  const changed = next.id !== state.geometry.id || next.density !== state.geometry.density || next.transport !== state.geometry.transport;
  state.geometry = next;
  state.model.allowFlow = next.transport !== 'page-batch';
  state.model.visibleTitleLines = next.density === 'compact' ? 2 : 3;
  recomputeSeats(state);
  if (changed) {
    state.lastImage.clear();
    log('device geometry', state.id, next.id, `${next.grid.cols}x${next.grid.rows}`, next.density);
  }
}

/**
 * Resolves the DeviceState for an incoming Elgato/OpenDeck event.
 * Keeps single-device / legacy events (where `m.device` may be omitted on early willAppear)
 * cleanly attached to the same device, while isolating multiple real device IDs.
 */
function ensureDevice(m) {
  if (m.context && contextDevice.has(m.context)) {
    const existingId = contextDevice.get(m.context);
    if (deviceStates.has(existingId)) {
      const existing = deviceStates.get(existingId);
      // Promote legacy 'default' bucket to the first real deviceId if seen.
      if (existingId === 'default' && m.device && !deviceStates.has(m.device)) {
        migrateDefaultDevice(m.device);
        return deviceStates.get(m.device);
      }
      return existing;
    }
  }
  if (m.device) {
    if (!deviceStates.has(m.device) && deviceStates.has('default') && deviceStates.size === 1) {
      migrateDefaultDevice(m.device);
    }
    return deviceStates.get(m.device) || createDeviceState(m.device);
  }
  if (deviceStates.size === 1) return [...deviceStates.values()][0];
  return deviceStates.get('default') || createDeviceState('default');
}

function migrateDefaultDevice(newId) {
  const def = deviceStates.get('default');
  if (!def) return;
  deviceStates.delete('default');
  def.id = newId;
  deviceStates.set(newId, def);
  for (const [ctx, did] of contextDevice) {
    if (did === 'default') contextDevice.set(ctx, newId);
  }
}

function recomputeSeats(state) {
  const mode = resolveSummaryMode(state.geometry, state.model.settings);
  state.model.setSummaryMode(mode);
  const { seatCoords, virtualStrip } = splitVirtualStripCoords(state.allSeatCoords, state.geometry, mode);
  state.seatIndex = seatIndexMap(seatCoords);
  state.virtualStrip = virtualStrip;
  state.virtualStripIndex = new Map(virtualStrip.map((v, i) => [v.context, i]));
  if (seatCoords.size > 0) {
    state.model.setSeatCount(seatCoords.size);
  }
}

// Seed devices advertised at startup in -info.
if (Array.isArray(hostInfo.devices)) {
  for (const dev of hostInfo.devices) {
    if (!dev?.id) continue;
    createDeviceState(dev.id, dev);
  }
}

function refreshTheme() {
  const next = readActiveTheme();
  const prevKey = activeTheme ? `${activeTheme.id}:${activeTheme.dark ? 1 : 0}` : '';
  const nextKey = next ? `${next.id}:${next.dark ? 1 : 0}` : '';
  if (prevKey !== nextKey) {
    activeTheme = next;
    log('theme changed', nextKey || 'default');
    for (const state of deviceStates.values()) state.lastImage.clear();
    drawAll();
  }
}

function connectNaru() {
  clearTimeout(naruTimer);
  let info;
  try { info = JSON.parse(fs.readFileSync(deckFile(), 'utf8')); } catch { info = null; }
  if (!info?.port || !info?.token) { scheduleNaru(); return; }
  if (typeof info.lang === 'string' && info.lang) {
    lastKnownLang = info.lang;
    for (const state of deviceStates.values()) state.model.lang = info.lang;
  }
  if (typeof info.appRoot === 'string' && info.appRoot) setAppRoot(info.appRoot);
  const ws = new WebSocket(`ws://127.0.0.1:${info.port}/deck?token=${info.token}`);
  naru = ws;
  ws.on('open', () => log('naru connected', info.port));
  let lastServerThemeKey = '';
  ws.on('message', (raw) => {
    let message;
    try { message = JSON.parse(String(raw)); } catch { return; }
    if (message.type === 'state') {
      lastNaruState = message;
      let sampleTheme = null;
      for (const state of deviceStates.values()) {
        state.model.update(message);
        recomputeSeats(state);
        if (!sampleTheme && state.model.theme) sampleTheme = state.model.theme;
      }
      const t = sampleTheme || message.theme || null;
      const nextThemeKey = t ? `${t.id}:${t.first}:${t.light?.bg || ''}:${t.art?.home?.length || 0}:${t.art?.strip?.[0]?.length || 0}` : '';
      if (nextThemeKey !== lastServerThemeKey) {
        lastServerThemeKey = nextThemeKey;
        log('server theme', t?.id || 'none', t?.art ? 'with-art' : 'palette-only');
        for (const state of deviceStates.values()) state.lastImage.clear();
      }
      drawAll();
    }
    // 'next' is the top side key's press from older desktop apps (DeckBridge side keys).
    if (message.type === 'next' || message.type === 'side') {
      const slot = message.type === 'next' ? 'top' : (message.key === 'bottom' ? 'bottom' : 'top');
      for (const state of deviceStates.values()) {
        state.model.side(slot);
        drawDevice(state);
      }
    }
  });
  ws.on('close', () => {
    if (naru === ws) {
      naru = null;
      lastNaruState = { ...(lastNaruState || {}), online: false };
      for (const state of deviceStates.values()) state.model.update({ online: false });
      drawAll();
      scheduleNaru();
    }
  });
  ws.on('error', () => { /* close follows */ });
}
function scheduleNaru() { clearTimeout(naruTimer); naruTimer = setTimeout(connectNaru, 3000); }

// ── drawing ─────────────────────────────────────────────────────────────
function renderDeviceNow(state) {
  const { model, geometry, lastImage } = state;
  const view = model.view();
  const look = lookOf(model.lookSettings(), undefined, model.theme ? null : activeTheme);
  const density = geometry.density || 'standard';
  const keyPx = keyRenderPx(geometry);
  const now = Date.now();
  const summaryMode = resolveSummaryMode(geometry, model.settings);

  // Mode C detail / Mode D full-screen overlay covers the device's naru keypad keys temporarily.
  state.overlaySlots.clear();
  const overlayCoords = new Map([...state.allSeatCoords, ...state.backCoords]);
  const overlay = overlayCoords.size >= 4
    ? overlayPlan(view.strip, { summaryMode, slotCount: overlayCoords.size, userPicked: Boolean(model.selected) })
    : { active: false, slots: [] };

  if (overlay.active) {
    const ordered = seatIndexMap(overlayCoords);
    for (const [context, idx] of ordered) {
      const slot = overlay.slots[idx] || { role: 'blank', row: overlay.row };
      state.overlaySlots.set(context, slot.role);
      const image = renderOverlayKey(slot, { look, density, keyPx, now });
      if (lastImage.get(context) === image) continue;
      lastImage.set(context, image);
      sendElgato('setImage', context, { image, target: 0 });
    }
  } else {
    for (const [context, index] of state.seatIndex) {
      const item = view.keys[index] || { index };
      const image = renderKey(item.row || null, {
        look, now, index, density, keyPx,
        selected: item.selected, dimmed: item.dimmed, fresh: item.fresh, more: item.more, offline: item.offline, titleOffset: item.titleOffset,
      });
      if (lastImage.get(context) === image) continue;
      lastImage.set(context, image);
      sendElgato('setImage', context, { image, target: 0 });
    }

    for (const context of state.backs) {
      const image = renderBackKey({ look, density, keyPx });
      if (lastImage.get(context) === image) continue;
      lastImage.set(context, image);
      sendElgato('setImage', context, { image, target: 0 });
    }

    // Mode B: bottom-row virtual summary strip (bezel-safe word wrap & mosaic)
    if (state.virtualStrip.length > 0) {
      const totalCols = state.virtualStrip.length;
      const bezelGapRatio = geometry.grid?.bezelGapRatio ?? 0.18;
      state.virtualStrip.forEach((v, idx) => {
        const image = renderVirtualStripKey(idx, totalCols, view.strip, {
          look, now, density, keyPx, bezelGapRatio, idleStrip: model.settings.idleStrip || 'landscape',
        });
        if (lastImage.get(v.context) === image) return;
        lastImage.set(v.context, image);
        sendElgato('setImage', v.context, { image, target: 0 });
      });
    }
  }

  const pick = model.selected ? { picked: Boolean(model.byKey(model.selected.key)), fromSide: model.selected.fromSide } : { picked: false };
  for (const [context, slot] of state.sideKeys) {
    const image = renderSideKey(slot, { look, density, keyPx, counts: model.counts(), usage: model.usageList(), usagePage: model.usagePage, ...pick });
    if (lastImage.get(context) === image) continue;
    lastImage.set(context, image);
    sendElgato('setImage', context, { image, target: 0 });
  }

  for (const context of state.usageKeys) {
    const image = renderUsageKey(model.usageList(), { look, density, keyPx, usagePage: model.usagePage });
    if (lastImage.get(context) === image) continue;
    lastImage.set(context, image);
    sendElgato('setImage', context, { image, target: 0 });
  }

  for (const [context, settings] of state.windowKeys) {
    // 2-Zone Boundary Rule (deck-universal §3.1): PC window keys never adopt naru's active theme.
    const image = renderWindowKey(settings, watcher.running(settings.process), { keyPx });
    if (lastImage.get(context) === image) continue;
    lastImage.set(context, image);
    sendElgato('setImage', context, { image, target: 0 });
  }

  for (const context of state.homes) {
    const image = renderHomeKey(model.counts(), { look, density, keyPx, offline: !model.online });
    if (lastImage.get(context) === image) continue;
    lastImage.set(context, image);
    sendElgato('setImage', context, { image, target: 0 });
  }

  // Mode C: Stream Deck Neo 232x50 info bar
  for (const context of state.infobars) {
    const image = renderInfobar(view.strip, { look, now });
    if (lastImage.get(context) === image) continue;
    lastImage.set(context, image);
    sendElgato('setImage', context, { image, target: 0 });
  }

  if (state.dials.size > 0) {
    const slices = renderStrip(view.strip, { look, now, idleStrip: model.settings.idleStrip || 'landscape', joined: model.settings.stripJoined !== false, overlay: view.overlay });
    for (const [context, column] of state.dials) {
      const image = slices[column];
      if (!image || lastImage.get(context) === image) continue;
      lastImage.set(context, image);
      sendElgato('setFeedback', context, { canvas: image });
    }
  }
}

function drawDevice(state, { immediate = false } = {}) {
  if (!state) return;
  if (immediate) scheduler.flushNow(state.id, () => renderDeviceNow(state));
  else scheduler.schedule(state.id, state.geometry.transport, () => renderDeviceNow(state));
}

function drawAll({ immediate = false } = {}) {
  for (const state of deviceStates.values()) drawDevice(state, { immediate });
}

elgato.on('open', () => {
  elgato.send(JSON.stringify({ event: args.registerEvent, uuid: args.pluginUUID }));
  log('registered', OPENDECK ? 'OpenDeck' : 'Elgato', `devices=${deviceStates.size}`);
  connectNaru();
  volume.refresh();
  bright.refresh();
});

elgato.on('message', (raw) => {
  let m;
  try { m = JSON.parse(String(raw)); } catch { return; }
  const p = m.payload || {};
  const c = p.coordinates || { column: 0, row: 0 };

  if (m.event === 'deviceDidConnect') {
    if (!m.device) return;
    const state = deviceStates.get(m.device) || createDeviceState(m.device, m.deviceInfo);
    applyGeometry(state, m.deviceInfo);
    drawDevice(state);
    return;
  }
  if (m.event === 'deviceDidDisconnect') {
    if (m.device && deviceStates.has(m.device)) {
      scheduler.cancel(m.device);
      log('device disconnected', m.device);
    }
    return;
  }

  const state = ensureDevice(m);

  switch (m.event) {
    case 'willAppear':
      if (m.context) contextDevice.set(m.context, state.id);
      if (m.action === APP) { state.appKeys.set(m.context, p.settings || {}); break; }
      if (m.action === DESKTOP) break; // the user's own image stays
      if (m.action === WINDOW) { state.windowKeys.set(m.context, p.settings || {}); state.lastImage.delete(m.context); watchWindows(); drawDevice(state); break; }
      if (m.action === HOME) state.homes.add(m.context);
      else if (m.action === BACK) { state.backs.add(m.context); state.backCoords.set(m.context, { col: c.column, row: c.row }); }
      else if (m.action === USAGE) state.usageKeys.add(m.context);
      else if (m.action === INFOBAR || p.controller === 'Neo') state.infobars.add(m.context);
      else if (SIDE_ACTIONS[m.action]) state.sideKeys.set(m.context, SIDE_ACTIONS[m.action]);
      else if (p.controller === 'Encoder') { state.dials.set(m.context, c.column); state.dialScreen.set(m.context, p.settings?.screen === 'main' ? 'main' : 'naru'); }
      else {
        state.allSeatCoords.set(m.context, { col: c.column, row: c.row });
        recomputeSeats(state);
      }
      state.lastImage.delete(m.context);
      drawDevice(state);
      break;
    case 'willDisappear':
      if (state.windowKeys.delete(m.context)) watchWindows();
      state.appKeys.delete(m.context);
      if (state.allSeatCoords.delete(m.context)) recomputeSeats(state);
      state.dials.delete(m.context);
      state.dialScreen.delete(m.context);
      state.homes.delete(m.context);
      state.backs.delete(m.context);
      state.backCoords.delete(m.context);
      state.overlaySlots.delete(m.context);
      state.usageKeys.delete(m.context);
      state.infobars.delete(m.context);
      state.sideKeys.delete(m.context);
      state.lastImage.delete(m.context);
      contextDevice.delete(m.context);
      break;
    case 'didReceiveSettings':
      if (state.appKeys.has(m.context)) state.appKeys.set(m.context, p.settings || {});
      if (state.windowKeys.has(m.context)) { state.windowKeys.set(m.context, p.settings || {}); state.lastImage.delete(m.context); watchWindows(); drawDevice(state); }
      break;
    case 'keyDown':
      if (m.action === APP) { front(p.settings || state.appKeys.get(m.context)); break; }
      if (m.action === DESKTOP) { desktop({}); break; }
      if (m.action === WINDOW) {
        const settings = p.settings || state.windowKeys.get(m.context) || {};
        if (watcher.running(settings.process)) front(settings, { onlyFront: true, target: programName(settings.process) });
        break;
      }
      if (state.overlaySlots.has(m.context)) {
        state.model.overlayKeyDown(state.overlaySlots.get(m.context));
        drawDevice(state);
        break;
      }
      if (state.virtualStripIndex.has(m.context)) {
        state.model.tap(state.virtualStripIndex.get(m.context));
        drawDevice(state);
        break;
      }
      if (m.action === HOME) { switchProfile(m.device || state.id, profileForDevice(state.geometry)); break; }
      if (m.action === BACK) { switchProfile(m.device || state.id, undefined); break; }
      if (m.action === USAGE) { state.model.usageNext(); drawDevice(state); break; }
      if (SIDE_ACTIONS[m.action]) { state.model.side(SIDE_ACTIONS[m.action]); drawDevice(state); break; }
      {
        const idx = state.seatIndex.has(m.context)
          ? state.seatIndex.get(m.context)
          : (c.row * (state.geometry.grid?.cols || 4) + c.column);
        state.model.keyDown(idx);
        drawDevice(state);
      }
      break;
    // §8: the same four knobs on the user's own screen and on the naru screen.
    case 'dialRotate':
      if (!p.ticks) break;
      if (c.column === 0) { const v = bright.turn(p.ticks); if (v !== null) { state.model.showOverlay('bright', v, false, 0); drawDevice(state); } break; }
      if (c.column === VOLUME_KNOB) { volumeTurnAt = Date.now(); state.model.showOverlay('volume', volume.turn(p.ticks), false, VOLUME_KNOB); drawDevice(state); break; }
      if (c.column === 3) { toNaru({ type: 'nav', mode: 'project', step: Math.sign(p.ticks) }); raiseNaru(); break; }
      state.model.dial(c.column, 'rotate', p.ticks); drawDevice(state);
      break;
    case 'dialDown':
      if (c.column === 0) {
        switchProfile(m.device || state.id, state.dialScreen.get(m.context) === 'main' ? profileForDevice(state.geometry) : undefined);
        break;
      }
      if (c.column === VOLUME_KNOB) { volume.toggleMute(); state.model.showOverlay('volume', volume.state?.level ?? 0, !volume.state?.muted, VOLUME_KNOB); drawDevice(state); break; }
      if (c.column === 3) { toNaru({ type: 'nav', mode: 'finished', step: 1 }); raiseNaru(); break; }
      state.model.dial(c.column, 'press'); drawDevice(state);
      break;
    case 'touchTap':
      state.model.tap(c.column); drawDevice(state);
      break;
    default:
      break;
  }
});
elgato.on('close', () => { log('elgato closed'); scheduler.clearAll(); volume.close(); process.exit(0); });
elgato.on('error', (error) => log('elgato error', String(error)));

setInterval(() => {
  for (const state of deviceStates.values()) {
    if (state.model.tick()) drawDevice(state);
  }
}, 600);
// Times on keys ("3분째") move once a minute; check active naru theme every 5s.
setInterval(() => drawAll(), 30_000);
setInterval(() => refreshTheme(), 5_000);
