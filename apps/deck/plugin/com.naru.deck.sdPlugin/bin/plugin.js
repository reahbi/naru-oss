'use strict';
// naru deck plugin (M15, docs/specs/deck.md): the Elgato Stream Deck plugin for the
// Mirabox N4 Pro (seen as a Stream Deck + through DeckBridge). Raw plugin protocol,
// no SDK: the Elgato app starts us with -port -pluginUUID -registerEvent -info.
// naru side: the desktop app's 127.0.0.1 link, found through its deck.json.

const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const { DeckModel } = require('./model');
const { lookOf, renderKey, renderHomeKey, renderUsageKey, renderSideKey, renderWindowKey, renderStrip, titleLines } = require('./render');
const { createFront, desktopCommand } = require('./front');
const { createHelper } = require('./helper');
const { createWatcher, programName } = require('./windows');
const { createVolume } = require('./volume');
const { createBrightness } = require('./bright');

const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[String(process.argv[i]).replace(/^-/, '')] = process.argv[i + 1];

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

// ── Elgato side ─────────────────────────────────────────────────────────
const elgato = new WebSocket(`ws://127.0.0.1:${args.port}`);
const keys = new Map(); // context -> index 0..7
const homes = new Set(); // contexts of "naru" keys on the user's own screens
const usageKeys = new Set(); // contexts of plan-usage keys
const sideKeys = new Map(); // context -> 'top' | 'bottom' (naru screen's right column on a ten-key deck)
const SIDE_ACTIONS = { 'com.naru.deck.sidetop': 'top', 'com.naru.deck.sidebottom': 'bottom' };
const appKeys = new Map(); // context -> settings of "open or bring forward" keys (their image is the user's)
const devices = new Map(); // context -> device id
// The naru screen is the plugin's own profile (manifest Profiles): only those may be switched to.
const NARU_PROFILE = 'profiles/naru';
const dials = new Map(); // context -> column 0..3
// Which screen a strip action sits on: 'main' (settings.screen on the user's own page) or the naru profile.
const dialScreen = new Map(); // context -> 'main' | 'naru'
const lastImage = new Map(); // context -> image (skip resends)
// The administrator helper (§9.3), when installed: window switching and Win+D past an administrator window.
const helper = process.platform === 'win32' ? createHelper() : null;
const front = createFront({ log, helper });
// Separate runners, so a press right after another key is not dropped as a double tap.
const desktop = createFront({ log, commandOf: desktopCommand, helper });
const naruFront = createFront({ log, helper });
const DESKTOP = 'com.naru.deck.desktop';
// naru brings its own window forward, but Windows refuses that while an administrator window
// is in front; front.ps1's ways still work there.
let naruFrontAt = 0;
const raiseNaru = () => {
  if (process.platform !== 'win32' || Date.now() - naruFrontAt < 3000) return;
  naruFrontAt = Date.now();
  naruFront({}, { onlyFront: true, target: 'naru' });
};
// Knob 2 = system volume, knob 1 turn = deck brightness (§8); both show a read-out on the strip.
const VOLUME_KNOB = 1;
const volume = createVolume({ log, onChange: (s) => { if (model.overlay?.kind === 'volume' && !volumeTurning()) { model.showOverlay('volume', s.level, s.muted, VOLUME_KNOB); draw(); } } });
const bright = createBrightness({ log });
let volumeTurnAt = 0;
const volumeTurning = () => Date.now() - volumeTurnAt < 400;
const APP = 'com.naru.deck.app';
// Window keys (§9.2): shown only while their program runs (settings.process, .label, .icon).
const WINDOW = 'com.naru.deck.window';
const windowKeys = new Map(); // context -> settings
const watcher = createWatcher({ onChange: (name, running) => { log('window', name, running ? 'open' : 'closed'); draw(); } });
const watchWindows = () => watcher.set([...windowKeys.values()].map((s) => s.process));
const sendElgato = (event, context, payload) => { if (elgato.readyState === 1) elgato.send(JSON.stringify({ event, context, payload })); };
/** No profile = back to the previous profile (the user's own screen). */
const switchProfile = (device, profile) => {
  if (!device || elgato.readyState !== 1) return;
  elgato.send(JSON.stringify({ event: 'switchToProfile', context: args.pluginUUID, device, payload: profile ? { profile, page: 0 } : {} }));
  log('switch profile', profile || '(previous)');
};

// ── naru side ───────────────────────────────────────────────────────────
let naru = null;
let naruTimer = null;
const toNaru = (message) => { if (naru?.readyState === 1) naru.send(JSON.stringify(message)); };
const ids = (row) => ({ computerId: row.computerId ?? null, sessionId: row.sessionId });
const model = new DeckModel({
  onOpen: (row) => { log('open', row.computerId, row.sessionId); toNaru({ type: 'open', ...ids(row) }); raiseNaru(); },
  // The side keys follow the pick: HIDE / ARCHIVE while a key is picked (naru pushes their text).
  onSelect: (row, fromSide) => toNaru(row ? { type: 'select', ...ids(row), fromSide } : { type: 'select' }),
  onHide: (row) => { log('hide', row.computerId, row.sessionId); toNaru({ type: 'hide', ...ids(row) }); },
  onArchive: (row) => { log('archive', row.computerId, row.sessionId); toNaru({ type: 'archive', ...ids(row) }); },
  linesOf: (row) => titleLines(row, lookOf(model.lang ? { ...model.settings, lang: model.lang } : model.settings)).length,
});

function connectNaru() {
  clearTimeout(naruTimer);
  let info;
  try { info = JSON.parse(fs.readFileSync(deckFile(), 'utf8')); } catch { info = null; }
  if (!info?.port || !info?.token) { scheduleNaru(); return; }
  if (typeof info.lang === 'string' && info.lang) model.lang = info.lang;
  const ws = new WebSocket(`ws://127.0.0.1:${info.port}/deck?token=${info.token}`);
  naru = ws;
  ws.on('open', () => log('naru connected', info.port));
  ws.on('message', (raw) => {
    let message;
    try { message = JSON.parse(String(raw)); } catch { return; }
    if (message.type === 'state') { model.update(message); draw(); }
    // 'next' is the top side key's press from older desktop apps.
    if (message.type === 'next') { model.side('top'); draw(); }
    if (message.type === 'side') { model.side(message.key === 'bottom' ? 'bottom' : 'top'); draw(); }
  });
  ws.on('close', () => { if (naru === ws) { naru = null; model.update({ online: false }); draw(); scheduleNaru(); } });
  ws.on('error', () => { /* close follows */ });
}
function scheduleNaru() { clearTimeout(naruTimer); naruTimer = setTimeout(connectNaru, 3000); }

// ── drawing ─────────────────────────────────────────────────────────────
// No breathing frames any more: every image costs a USB upload, and the long titles move instead.
function draw() {
  const view = model.view();
  const look = lookOf(model.lang ? { ...model.settings, lang: model.lang } : model.settings);
  const now = Date.now();
  for (const [context, index] of keys) {
    const item = view.keys[index] || { index };
    const image = renderKey(item.row || null, { look, now, index, selected: item.selected, dimmed: item.dimmed, fresh: item.fresh, more: item.more, offline: item.offline, titleOffset: item.titleOffset });
    if (lastImage.get(context) === image) continue;
    lastImage.set(context, image);
    sendElgato('setImage', context, { image, target: 0 });
  }
  const pick = model.selected ? { picked: Boolean(model.byKey(model.selected.key)), fromSide: model.selected.fromSide } : { picked: false };
  for (const [context, slot] of sideKeys) {
    const image = renderSideKey(slot, { look, counts: model.counts(), usage: model.usage, ...pick });
    if (lastImage.get(context) === image) continue;
    lastImage.set(context, image);
    sendElgato('setImage', context, { image, target: 0 });
  }
  for (const context of usageKeys) {
    const image = renderUsageKey(model.usage, { look });
    if (lastImage.get(context) === image) continue;
    lastImage.set(context, image);
    sendElgato('setImage', context, { image, target: 0 });
  }
  for (const [context, settings] of windowKeys) {
    const image = renderWindowKey(settings, watcher.running(settings.process));
    if (lastImage.get(context) === image) continue;
    lastImage.set(context, image);
    sendElgato('setImage', context, { image, target: 0 });
  }
  for (const context of homes) {
    const image = renderHomeKey(model.counts(), { look, offline: !model.online });
    if (lastImage.get(context) === image) continue;
    lastImage.set(context, image);
    sendElgato('setImage', context, { image, target: 0 });
  }
  const slices = renderStrip(view.strip, { look, now, idleStrip: model.settings.idleStrip || 'landscape', joined: model.settings.stripJoined !== false, overlay: view.overlay });
  for (const [context, column] of dials) {
    const image = slices[column];
    if (!image || lastImage.get(context) === image) continue;
    lastImage.set(context, image);
    sendElgato('setFeedback', context, { canvas: image });
  }
}

elgato.on('open', () => {
  elgato.send(JSON.stringify({ event: args.registerEvent, uuid: args.pluginUUID }));
  log('registered');
  connectNaru();
  volume.refresh();
  bright.refresh();
});
elgato.on('message', (raw) => {
  let m;
  try { m = JSON.parse(String(raw)); } catch { return; }
  const p = m.payload || {};
  const c = p.coordinates || { column: 0, row: 0 };
  switch (m.event) {
    case 'willAppear':
      if (m.device) devices.set(m.context, m.device);
      if (m.action === APP) { appKeys.set(m.context, p.settings || {}); break; }
      if (m.action === DESKTOP) break; // the user's own image stays
      if (m.action === WINDOW) { windowKeys.set(m.context, p.settings || {}); lastImage.delete(m.context); watchWindows(); draw(); break; }
      if (m.action === 'com.naru.deck.home') homes.add(m.context);
      else if (m.action === 'com.naru.deck.usage') usageKeys.add(m.context);
      else if (SIDE_ACTIONS[m.action]) sideKeys.set(m.context, SIDE_ACTIONS[m.action]);
      else if (p.controller === 'Encoder') { dials.set(m.context, c.column); dialScreen.set(m.context, p.settings?.screen === 'main' ? 'main' : 'naru'); }
      else keys.set(m.context, c.row * 4 + c.column);
      lastImage.delete(m.context);
      draw();
      break;
    case 'willDisappear':
      if (windowKeys.delete(m.context)) watchWindows();
      appKeys.delete(m.context); keys.delete(m.context); dials.delete(m.context); dialScreen.delete(m.context); homes.delete(m.context); usageKeys.delete(m.context); sideKeys.delete(m.context); devices.delete(m.context); lastImage.delete(m.context);
      break;
    case 'didReceiveSettings':
      if (appKeys.has(m.context)) appKeys.set(m.context, p.settings || {});
      if (windowKeys.has(m.context)) { windowKeys.set(m.context, p.settings || {}); lastImage.delete(m.context); watchWindows(); draw(); }
      break;
    case 'keyDown':
      if (m.action === APP) { front(p.settings || appKeys.get(m.context)); break; }
      if (m.action === DESKTOP) { desktop({}); break; }
      if (m.action === WINDOW) {
        const settings = p.settings || windowKeys.get(m.context) || {};
        // A black key (program not running) does nothing.
        if (watcher.running(settings.process)) front(settings, { onlyFront: true, target: programName(settings.process) });
        break;
      }
      if (m.action === 'com.naru.deck.home') { switchProfile(m.device, NARU_PROFILE); break; }
      if (m.action === 'com.naru.deck.usage') break;
      if (SIDE_ACTIONS[m.action]) { model.side(SIDE_ACTIONS[m.action]); draw(); break; }
      model.keyDown(c.row * 4 + c.column); draw();
      break;
    // §8: the same four knobs on the user's own screen and on the naru screen (2026-11-16).
    //   1: press = the other screen, turn = deck brightness · 2: turn = system volume, press = mute
    //   3: turn = step through sessions on the strip, press = seen
    //   4: turn = naru's projects (Ctrl + wheel), press = the next latest work (Alt + wheel down)
    case 'dialRotate':
      if (!p.ticks) break;
      if (c.column === 0) { const v = bright.turn(p.ticks); if (v !== null) { model.showOverlay('bright', v, false, 0); draw(); } break; }
      if (c.column === VOLUME_KNOB) { volumeTurnAt = Date.now(); model.showOverlay('volume', volume.turn(p.ticks), false, VOLUME_KNOB); draw(); break; }
      if (c.column === 3) { toNaru({ type: 'nav', mode: 'project', step: Math.sign(p.ticks) }); raiseNaru(); break; }
      model.dial(c.column, 'rotate', p.ticks); draw();
      break;
    case 'dialDown':
      if (c.column === 0) { switchProfile(m.device, dialScreen.get(m.context) === 'main' ? NARU_PROFILE : undefined); break; }
      if (c.column === VOLUME_KNOB) { volume.toggleMute(); model.showOverlay('volume', volume.state?.level ?? 0, !volume.state?.muted, VOLUME_KNOB); draw(); break; }
      if (c.column === 3) { toNaru({ type: 'nav', mode: 'finished', step: 1 }); raiseNaru(); break; }
      model.dial(c.column, 'press'); draw();
      break;
    case 'touchTap':
      // The Elgato app sends a strip tap to the dial action of that zone; every zone does the same.
      model.tap(c.column); draw();
      break;
    default:
      break;
  }
});
elgato.on('close', () => { log('elgato closed'); volume.close(); process.exit(0); });
elgato.on('error', (error) => log('elgato error', String(error)));

setInterval(() => {
  if (model.tick()) draw();
}, 600);
// Times on keys ("3분째") move once a minute.
setInterval(() => draw(), 30_000);
