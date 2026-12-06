'use strict';
// naru deck (M15, docs/specs/deck.md §6, §6.1.1): keys and strip slices as SVG.
//
// Sizes are device pixels (key 112, strip zone 176x112): what must be read at a glance
// is 16 or more, 13 is only for labels/tabs/hints learnt once (d3 check, 2026-11-15).
// The strip is four 200x100 slices. With the stock DeckBridge the device shows only x 0-176
// of each (P0), so separate zones stay within x 12-164. With the patched DeckBridge (BGPIC,
// apps/deck/deckbridge) all 800 px show as one picture, so the joined layout crosses slices.

const fs = require('fs');
const path = require('path');
const { deckStrings } = require('./strings');

let ART = { keys: {}, keysInk: {}, panels: [], panelsInk: [] };
try { ART = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'art.json'), 'utf8')); } catch { /* art optional */ }
const KEY_ART = ['boat', 'pine', 'peak', 'far', 'rock'];
// Window keys' icons (Fluent Emoji, MIT — assets/LICENSE-fluentui-emoji), 96 px PNG data URLs.
let WINDOW_ICONS = {};
try { WINDOW_ICONS = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'window-icons.json'), 'utf8')); } catch { /* icons optional */ }

const SANS = "Pretendard, 'Malgun Gothic', 'Apple SD Gothic Neo', sans-serif";
const BRUSH = "'Chosun Gungseo', Gungsuh, 'GungSeo', Batang, serif";

const INK = { name: 'ink', bg: '#1d1a16', fg: '#efe8da', dim: '#9a9184', wait: '#e0b354', run: '#8cbbdb', new: '#78c9a4', seen: '#9a9184', stop: '#d6a497', limit: '#bdb5bc', waitBg: '#1d1a16', newBg: '#1d1a16', stopBg: '#1d1a16', zone: '#15130f', rule: '#2e2a24', sel: '#f1e9d8', chip: '#15130f' };
// Yellowed hanji colour (user, 2026-11-15 "더 누런 느낌" — colour only, no paper texture).
const HANJI = { name: 'hanji', bg: '#ecdcb0', fg: '#23201b', dim: '#5a5242', wait: '#7d5508', run: '#244e6b', new: '#226a4f', seen: '#6e675b', stop: '#7e4138', limit: '#524a51', waitBg: '#ecdcb0', newBg: '#ecdcb0', stopBg: '#ecdcb0', zone: '#eadaad', rule: '#c9b688', sel: '#23201b', chip: '#f3e7c4' };
const WORD = deckStrings('ko').words;
// 일반 has no 수묵 metaphors (§6.1).
const WORD_PLAIN = deckStrings('ko').wordsPlain;

/** Which look draws now (§10): plain = the first draft, no seals/stamps/landscape. */
function lookOf(settings, hour = new Date().getHours()) {
  const s = settings || {};
  const plain = s.style === 'plain';
  const night = s.nightInk !== false && (hour >= 23 || hour < 7);
  const ink = plain || s.ground === 'ink' || night;
  const strings = deckStrings(s.lang, 'ko');
  return { plain, words: plain ? strings.wordsPlain : strings.words, s: strings, lang: s.lang || 'ko', palette: ink ? INK : HANJI, ink, brand: !plain, titleFont: !plain && s.titleFont === 'gungseo' ? BRUSH : SANS, gungseo: !plain && s.titleFont === 'gungseo' };
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const svg = (w, h, body) => 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`);
const keySvg = (body) => 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="144" height="144" viewBox="0 0 112 112">${body}</svg>`);
function T(x, y, size, text, fill, { weight = 700, anchor = 'start', font = SANS } = {}) {
  return `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="${esc(font)}" text-anchor="${anchor}">${esc(text)}</text>`;
}

/** Rough width of a string at a font size (Hangul is about one em, Latin about half). */
// brush = 궁서 (Gungsuh is fixed-pitch: Hangul 1 em, Latin and space ½ em).
function measure(text, size, brush = false) {
  let w = 0;
  for (const ch of String(text)) {
    const c = ch.codePointAt(0);
    if (c >= 0x1100 && (c <= 0x11ff || (c >= 0x3000 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xff00 && c <= 0xffef))) w += size * (brush ? 1.02 : 0.98);
    else if (brush) w += size * 0.52;
    else if (ch === ' ') w += size * 0.3;
    else if (/[A-Z0-9]/.test(ch)) w += size * 0.62;
    else w += size * 0.52;
  }
  return w;
}

/** Breaks text into at most `lines` lines of `width`, by words when it can; the last line ends with … when cut. */
function wrap(text, size, width, lines, brush = false) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const out = [];
  let line = '';
  const push = () => { if (line) out.push(line); line = ''; };
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (measure(next, size, brush) <= width) { line = next; continue; }
    if (line) push();
    if (measure(word, size, brush) <= width) { line = word; continue; }
    // A word longer than the line: cut it by characters.
    let piece = '';
    for (const ch of word) {
      if (measure(piece + ch, size, brush) > width) { out.push(piece); piece = ''; }
      piece += ch;
    }
    line = piece;
  }
  push();
  // Don't leave one short word alone on a line ("빌드 오류 두 / 건" → "빌드 오류 / 두 건").
  if (out.length >= 2) {
    const last = out[out.length - 1];
    const prev = out[out.length - 2].split(' ');
    if ([...last].length <= 1 && prev.length >= 2) {
      const moved = `${prev[prev.length - 1]} ${last}`;
      if (measure(moved, size, brush) <= width) { out[out.length - 2] = prev.slice(0, -1).join(' '); out[out.length - 1] = moved; }
    }
  }
  if (out.length <= lines) return out;
  const kept = out.slice(0, lines);
  let last = kept[lines - 1];
  while (last && measure(`${last}…`, size, brush) > width) last = [...last].slice(0, -1).join('');
  kept[lines - 1] = `${last}…`;
  return kept;
}

function ago(iso, now, s = deckStrings('ko')) {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const m = Math.round(ms / 60000);
  if (m < 1) return s.justNow;
  if (m < 60) return s.minAgo(m);
  const h = Math.floor(m / 60);
  return h < 24 ? s.hrAgo(h) : s.dayAgo(Math.floor(h / 24));
}
function span(ms, s = deckStrings('ko')) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const sec = Math.round(ms / 1000);
  if (sec < 60) return s.secSpan(sec);
  const m = Math.round(sec / 60);
  if (m < 60) return s.minSpan(m);
  return s.hrSpan(Math.floor(m / 60), m % 60);
}
function shortSpan(ms, s = deckStrings('ko')) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const m = Math.round(ms / 60000);
  if (m < 1) return s.justNow;
  if (m < 60) return s.minSpan(m);
  const h = Math.floor(m / 60);
  return h < 24 ? s.hrSpan(h, 0) : s.daySpan(Math.floor(h / 24));
}
function timeLabel(row, now, s = deckStrings('ko')) {
  if (row.state === 'run' || row.state === 'wait') {
    const t = shortSpan(now - Date.parse(row.since), s);
    return !t || t === s.justNow ? s.justNow : s.runningFor(t);
  }
  if (row.state === 'stop') return s.error;
  return ago(row.since, now, s);
}
function turnLength(row, now, s = deckStrings('ko')) {
  const t = row.latest;
  if (!t) return '';
  return span((row.state === 'run' ? now : Date.parse(t.endedAt)) - Date.parse(t.startedAt), s);
}

/** State marks drawn as shapes (no font glyphs): ◆ ▶ ✓ ≈ ✕ ◷. */
function mark(state, x, y, s, color, bg) {
  const c = s / 2;
  if (state === 'wait') return `<path d="M${x + c} ${y} L${x + s} ${y + c} L${x + c} ${y + s} L${x} ${y + c} Z" fill="${color}"/>`;
  if (state === 'run') return `<circle cx="${x + c}" cy="${y + c}" r="${c - 1}" fill="none" stroke="${color}" stroke-width="2"/><circle cx="${x + c}" cy="${y + c}" r="${c * 0.45}" fill="${color}"/>`;
  if (state === 'new') return `<circle cx="${x + c}" cy="${y + c}" r="${c}" fill="${color}"/><path d="M${x + s * 0.27} ${y + s * 0.52} l${s * 0.15} ${s * 0.15} l${s * 0.3} ${-s * 0.32}" stroke="${bg}" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
  if (state === 'seen') return `<path d="M${x} ${y + s * 0.4} q${s * 0.25} ${-s * 0.25} ${s * 0.5} 0 t${s * 0.5} 0 M${x} ${y + s * 0.75} q${s * 0.25} ${-s * 0.25} ${s * 0.5} 0 t${s * 0.5} 0" stroke="${color}" stroke-width="2" fill="none" stroke-linecap="round"/>`;
  if (state === 'stop') return `<path d="M${x + 1} ${y + 1} L${x + s - 1} ${y + s - 1} M${x + s - 1} ${y + 1} L${x + 1} ${y + s - 1}" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/>`;
  return `<circle cx="${x + c}" cy="${y + c}" r="${c - 1}" fill="none" stroke="${color}" stroke-width="2"/><path d="M${x + c} ${y + c} V${y + 2.5} A${c - 2.5} ${c - 2.5} 0 0 1 ${x + s - 2.5} ${y + c} Z" fill="${color}"/>`;
}
const stamp = (x, y, size, font = BRUSH, text = '끝') => `<g transform="rotate(-8 ${x + size / 2} ${y + size / 2})"><rect x="${x}" y="${y}" width="${size}" height="${size}" rx="2" fill="#a8392b"/>${T(x + size / 2, y + size * 0.72, size * (text.length > 1 ? 0.45 : 0.62), text, '#f6e7d8', { weight: 700, anchor: 'middle', font })}</g>`;
const seal = (x, y, size, text, color, filled = false, bg = '#f3eee2') => `<rect x="${x}" y="${y}" width="${size}" height="${size}" fill="${filled ? color : 'none'}" stroke="${color}" stroke-width="2"/>${T(x + size / 2, y + size * 0.73, size * 0.62, text, filled ? bg : color, { weight: 700, anchor: 'middle', font: BRUSH })}`;
const image = (href, x, y, w, h) => (href ? `<image x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" href="${href}" xlink:href="${href}"/>` : '');

// ── keys ────────────────────────────────────────────────────────────────

/**
 * @param {object|null} row the seated session (null = empty key)
 * @param {object} o { look, now, index, selected, dimmed, frame, fresh, more, offline }
 */
/** Every line of a key's title (the key shows three at a time and moves through the rest). */
function titleLines(row, look) {
  const s = look.s || deckStrings('ko');
  return wrap(row.deckHead || row.title || row.projectName || s.sessionFallback, 16, 94, 99, look.gungseo);
}

function renderKey(row, o) {
  const { palette: P, brand, titleFont, gungseo } = o.look;
  const s = o.look.s || deckStrings('ko');
  const art = (i) => image(brand ? (o.look.ink ? ART.keysInk : ART.keys)[KEY_ART[i % KEY_ART.length]] : null, 0, 0, 112, 112);
  if (o.offline) {
    return keySvg(`<rect width="112" height="112" fill="${P.bg}"/>${art(o.index)}${o.index === 1 ? `<rect x="10" y="78" width="92" height="24" rx="3" fill="${P.chip}" opacity="0.94"/>${T(56, 95, 13, s.naruOff, P.fg, { anchor: 'middle', weight: 800 })}` : ''}`);
  }
  if (o.more) {
    return keySvg(`<rect width="112" height="112" fill="${P.bg}"/>${T(56, 58, 28, `+${o.more}`, P.fg, { anchor: 'middle', weight: 800 })}${T(56, 84, 13, s.moreKnobHint, P.dim, { anchor: 'middle' })}`);
  }
  if (!row) return keySvg(`<rect width="112" height="112" fill="${P.bg}"/>${art(o.index)}`);
  const st = row.state;
  const bg = P.bg;
  let b = `<rect width="112" height="112" fill="${bg}"/>`;
  if (brand) b += seal(8, 7, 20, row.seal || '?', P.fg, row.isHub, bg);
  else b += T(9, 22, 13, row.computerName ? shortComputer(row.computerName) : '', P.dim, { weight: 800 });
  if (st === 'wait') {
    b += `<rect x="52" y="7" width="52" height="20" rx="3" fill="${P.fg}"/>` + T(78, 22, 13, s.replyBadge, bg, { weight: 800, anchor: 'middle' });
  } else if (st === 'new' && brand) {
    b += stamp(83, 6, 21, BRUSH, s.doneStamp);
  } else {
    const word = o.look.words[st];
    const w = measure(word, 13);
    // A long word ("잔잔한 물") leaves no room for the mark beside the seal: the word alone.
    if (103 - w - 15 >= 34) b += mark(st, 103 - w - 15, 12, 12, P[st], bg);
    b += T(103, 22, 13, word, P[st], { weight: 800, anchor: 'end' });
  }
  // The title: three lines; a longer one moves up a line at a time (titleOffset, plugin clock).
  const all = titleLines(row, o.look);
  const offset = Math.min(o.titleOffset || 0, Math.max(0, all.length - 3));
  all.slice(offset, offset + 3).forEach((line, i) => { b += T(9, 50 + i * 20, 16, line, P.fg, { weight: gungseo ? 400 : 800, font: titleFont }); });
  if (all.length > 3) b += `<path d="M98 100 l5 6 l5 -6 z" fill="${P.dim}" opacity="${offset + 3 >= all.length ? 0.35 : 0.9}"/>`;
  if (o.selected) b += `<rect x="1.5" y="1.5" width="109" height="109" rx="6" fill="none" stroke="${P.sel}" stroke-width="3"/>`;
  if (o.dimmed) b += `<rect width="112" height="112" fill="${P.bg}" opacity="0.5"/>`;
  return keySvg(b);
}

/** The "naru" key on the user's own Elgato screen: goes to the naru deck. No boxes — the
 *  boatman scene, the name in brush at the foot, and a red seal with the count that waits. */
function renderHomeKey(counts, o) {
  const { palette: P, brand, ink } = o.look;
  const s = o.look.s || deckStrings('ko');
  const c = counts || { wait: 0, new: 0, run: 0 };
  let b = `<rect width="112" height="112" fill="${P.bg}"/>`;
  if (brand) b += image(ink ? ART.keysInk?.boat : ART.keys?.boat, 0, -8, 112, 112);
  b += `<defs><linearGradient id="foot" x1="0" y1="0" x2="0" y2="1"><stop offset="0.45" stop-color="${P.bg}" stop-opacity="0"/><stop offset="0.8" stop-color="${P.bg}" stop-opacity="0.95"/></linearGradient></defs><rect width="112" height="112" fill="url(#foot)"/>`;
  b += T(56, 101, 22, s.brandWordmark, P.fg, { weight: 700, anchor: 'middle', font: BRUSH });
  if (o.offline) return keySvg(b + T(56, 22, 13, s.offline, P.dim, { weight: 800, anchor: 'middle' }));
  const n = c.wait || 0;
  if (n) b += `<g transform="rotate(-6 92 20)"><rect x="77" y="5" width="30" height="30" rx="3" fill="#a8392b"/>${T(92, 27, n > 9 ? 15 : 19, String(n), '#f6e7d8', { weight: 800, anchor: 'middle' })}</g>`;
  return keySvg(b);
}

/** A window key (§9.2): only while its program runs. Then the same paper, icon and name as the
 *  user's own app keys on the main screen (NARU*.png: #ecdcb0, icon at the top, name at the foot);
 *  otherwise black, like an empty key. */
const WINDOW_PAPER = '#ecdcb0';
function renderWindowKey(settings, open) {
  if (!open) return keySvg('<rect width="112" height="112" fill="#000"/>');
  const s = settings || {};
  const label = String(s.label || String(s.process || '').replace(/^"|"$/g, '').split(/[\\/]/).pop().replace(/\.exe$/i, '')).trim();
  const icon = WINDOW_ICONS[s.icon] || WINDOW_ICONS.stethoscope;
  let b = `<rect width="112" height="112" fill="${WINDOW_PAPER}"/>`;
  b += image(icon, 33, 21, 46, 46);
  b += T(56, 97, label.length > 5 ? 13 : 16, label, '#23201b', { weight: 800, anchor: 'middle' });
  return keySvg(b);
}

/** The plan-usage key: the week and each model's own week (Fable), as ink bars on paper. */
function renderUsageKey(usage, o, now = Date.now()) {
  const { palette: P } = o.look;
  const s = o.look.s || deckStrings('ko');
  let b = `<rect width="112" height="112" fill="${P.bg}"/>`;
  const rows = [];
  if (usage?.weekly) rows.push([s.weekly, usage.weekly]);
  for (const m of usage?.models || []) rows.push([m.name, m]);
  if (!rows.length) return keySvg(b + T(56, 62, 16, s.usageEmpty, P.dim, { weight: 800, anchor: 'middle' }));
  const shown = rows.slice(0, 2);
  const top = shown.length === 1 ? 34 : 14;
  shown.forEach(([name, w], i) => {
    const y = top + i * 40;
    const pct = Math.round(w.usedPct);
    const color = pct >= 90 ? P.stop : pct >= 70 ? P.wait : P.fg;
    b += T(10, y + 14, 16, name, P.fg, { weight: 800 });
    b += T(102, y + 14, 17, `${pct}%`, color, { weight: 800, anchor: 'end' });
    b += `<rect x="10" y="${y + 22}" width="92" height="7" rx="3.5" fill="${P.rule}"/>`;
    b += `<rect x="10" y="${y + 22}" width="${Math.max(pct ? 4 : 0, Math.round(92 * Math.min(pct, 100) / 100))}" height="7" rx="3.5" fill="${color}"/>`;
  });
  const reset = Date.parse(usage.weekly?.resetsAt || '');
  if (Number.isFinite(reset)) {
    const d = new Date(Math.round(reset / 3_600_000) * 3_600_000);
    b += T(56, 104, 13, s.resetAt(s.weekdays[d.getDay()], String(d.getHours()).padStart(2, '0')), P.dim, { weight: 700, anchor: 'middle' });
  }
  return keySvg(b);
}

function renderSideKey(slot, o) {
  const { palette: P, brand } = o.look;
  const s = o.look.s || deckStrings('ko');
  const bg = P.bg;
  let b = `<rect width="112" height="112" fill="${bg}"/>`;
  const center = (y, size, text, color, weight = 800, font = SANS) => T(56, y, size, text, color, { weight, anchor: 'middle', font });
  if (slot === 'top') {
    if (o.picked) {
      if (o.fromSide) return keySvg(b + center(52, 24, s.openAction, P.new) + center(80, 13, s.pressAgain, P.dim) + center(97, 13, s.naruOpenLine, P.dim));
      return keySvg(b + center(44, 16, s.fromDeck, P.fg) + center(72, 24, s.hideAction, P.fg) + center(98, 13, s.staysInNaru, P.dim));
    }
    const c = o.counts || { wait: 0, new: 0, run: 0 };
    const run = c.run || 0;
    const see = (c.wait || 0) + (c.new || 0);
    if (!run && !see) return keySvg(b + center(52, 20, brand ? s.calmBrand : s.calmPlain, P.dim, 700, brand ? o.look.titleFont : SANS) + center(80, 13, s.noWaitingWork, P.dim));
    const row = (y, word, n, color) => T(12, y, 16, word, color, { weight: 800 }) + T(100, y + 1, 24, String(n), color, { weight: 800, anchor: 'end' });
    b += row(40, s.workingRow, run, run ? P.run : P.dim);
    b += `<rect x="12" y="52" width="88" height="1" fill="${P.rule}"/>`;
    b += row(78, s.toSeeRow, see, c.wait ? P.wait : see ? P.new : P.dim);
    b += center(102, 13, s.pressFirstToSee, P.dim, 700);
    return keySvg(b);
  }
  if (o.picked) {
    b += `<g transform="rotate(-5 56 48)"><rect x="24" y="16" width="64" height="64" rx="5" fill="#a8392b"/>${T(56, 59, s.archiveSeal.length > 2 ? 20 : 26, s.archiveSeal, '#f6e7d8', { weight: 700, anchor: 'middle', font: BRUSH })}</g>`;
    return keySvg(b + center(102, 13, s.toNaruArchive, P.dim, 700));
  }
  return renderUsageKey(o.usage, o);
}

function shortComputer(name) {
  const n = String(name);
  if (/^DESKTOP-/i.test(n)) return 'PC';
  if (/MacStudio|Mac/i.test(n)) return 'Mac';
  return n.slice(0, 6);
}

// ── strip ───────────────────────────────────────────────────────────────

const ZONE_W = 176;

function zoneBase(P) {
  return `<rect width="200" height="100" fill="${P.zone}"/>`;
}

/** The 4 zones of one strip picture, each { body } drawn in a 200x100 slice. */
function stripZones(model, o) {
  // A note's sheet (§6.3) reads like its banner in separate zones; there is no painting to show beside it.
  if (model.kind === 'sheet') model = { ...model, kind: 'banner', remaining: 0 };
  const P = o.look.palette;
  const { brand, titleFont, gungseo } = o.look;
  const s = o.look.s || deckStrings('ko');
  const headSize = gungseo ? 26 : 23;
  const head = (x, y, text, lines = 2) => wrap(text, headSize, 152, lines, gungseo).map((line, i) => T(x, y + i * (headSize + 3), headSize, line, P.fg, { weight: gungseo ? 400 : 800, font: titleFont })).join('');
  const body = (x, y, text, lines = 4) => wrap(text, 17, 152, lines).map((line, i) => T(x, y + i * 21, 17, line, P.fg, { weight: 600 })).join('');
  const label = (x, y, text, color = P.dim) => T(x, y, 13, text, color, { weight: 800 });
  const who = (x, y, row) => (brand ? seal(x, y - 15, 19, row.seal || '?', P.fg, false, P.zone) + T(x + 26, y, 16, row.computerName ? shortComputer(row.computerName) : '', P.fg, { weight: 800 }) : T(x, y, 16, row.computerName ? shortComputer(row.computerName) : '', P.fg, { weight: 800 }));
  const accent = (state) => `<rect x="0" y="0" width="3" height="100" fill="${P[state]}"/>`;
  const zones = [zoneBase(P), zoneBase(P), zoneBase(P), zoneBase(P)];

  if (model.kind === 'offline') {
    zones[0] += head(12, 44, s.naruOff, 1) + label(12, 70, s.naruApp);
    zones[1] += body(12, 40, s.naruNotResponding, 3);
    zones[2] += body(12, 40, s.autoReconnect, 3);
    return zones;
  }
  if (model.kind === 'idle') {
    const c = model.counts;
    if (o.idleStrip === 'clock') {
      const d = new Date(o.now);
      zones[0] += label(12, 32, o.look.words.wait) + T(12, 72, 30, String(c.wait), P.wait, { weight: 800 });
      zones[1] += T(12, 70, 40, `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, P.fg, { weight: 800 });
      zones[2] += body(12, 58, s.monthDay(d.getMonth() + 1, d.getDate()), 1);
      zones[3] += label(12, 32, o.look.words.run) + T(12, 72, 30, String(c.run), P.run, { weight: 800 });
      return zones;
    }
    const items = [['wait', o.look.words.wait, c.wait], ['run', brand ? s.onRiverBrand : o.look.words.run, c.run], [c.stop ? 'stop' : 'new', c.stop ? o.look.words.stop : o.look.words.new, c.stop || c.new], [null, brand ? s.todayBrand : s.todayPlain, c.today]];
    if (brand && o.idleStrip !== 'count') {
      const panels = o.look.ink ? ART.panelsInk : ART.panels;
      items.forEach(([state, word, n], i) => {
        const text = `${word} ${n}`;
        const w = Math.min(160, measure(text, 17) + (state ? 30 : 18));
        zones[i] += image(panels[i], 0, 0, ZONE_W, 100);
        zones[i] += `<rect x="8" y="8" width="${w}" height="30" rx="3" fill="${P.chip}" opacity="0.95"/>`;
        if (state) zones[i] += mark(state, 15, 16, 13, P[state], P.chip);
        zones[i] += T(state ? 34 : 16, 29, 17, text, state ? P[state] : P.fg, { weight: 800, font: state ? SANS : titleFont });
      });
    } else {
      items.forEach(([state, word, n], i) => { zones[i] += label(12, 32, word) + T(12, 74, 30, String(n), state ? P[state] : P.fg, { weight: 800 }); });
    }
    return zones;
  }
  const row = model.row;
  const st = row.state;
  if (model.kind === 'banner') {
    const summarized = Boolean(row.deckLine);
    zones[0] += accent(st);
    if (st === 'new' && brand) zones[0] += stamp(12, 14, 26, BRUSH, s.doneStamp);
    else zones[0] += mark(st, 14, 18, 18, P[st], P.zone);
    zones[0] += T(46, 37, 18, st === 'new' ? s.justDone : o.look.words[st], P[st], { weight: 900 });
    zones[0] += who(14, 78, row);
    zones[1] += label(12, 26, st === 'wait' ? (row.waiting === 'approval' ? s.approvalRequest : s.question) : summarized ? s.summary : s.sessionFallback) + head(12, 54, (st === 'wait' && row.waitingFor) || row.deckHead || row.title || s.sessionFallback);
    const line = st === 'wait' ? (row.waitingDetail || (row.waitingFor ? '' : row.deckLine || row.latest?.preview)) : st === 'stop' ? (row.deckLine || row.statusLine || row.latest?.preview) : (row.deckLine || row.latest?.preview);
    zones[2] += body(12, 30, line || '', summarized || st !== 'new' ? 4 : 3);
    if (!summarized && st === 'new') zones[2] += label(12, 92, s.writingSummary);
    zones[3] += label(12, 26, s.elapsed) + T(12, 60, 30, turnLength(row, o.now, s) || '—', P.fg, { weight: 800 });
    const meta = [row.latest?.files ? s.filesCount(row.latest.files) : null, row.latest?.commits ? s.commitsCount(row.latest.commits) : null].filter(Boolean).join(' · ');
    if (meta) zones[3] += label(12, 80, meta);
    zones[3] += `<rect x="12" y="88" width="140" height="4" rx="2" fill="${P.rule}"/><rect x="12" y="88" width="${Math.round(140 * (model.remaining ?? 1))}" height="4" rx="2" fill="${P.fg}"/>`;
    return zones;
  }
  const pages = pagesOf(row, s);
  const page = pages[(model.page ?? 0) % pages.length];
  zones[0] += accent(st) + mark(st, 14, 17, 14, P[st], P.zone) + T(34, 30, 13, `${o.look.words[st]} · ${timeLabel(row, o.now, s)}`, P[st], { weight: 800 });
  zones[0] += who(14, 66, row);
  if (row.projectName) zones[0] += label(14, 88, row.projectName.slice(0, 18));
  let x = 12;
  pages.forEach((p, i) => {
    zones[1] += T(x, 22, 13, p.tab, i === (model.page ?? 0) % pages.length ? P.fg : P.dim, { weight: 800 });
    if (i === (model.page ?? 0) % pages.length) zones[1] += `<rect x="${x}" y="27" width="${Math.max(18, measure(p.tab, 13))}" height="3" fill="${P.fg}"/>`;
    x += measure(p.tab, 13) + 12;
  });
  zones[1] += head(12, 58, page.head || '');
  zones[2] += body(12, 30, page.body || '', 4);
  zones[3] += label(12, 26, page.metaLabel || s.elapsed) + T(12, 60, 30, (page.metaBig === 'since' ? span(o.now - Date.parse(row.since), s) : page.metaBig) || turnLength(row, o.now, s) || '—', P.fg, { weight: 800 });
  if (page.meta) zones[3] += label(12, 79, page.meta);
  zones[3] += label(12, 96, page.hint, P.fg);
  return zones;
}

/** §6.4: the pages one session's strip shows, by state. */
function pagesOf(row, s = deckStrings('ko')) {
  const ask = row.latest?.ask ? `“${row.latest.ask}”` : '';
  const files = row.latest?.files ?? 0;
  const meta = [files ? s.filesCount(files) : null, row.latest?.commits ? s.commitsCount(row.latest.commits) : null].filter(Boolean).join(' · ');
  const title = row.deckHead || row.title || s.sessionFallback;
  const did = { tab: s.tabDid, head: title, body: row.deckLine || row.statusLine || row.latest?.preview || '', meta, hint: s.hintOpen };
  const asked = { tab: s.tabAsked, head: s.whatISent, body: ask, meta: row.latest ? s.turnIndex(row.latest.index + 1) : '', hint: s.hintOpen };
  if (row.state === 'wait') {
    return [
      { tab: row.waiting === 'approval' ? s.tabApproval : s.tabQuestion, head: row.waitingFor || (row.waiting === 'approval' ? s.approvalRequest : row.waiting === 'confirm' ? s.words.wait : s.question), body: row.waitingDetail || (row.waitingFor ? '' : row.deckLine || row.latest?.preview || ''), metaLabel: s.waitMetaLabel, metaBig: 'since', meta, hint: s.hintAnswer },
      did, asked,
    ];
  }
  if (row.state === 'stop') return [{ tab: s.tabReason, head: s.words.stop, body: row.deckLine || row.statusLine || row.latest?.preview || '', meta, hint: s.hintOpen }, did, asked];
  if (row.state === 'limit') return [{ tab: s.tabLimit, head: row.schedule ? s.scheduledAt(row.schedule) : s.limitPaused, body: row.schedule ? (row.deckLine || row.statusLine || '') : (row.statusLine || row.deckLine || ''), meta, hint: s.hintOpen }, did, asked];
  if (row.state === 'run') {
    return [
      { tab: s.tabNow, head: title, body: row.latest?.preview || row.latest?.ask || '', metaLabel: s.words.run, meta, hint: s.hintWatch },
      { ...asked, hint: s.hintWatch },
      { tab: s.tabFiles, head: s.changedFiles(files), body: row.latest?.lastCommit ? s.commitPrefix(row.latest.lastCommit) : '', meta, hint: s.hintWatch },
    ];
  }
  return [
    { tab: s.tabSummary, head: title, body: row.deckLine || row.latest?.preview || '', meta, hint: s.hintOpen },
    asked,
  ];
}

const STRIP_W = 800;

function nextOf(row, s = deckStrings('ko')) {
  if (!row) return '';
  if (row.state === 'wait') return row.waiting === 'approval' ? s.nextApprove : s.nextAnswer;
  if (row.state === 'run') return row.next || s.nextNotify;
  if (row.state === 'limit') return row.schedule ? s.scheduledAt(row.schedule) : (row.statusLine || s.nextLimitResume);
  if (row.state === 'stop') return row.next || s.nextInspectError;
  return row.next || (row.waitingFor ? s.waitingFor(row.waitingFor) : s.noNextTask);
}

/** Which idle painting shows now: day → two boats → dawn → moonlit night, two hours each, round the clock. */
function stripPainting(now, count) {
  return Math.floor(new Date(now).getHours() / 2) % count;
}

function stripJoined(model, o) {
  const P = o.look.palette;
  const { brand, titleFont, gungseo } = o.look;
  const s = o.look.s || deckStrings('ko');
  const label = (x, y, text, color = P.dim) => T(x, y, 13, text, color, { weight: 800 });
  const lines = (x, y, text, size, width, max, step, color = P.fg, weight = 600, font = SANS, brush = false) =>
    wrap(text, size, width, max, brush).map((line, i) => T(x, y + i * step, size, line, color, { weight, font })).join('');
  const title = (x, y, text, width, max = 1) => lines(x, y, text, gungseo ? 24 : 22, width, max, 27, P.fg, gungseo ? 400 : 800, titleFont, gungseo);
  let b = `<rect width="${STRIP_W}" height="100" fill="${P.zone}"/>`;
  const scene = () => {
    if (!brand || !ART.scene) return '';
    const href = o.look.ink ? ART.sceneInk : ART.scene;
    return `<defs><linearGradient id="fade" x1="0" x2="1"><stop offset="0" stop-color="${P.zone}" stop-opacity="1"/><stop offset="1" stop-color="${P.zone}" stop-opacity="0"/></linearGradient></defs>`
      + image(href, 620, 0, 180, 100) + `<rect x="620" y="0" width="70" height="100" fill="url(#fade)"/>`;
  };
  const status = (row, word, hint) => {
    const st = row.state;
    let out = `<rect x="0" y="0" width="4" height="100" fill="${P[st]}"/>`;
    if (st === 'new' && brand && word) out += stamp(13, 9, 22, BRUSH, s.doneStamp);
    else out += mark(st, 14, 15, 15, P[st], P.zone);
    out += T(40, 28, 16, word || o.look.words[st], P[st], { weight: 900 });
    out += label(14, 50, timeLabel(row, o.now, s));
    const where = row.computerName ? shortComputer(row.computerName) : '';
    if (brand) out += seal(14, 59, 18, row.seal || '?', P.fg, false, P.zone) + T(38, 74, 16, where, P.fg, { weight: 800 });
    else out += T(14, 74, 16, where, P.fg, { weight: 800 });
    if (hint) out += label(14, 94, hint, P[st]);
    else if (row.projectName) out += label(14, 94, wrap(row.projectName, 13, 116, 1)[0] || '');
    return out;
  };
  const X = 142;
  const block = (head, body, W = STRIP_W - X - 14) => {
    const size = gungseo ? 24 : 22;
    const heads = wrap(head, size, W, 2, gungseo);
    const bodies = body ? wrap(body, 17, W, heads.length > 1 ? 1 : 2) : [];
    const height = heads.length * 27 + bodies.length * 21;
    let y = Math.round((100 - height) / 2) + 20;
    let out = '';
    for (const line of heads) { out += T(X, y, size, line, P.fg, { weight: gungseo ? 400 : 800, font: titleFont }); y += 27; }
    y -= 2;
    for (const line of bodies) { out += T(X, y, 17, line, P.fg, { weight: 600 }); y += 21; }
    return out;
  };

  if (model.kind === 'offline') {
    b += T(16, 44, 22, s.naruOff, P.fg, { weight: 800, font: titleFont });
    b += lines(150, 44, s.naruNotRespondingLine, 17, 450, 2, 22);
    return b + scene();
  }

  if (model.kind === 'idle') {
    const c = model.counts;
    if (paints(o)) return b + painting(o, model.paintingOffset) + marksChip(model.marks, s);
    if (o.idleStrip === 'clock') {
      const d = new Date(o.now);
      b += T(16, 66, 44, `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, P.fg, { weight: 800 });
      b += T(150, 44, 17, s.monthDay(d.getMonth() + 1, d.getDate()), P.dim, { weight: 700 });
      b += T(150, 72, 17, s.summaryLine(c.wait, c.run, c.stop), P.fg, { weight: 700 });
      return b + scene();
    }
    const items = [['wait', o.look.words.wait, c.wait], ['run', brand ? s.onRiverBrand : o.look.words.run, c.run], ['stop', o.look.words.stop, c.stop], ['new', o.look.words.new, c.new]];
    let x = 16;
    for (const [state, word, n] of items) {
      b += mark(state, x, 17, 14, P[state], P.zone);
      const text = `${word} ${n}`;
      b += T(x + 20, 30, 17, text, n ? P[state] : P.dim, { weight: 800 });
      x += 20 + measure(text, 17) + 20;
    }
    b += T(x, 30, 17, `${brand ? s.todayBrand : s.todayPlain} ${c.today}`, P.dim, { weight: 700, font: brand ? titleFont : SANS });
    const top = model.top;
    if (top) {
      const head = (top.state === 'wait' && top.waitingFor) || top.deckHead || top.title || s.sessionFallback;
      b += label(16, 60, s.upNext, P[top.state]);
      b += title(96, 62, head, 500);
      const line = top.state === 'wait' ? (top.waitingDetail || nextOf(top, s)) : (top.deckLine || top.latest?.preview || nextOf(top, s));
      b += lines(96, 88, `${top.computerName ? shortComputer(top.computerName) + ' · ' : ''}${line || ''}`, 16, 500, 1, 20, P.dim, 600);
    } else {
      b += title(16, 70, brand ? s.calmStripBrand : s.calmStripPlain, 560);
    }
    return b + scene();
  }

  const row = model.row;
  const st = row.state;
  const head = (st === 'wait' && row.waitingFor) || row.deckHead || row.title || s.sessionFallback;
  const body = st === 'wait' ? (row.waitingDetail || '') : st === 'limit' && row.schedule ? s.scheduledAt(row.schedule) : (row.deckLine || row.statusLine || row.latest?.preview || (st === 'new' ? s.writingSummary : ''));
  const moreTag = model.more ? label(STRIP_W - 40, 16, `+${model.more}`, P.dim) : '';
  if (model.kind === 'banner') {
    b += status(row, st === 'new' ? s.justDone : o.look.words[st]) + block(head, body) + moreTag;
    b += `<rect x="0" y="97" width="${Math.round(STRIP_W * (model.remaining ?? 1))}" height="3" fill="${P[st]}" opacity="0.8"/>`;
    return b;
  }
  if (model.kind === 'sheet') {
    if (!paints(o)) return b + status(row, st === 'new' ? s.doneBadge : o.look.words[st]) + block(head, body) + moreTag;
    const SHEET = 600;
    b += painting(o, 0);
    b += `<defs><linearGradient id="sheetEdge" x1="0" x2="1"><stop offset="0" stop-color="${P.zone}" stop-opacity="1"/><stop offset="1" stop-color="${P.zone}" stop-opacity="0"/></linearGradient></defs>`;
    b += `<rect x="0" y="0" width="${SHEET}" height="100" fill="${P.zone}"/><rect x="${SHEET}" y="0" width="70" height="100" fill="url(#sheetEdge)"/>`;
    b += status(row, st === 'new' ? s.doneBadge : o.look.words[st]) + block(head, body, SHEET - X - 10);
    if (model.more) b += label(SHEET - 34, 16, `+${model.more}`, P.dim);
    return b;
  }
  return b + status(row, null, s.pressAgainOpen) + block(head, body);
}

function paints(o) {
  return !o.look.plain && Boolean(ART.strip?.length) && o.idleStrip !== 'count' && o.idleStrip !== 'clock';
}

function painting(o, offset = 0) {
  const n = ART.strip.length;
  const pic = ART.strip[(((stripPainting(o.now, n) + offset) % n) + n) % n];
  return `<image x="0" y="0" width="${STRIP_W}" height="100" preserveAspectRatio="none" href="${pic}" xlink:href="${pic}"/>`;
}

function marksChip(marks, s = deckStrings('ko')) {
  if (!marks || (!marks.wait && !marks.new)) return '';
  const P = HANJI;
  const parts = [marks.wait ? ['wait', `${s.words.wait} ${marks.wait}`] : null, marks.new ? ['new', `${s.doneBadge} ${marks.new}`] : null].filter(Boolean);
  let x = 18;
  let out = '';
  const width = parts.reduce((w, [, text]) => w + 22 + measure(text, 15) + 10, 6);
  out += `<rect x="10" y="9" width="${width}" height="26" rx="13" fill="${P.chip}" opacity="0.92"/>`;
  for (const [state, text] of parts) {
    out += `<circle cx="${x + 6}" cy="22" r="4.5" fill="${P[state]}"/>`;
    out += T(x + 16, 27, 15, text, P.fg, { weight: 800 });
    x += 22 + measure(text, 15) + 10;
  }
  return out;
}

function overlayOf(overlay, look) {
  if (!overlay) return '';
  const P = look.palette;
  const s = look.s || deckStrings('ko');
  const x0 = (overlay.column ?? (overlay.kind === 'bright' ? 0 : 1)) * 200 + 12;
  const w = 176;
  const word = overlay.kind === 'bright' ? s.brightOverlay(overlay.value) : overlay.muted ? s.mutedOverlay : s.volumeOverlay(overlay.value);
  const level = overlay.muted ? 0 : Math.max(0, Math.min(100, overlay.value));
  return `<rect x="${x0 - 6}" y="30" width="${w + 12}" height="52" rx="6" fill="${P.zone}" opacity="0.93"/>`
    + T(x0, 54, 17, word, P.fg, { weight: 800 })
    + `<rect x="${x0}" y="66" width="${w}" height="4" rx="2" fill="${P.rule}"/><rect x="${x0}" y="66" width="${Math.round(w * level / 100)}" height="4" rx="2" fill="${P.fg}"/>`;
}

/** The four slice images (200x100 each) for a strip model. With `joined` (patched DeckBridge,
 *  the default) they are four windows onto one 800x100 picture; otherwise four separate zones. */
function renderStrip(model, o) {
  if (o.joined !== false) {
    const body = stripJoined(model, o) + overlayOf(o.overlay, o.look);
    return [0, 1, 2, 3].map((i) => 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="100" viewBox="${i * 200} 0 200 100">${body}</svg>`));
  }
  return stripZones(model, o).map((body) => svg(200, 100, body));
}

module.exports = { lookOf, renderKey, renderSideKey, renderWindowKey, titleLines, renderHomeKey, renderUsageKey, renderStrip, stripJoined, stripPainting, nextOf, pagesOf, wrap, measure, span, ago, INK, HANJI, WORD };
