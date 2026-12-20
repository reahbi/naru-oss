'use strict';
// naru deck (M15, docs/specs/deck.md §6, §6.1.1, §21 · docs/specs/deck-universal.md):
// keys and strip slices as SVG.
//
// Sizes are device pixels (key 112, strip zone 176x112): what must be read at a glance
// is 16 or more, 13 is only for labels/tabs/hints learnt once (checked on the device, 2026-11-15).
// The strip is four 200x100 slices. With the stock DeckBridge the device shows only x 0-176
// of each (P0), so separate zones stay within x 12-164. With the patched DeckBridge (BGPIC,
// apps/deck/deckbridge) all 800 px show as one picture, so the joined layout crosses slices.

const fs = require('fs');
const path = require('path');
const { deckStrings } = require('./strings');
const { providerLogo } = require('./logos');
const { measureFontText, renderFontText } = require('./glyphs');

let ART = { keys: {}, keysInk: {}, panels: [], panelsInk: [] };
try { ART = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'art.json'), 'utf8')); } catch { /* art optional */ }
let KITTY_ART = null;
try { KITTY_ART = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'kitty-art.json'), 'utf8')); } catch { /* kitty art fallback optional */ }
const KEY_ART = ['boat', 'pine', 'peak', 'far', 'rock'];
// Window keys' icons (Fluent Emoji, MIT — assets/LICENSE-fluentui-emoji), 96 px PNG data URLs.
let WINDOW_ICONS = {};
try { WINDOW_ICONS = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'window-icons.json'), 'utf8')); } catch { /* icons optional */ }

const SANS = "Pretendard, 'Malgun Gothic', 'Apple SD Gothic Neo', sans-serif";
const BRUSH = "'Chosun Gungseo', Gungsuh, 'GungSeo', Batang, serif";

const INK = { name: 'ink', bg: '#1d1a16', card: '#24201b', fg: '#efe8da', dim: '#9a9184', wait: '#e0b354', run: '#8cbbdb', new: '#78c9a4', seen: '#9a9184', stop: '#d6a497', limit: '#bdb5bc', waitBg: '#1d1a16', newBg: '#1d1a16', stopBg: '#1d1a16', zone: '#15130f', rule: '#2e2a24', sel: '#f1e9d8', chip: '#15130f', primary: '#8cbbdb', accent: '#78c9a4' };
// Yellowed hanji colour (2026-11-15: a more yellowed look was asked for — colour only, no paper texture).
const HANJI = { name: 'hanji', bg: '#ecdcb0', card: '#f3e7c4', fg: '#23201b', dim: '#5a5242', wait: '#7d5508', run: '#244e6b', new: '#226a4f', seen: '#6e675b', stop: '#7e4138', limit: '#524a51', waitBg: '#ecdcb0', newBg: '#ecdcb0', stopBg: '#ecdcb0', zone: '#eadaad', rule: '#c9b688', sel: '#23201b', chip: '#f3e7c4', primary: '#244e6b', accent: '#a8392b' };
// Fallback palettes for older desktop apps that do not yet forward /api/deck/theme.
const KITTY_LIGHT = { name: 'kitty-light', bg: '#F5F7FC', card: '#FCFDFE', fg: '#3A3242', dim: '#6A6174', wait: '#B86E08', run: '#5A6FE0', new: '#D65C80', seen: '#837A90', stop: '#C84760', limit: '#7E5BC2', waitBg: '#FFF8EC', newBg: '#FFF3F7', stopBg: '#FFF2F4', zone: '#EEF2FA', rule: '#D5DCF2', sel: '#6B7FE8', chip: '#FCFDFE', primary: '#6B7FE8', accent: '#EB7D9B' };
const KITTY_DARK = { name: 'kitty-dark', bg: '#1B1926', card: '#252233', fg: '#F1EFF7', dim: '#A8A1B8', wait: '#F0B95B', run: '#8D9FF2', new: '#F294AE', seen: '#8E87A0', stop: '#F07C8E', limit: '#B69BF0', waitBg: '#2A2433', newBg: '#2C2133', stopBg: '#2E202B', zone: '#161420', rule: '#35314B', sel: '#F294AE', chip: '#252233', primary: '#8D9FF2', accent: '#F294AE' };
const WORD = deckStrings('ko').words;
// 일반 has no 수묵 metaphors (§6.1).
const WORD_PLAIN = deckStrings('ko').wordsPlain;

const HEX = /^#[0-9a-fA-F]{6}$/;
/** A theme palette from naru (§21), each colour checked; anything missing or odd falls back safely. */
function themePalette(from, fallback) {
  const out = { ...fallback, name: 'theme' };
  for (const key of Object.keys(fallback)) if (key !== 'name' && HEX.test(String(from?.[key] ?? ''))) out[key] = from[key];
  if (!HEX.test(String(from?.card ?? ''))) out.card = out.bg;
  if (!HEX.test(String(from?.primary ?? ''))) out.primary = out.run;
  if (!HEX.test(String(from?.accent ?? ''))) out.accent = out.new;
  return out;
}

/** Synthesizes a standard DeckTheme for kitty-coding when an older desktop app hasn't sent /api/deck/theme. */
function fallbackKittyTheme(activeTheme) {
  return {
    id: 'kitty-coding',
    sumuk: false,
    first: activeTheme.dark ? 'dark' : 'light',
    light: KITTY_LIGHT,
    dark: KITTY_DARK,
    corners: 'round',
    fonts: { heading: 'jua', body: 'gowun-dodum', brush: 'dongle' },
    words: {
      ko: { run: '꾹꾹이 중', seen: '낮잠 중', onRiver: '꾹꾹이 중', calm: '낮잠 중', calmStrip: '키보드가 조용해요', today: '냥이 일지' },
      en: { run: 'Typing', seen: 'Napping', onRiver: 'Typing paws', calm: 'Napping', calmStrip: 'All quiet on the desk', today: 'Kitty log' },
    },
    art: KITTY_ART ? { ...KITTY_ART, badge: KITTY_ART.badge || KITTY_ART.pawWhite } : undefined,
  };
}

/**
 * Which look draws now (§10, §21):
 * - style 'plain': dark monochrome, no seals/stamps/paintings.
 * - style 'theme': follows naru's active theme. 수묵 → 한지 / 먹 boards; any other theme →
 *   its palette, corner radius, catalog fonts, words, and auto-derived artwork.
 */
function lookOf(settings, hour = new Date().getHours(), fallbackTheme = null) {
  const s = settings || {};
  const plain = s.style === 'plain';
  const night = s.nightInk !== false && (hour >= 23 || hour < 7);
  const lang = s.lang || 'ko';
  const strings = deckStrings(lang, 'ko');

  let theme = s.style === 'theme' ? (s.theme || null) : null;
  if (!theme && !plain && fallbackTheme?.id === 'kitty-coding') {
    theme = fallbackKittyTheme(fallbackTheme);
  } else if (theme && theme.id === 'kitty-coding' && !theme.art && KITTY_ART) {
    // Backward-compat when an older hub server sends §21 palette-only payload without art/fonts/words.
    const fb = fallbackKittyTheme({ dark: theme.first === 'dark' });
    theme = {
      ...fb,
      ...theme,
      light: theme.light ? { ...fb.light, ...theme.light, card: theme.light.card || fb.light.card, primary: theme.light.primary || fb.light.primary, accent: theme.light.accent || fb.light.accent } : fb.light,
      dark: theme.dark ? { ...fb.dark, ...theme.dark, card: theme.dark.card || fb.dark.card, primary: theme.dark.primary || fb.dark.primary, accent: theme.dark.accent || fb.dark.accent } : fb.dark,
      corners: theme.corners || fb.corners,
      fonts: theme.fonts || fb.fonts,
      words: theme.words || fb.words,
      art: fb.art,
    };
  }

  if (theme && !theme.sumuk && theme.light && theme.dark) {
    const dark = night || theme.first === 'dark';
    const side = dark ? 'dark' : 'light';
    const palette = themePalette(theme[side], dark ? INK : HANJI);
    const customW = theme.words?.[lang === 'en' ? 'en' : 'ko'] || null;
    const words = customW
      ? { ...strings.wordsPlain, ...(customW.run ? { run: customW.run } : {}), ...(customW.seen ? { seen: customW.seen } : {}) }
      : strings.wordsPlain;
    const mergedStrings = customW
      ? {
          ...strings,
          words,
          ...(customW.onRiver ? { onRiverBrand: customW.onRiver } : {}),
          ...(customW.calm ? { calmBrand: customW.calm, calmPlain: customW.calm } : {}),
          ...(customW.calmStrip ? { calmStripBrand: customW.calmStrip, calmStripPlain: customW.calmStrip } : {}),
          ...(customW.today ? { todayBrand: customW.today, todayPlain: customW.today } : {}),
        }
      : strings;
    const corners = theme.corners === 'round' ? 'round' : theme.corners === 'square' ? 'square' : 'soft';
    const cardRx = corners === 'round' ? 14 : corners === 'square' ? 3 : 8;
    const art = theme.art || null;
    const stripList = art ? (dark ? (art.stripDark || art.strip) : art.strip) : null;
    const hasStripArt = Boolean(stripList?.length);
    return {
      plain: !hasStripArt,
      themed: true,
      themeId: theme.id || 'theme',
      corners,
      cardRx,
      words,
      s: mergedStrings,
      lang,
      palette,
      ink: dark,
      brand: false,
      titleFont: SANS,
      titleFontId: theme.fonts?.heading || null,
      bodyFontId: theme.fonts?.body || null,
      brushFontId: theme.fonts?.brush || null,
      gungseo: false,
      art,
    };
  }

  const ink = plain || s.ground === 'ink' || night;
  return {
    plain,
    themed: false,
    themeId: null,
    corners: 'square',
    cardRx: 3,
    words: plain ? strings.wordsPlain : strings.words,
    s: strings,
    lang,
    palette: ink ? INK : HANJI,
    ink,
    brand: !plain,
    titleFont: !plain && s.titleFont === 'gungseo' ? BRUSH : SANS,
    titleFontId: null,
    bodyFontId: null,
    brushFontId: null,
    gungseo: !plain && s.titleFont === 'gungseo',
    art: ART,
  };
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const svg = (w, h, body) => 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`);
const keySvg = (body, px = 144) => {
  const dim = Number.isFinite(px) && px >= 48 ? Math.round(px) : 144;
  return 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${dim}" height="${dim}" viewBox="0 0 112 112">${body}</svg>`);
};
// D0-2 measured thin fonts that benefit from a subtle 0.42px outline boost on 72px compact screens.
const THIN_FONTS = new Set(['gowun-dodum', 'gowun-batang', 'gungseo', 'chosun-gungseo', 'maruburi', 'nanum-myeongjo']);
const compactStroke = (fontId, compact) => (compact && fontId && THIN_FONTS.has(fontId) ? 0.42 : undefined);
function T(x, y, size, text, fill, { weight = 700, anchor = 'start', font = SANS, fontId = null, strokeWidth } = {}) {
  if (fontId) {
    const outlined = renderFontText(x, y, size, text, fill, { anchor, fontId, strokeWidth });
    if (outlined !== null) return outlined;
  }
  return `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="${esc(font)}" text-anchor="${anchor}">${esc(text)}</text>`;
}

/** Rough width of a string at a font size (or exact advance width when a theme fontId is loaded). */
// brush = 궁서 (Gungsuh is fixed-pitch: Hangul 1 em, Latin and space ½ em).
function measure(text, size, brush = false, fontId = null) {
  if (fontId) {
    const exact = measureFontText(text, size, fontId);
    if (exact !== null) return exact;
  }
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
function wrap(text, size, width, lines, brush = false, fontId = null) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const out = [];
  let line = '';
  const push = () => { if (line) out.push(line); line = ''; };
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (measure(next, size, brush, fontId) <= width) { line = next; continue; }
    if (line) push();
    if (measure(word, size, brush, fontId) <= width) { line = word; continue; }
    // A word longer than the line: cut it by characters.
    let piece = '';
    for (const ch of word) {
      if (measure(piece + ch, size, brush, fontId) > width) { out.push(piece); piece = ''; }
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
      if (measure(moved, size, brush, fontId) <= width) { out[out.length - 2] = prev.slice(0, -1).join(' '); out[out.length - 1] = moved; }
    }
  }
  if (out.length <= lines) return out;
  const kept = out.slice(0, lines);
  let last = kept[lines - 1];
  while (last && measure(`${last}…`, size, brush, fontId) > width) last = [...last].slice(0, -1).join('');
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

/** Every line of a key's title (standard: 3 lines at 16px; compact 72px: 2 lines at 22px). */
function titleLines(row, look, o = null) {
  const s = look.s || deckStrings('ko');
  const compact = o?.density === 'compact';
  const fontSize = compact ? 22 : 16;
  const maxW = compact ? 96 : 94;
  return wrap(row.deckHead || row.title || row.projectName || s.sessionFallback, fontSize, maxW, 99, look.gungseo, look.titleFontId);
}

/** Circular themed done badge: uses the pack's boat/emblem silhouette if derived, else a clean checkmark. */
function doneBadge(x, y, size, look) {
  const P = look.palette;
  const fill = P.accent || P.new;
  const emblem = look.art?.badge || look.art?.pawWhite;
  const r = Math.round(size / 2);
  if (emblem && size >= 20) {
    return `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${r}" fill="${fill}"/>${image(emblem, x + 4, y + 4, size - 8, size - 8)}`;
  }
  return `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${r}" fill="${fill}"/><path d="M${x + size * 0.27} ${y + size * 0.52} l${size * 0.16} ${size * 0.16} l${size * 0.31} ${-size * 0.34}" stroke="#FFFFFF" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
}

/** Computer seal pill matching the active theme's corner style and primary colour. */
function themedSeal(x, y, size, text, look, filled) {
  const P = look.palette;
  const rx = look.corners === 'round' ? Math.round(size * 0.32) : look.corners === 'square' ? 2 : 5;
  const primary = P.primary || P.run;
  return `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${rx}" fill="${filled ? primary : P.zone}" stroke="${primary}" stroke-width="1.6"/>${T(x + size / 2, y + size * 0.72, size * 0.58, text, filled ? '#FFFFFF' : primary, { weight: 700, anchor: 'middle', fontId: look.titleFontId })}`;
}

function themedCardFrame(look, stroke, strokeWidth = 1.6) {
  const P = look.palette;
  return `<rect x="2.5" y="2.5" width="107" height="107" rx="${look.cardRx || 8}" fill="${P.card || P.bg}" stroke="${stroke || P.rule}" stroke-width="${strokeWidth}"/>`;
}

// ── Theme-agnostic project identity helpers (Option A: key bottom nameplate + strip pill) ──

const PROJECT_HUES = [212, 154, 282, 28, 344, 184, 240, 86];

function parseHexRgb(hex) {
  const clean = String(hex || '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [0, 0, 0];
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r, g, b) {
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

function mixHex(a, b, ratioA) {
  const ca = parseHexRgb(a);
  const cb = parseHexRgb(b);
  return rgbToHex(
    ca[0] * ratioA + cb[0] * (1 - ratioA),
    ca[1] * ratioA + cb[1] * (1 - ratioA),
    ca[2] * ratioA + cb[2] * (1 - ratioA),
  );
}

function relLuminance(hex) {
  const lin = parseHexRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(a, b) {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

function projectNameOf(row) {
  const name = String(row?.projectName ?? '').replace(/\s+/g, ' ').trim();
  return name || '';
}

/**
 * Derives WCAG-readable project badge & nameplate colors automatically from any active theme.
 * Works identically for Sumuk (hanji/ink), plain, kitty-coding, and any future custom theme pack.
 */
function projectAccent(name, look) {
  const P = look.palette;
  const surface = look.themed ? (P.card || P.bg) : P.bg;
  const dark = Boolean(look.ink || relLuminance(surface) < 0.35);
  let hash = 2166136261;
  for (const ch of String(name || '').toLowerCase()) {
    hash ^= ch.codePointAt(0);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const hue = PROJECT_HUES[hash % PROJECT_HUES.length];

  let pillBg;
  let pillFg;
  if (dark) {
    pillFg = '#16130F';
    let l = 0.72;
    pillBg = hslToHex(hue, 0.50, l);
    while (contrastRatio(pillBg, pillFg) < 6.0 && l < 0.88) {
      l += 0.03;
      pillBg = hslToHex(hue, 0.50, l);
    }
  } else {
    pillFg = '#FFFFFF';
    let l = 0.36;
    pillBg = hslToHex(hue, 0.48, l);
    while (contrastRatio(pillBg, pillFg) < 4.8 && l > 0.22) {
      l -= 0.03;
      pillBg = hslToHex(hue, 0.48, l);
    }
  }

  // Nameplate bar background harmonizes with the active theme's own surface & zone tokens.
  const barBg = dark
    ? mixHex(P.fg, surface, 0.10)
    : (look.themed && P.zone && P.zone.toLowerCase() !== surface.toLowerCase()
      ? mixHex(P.fg, P.zone, 0.03)
      : mixHex(P.fg, surface, 0.07));
  const pillRx = look.corners === 'round' ? 11 : look.corners === 'soft' ? 6 : 4;
  return { pillBg, pillFg, barBg, barAccent: pillBg, pillRx };
}

/** Fits one line inside maxW, stepping down once from maxSize to minSize before truncating with …. */
function fitOneLine(text, maxSize, minSize, maxW, fontId = null) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return { size: maxSize, text: '' };
  if (measure(clean, maxSize, false, fontId) <= maxW) return { size: maxSize, text: clean };
  if (measure(clean, minSize, false, fontId) <= maxW) return { size: minSize, text: clean };
  return { size: minSize, text: wrap(clean, minSize, maxW, 1, false, fontId)[0] || clean };
}

/** Option A bottom project nameplate for 112x112 (and 72px compact) keys, clipped inside themed card corners. */
function renderKeyProjectBar(projectName, look, { compact = false } = {}) {
  if (!projectName) return '';
  const { palette: P, themed, cardRx, bodyFontId } = look;
  const { barBg, barAccent } = projectAccent(projectName, look);
  const y = compact ? 81 : 84;
  const h = 112 - y;
  const roundInset = themed && (cardRx || 0) >= 12 ? 3 : 0;
  const accentX = themed ? 3.5 : 0;
  const textX = accentX + 7 + roundInset;
  const maxW = 112 - textX - (themed ? 6 + roundInset : 6);
  const fit = fitOneLine(projectName, compact ? 17 : 15, compact ? 15 : 13.5, maxW, bodyFontId);
  const baseline = compact ? 103 : 103;
  const inner = `<rect x="0" y="${y}" width="112" height="${h}" fill="${barBg}"/>`
    + `<rect x="0" y="${y}" width="112" height="1.5" fill="${P.rule}"/>`
    + `<rect x="${accentX}" y="${y}" width="5" height="${h}" fill="${barAccent}"/>`
    + T(textX, baseline, fit.size, fit.text, P.fg, { weight: 800, fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
  if (!themed) return inner;
  const clipRx = Math.max(1, (cardRx || 8) - 1);
  return `<defs><clipPath id="naru-pbar"><rect x="3.5" y="3.5" width="105" height="105" rx="${clipRx}"/></clipPath></defs><g clip-path="url(#naru-pbar)">${inner}</g>`;
}

/** Option A project badge pill for wide strip, 4-zone strip, and Neo info bar. */
function renderProjectPill(x, y, projectName, look, { height = 24, fontSize = 16, maxWidth = 320 } = {}) {
  if (!projectName) return { svg: '', width: 0 };
  const { bodyFontId } = look;
  const { pillBg, pillFg, pillRx } = projectAccent(projectName, look);
  const padX = fontSize <= 12 ? 6 : 10;
  const text = wrap(projectName, fontSize, Math.max(24, maxWidth - padX * 2), 1, false, bodyFontId)[0] || '';
  if (!text) return { svg: '', width: 0 };
  const width = Math.min(maxWidth, Math.round(measure(text, fontSize, false, bodyFontId) + padX * 2));
  const rx = Math.min(Math.round(height / 2), pillRx);
  const baseline = Math.round(y + height * 0.72);
  const svgOut = `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${rx}" fill="${pillBg}"/>`
    + T(x + padX, baseline, fontSize, text, pillFg, { weight: 800, fontId: bodyFontId });
  return { svg: svgOut, width };
}

function renderKey(row, o) {
  const { palette: P, brand, titleFont, titleFontId, bodyFontId, gungseo, themed, cardRx } = o.look;
  const s = o.look.s || deckStrings('ko');
  const compact = o.density === 'compact';
  const keyPx = o.keyPx;
  const keyArtMap = themed
    ? (o.look.art ? (o.look.ink ? (o.look.art.keysDark || o.look.art.keys) : o.look.art.keys) : null)
    : (brand ? (o.look.ink ? ART.keysInk : ART.keys) : null);
  const art = (i) => image(keyArtMap ? keyArtMap[KEY_ART[i % KEY_ART.length]] : null, 0, 0, 112, 112);

  if (o.offline) {
    return keySvg(`<rect width="112" height="112" fill="${P.bg}"/>${art(o.index)}${o.index === 1 ? `<rect x="10" y="76" width="92" height="26" rx="${themed ? Math.min(10, cardRx) : 3}" fill="${P.chip}" opacity="0.94"/>${T(56, 94, compact ? 16 : 13, s.naruOff, P.fg, { anchor: 'middle', weight: 800, fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) })}` : ''}`, keyPx);
  }
  if (o.more) {
    let b = `<rect width="112" height="112" fill="${P.bg}"/>`;
    if (themed) b += themedCardFrame(o.look, P.rule, 1.6);
    b += T(56, compact ? 58 : 56, compact ? 36 : 28, `+${o.more}`, themed ? (P.primary || P.fg) : P.fg, { anchor: 'middle', weight: 800, fontId: titleFontId });
    b += T(56, compact ? 90 : 84, compact ? 15 : 13, s.moreKnobHint, P.dim, { anchor: 'middle', weight: 700, fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
    return keySvg(b, keyPx);
  }
  if (!row) return keySvg(`<rect width="112" height="112" fill="${P.bg}"/>${art(o.index)}`, keyPx);

  const st = row.state;
  const project = projectNameOf(row);
  const bg = themed ? (P.card || P.bg) : P.bg;
  let b = `<rect width="112" height="112" fill="${P.bg}"/>`;
  if (themed) {
    const borderCol = st === 'wait' ? P.wait : st === 'new' ? (P.accent || P.new) : st === 'stop' ? P.stop : st === 'run' ? (P.primary || P.run) : P.rule;
    b += themedCardFrame(o.look, borderCol, st === 'new' || st === 'wait' ? (compact ? 3 : 2.4) : 1.8);
  }

  if (compact) {
    // 72px compact density (D0-2): bold 1-line header + 2-line 22px title (14.1px physical at 72px) + optional bottom project nameplate.
    const topY = project ? 5 : 7;
    const sealSz = project ? 20 : 22;
    if (themed) b += themedSeal(8, topY, sealSz, row.seal || '?', o.look, row.isHub);
    else if (brand) b += seal(8, topY, sealSz, row.seal || '?', P.fg, row.isHub, bg);
    else b += T(8, topY + 17, 15, row.computerName ? shortComputer(row.computerName) : '', P.dim, { weight: 800 });

    if (st === 'wait') {
      b += `<rect x="46" y="${topY}" width="58" height="${sealSz}" rx="${themed ? Math.min(10, cardRx) : 3}" fill="${themed ? P.wait : P.fg}"/>` + T(75, topY + 16, 15, s.replyBadge, themed ? '#FFFFFF' : bg, { weight: 800, anchor: 'middle', fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, true) });
    } else if (st === 'new' && themed) {
      b += doneBadge(80, topY - 1, sealSz + 2, o.look);
    } else if (st === 'new' && brand) {
      b += stamp(81, topY - 1, sealSz + 1, BRUSH, s.doneStamp);
    } else {
      const word = o.look.words[st];
      b += T(104, topY + 16, 15, word, P[st], { weight: 800, anchor: 'end', fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, true) });
    }

    const all = titleLines(row, o.look, { density: 'compact' });
    const offset = Math.min(o.titleOffset || 0, Math.max(0, all.length - 2));
    const titleY0 = project ? 49 : 58;
    const titleStep = project ? 24 : 28;
    all.slice(offset, offset + 2).forEach((line, i) => {
      b += T(8, titleY0 + i * titleStep, 22, line, P.fg, { weight: gungseo ? 400 : 800, font: titleFont, fontId: titleFontId, strokeWidth: compactStroke(titleFontId, true) });
    });
    if (all.length > 2) b += `<path d="M96 ${project ? 73 : 99} l6 6 l6 -6 z" fill="${P.dim}" opacity="${offset + 2 >= all.length ? 0.35 : 0.9}"/>`;
    if (project) b += renderKeyProjectBar(project, o.look, { compact: true });
    if (o.selected) b += `<rect x="2" y="2" width="108" height="108" rx="${themed ? cardRx : 6}" fill="none" stroke="${P.sel}" stroke-width="4"/>`;
    if (o.dimmed) b += `<rect width="112" height="112" fill="${P.bg}" opacity="0.5"/>`;
    return keySvg(b, keyPx);
  }

  const topY = project ? 6 : 7;
  const sealSz = project ? 19 : 20;
  if (themed) b += themedSeal(8, topY, sealSz, row.seal || '?', o.look, row.isHub);
  else if (brand) b += seal(8, topY, sealSz, row.seal || '?', P.fg, row.isHub, bg);
  else b += T(9, topY + 15, 13, row.computerName ? shortComputer(row.computerName) : '', P.dim, { weight: 800 });

  if (st === 'wait') {
    b += `<rect x="52" y="${topY}" width="52" height="${sealSz}" rx="${themed ? Math.min(10, cardRx) : 3}" fill="${themed ? P.wait : P.fg}"/>` + T(78, topY + 14, 13, s.replyBadge, themed ? '#FFFFFF' : bg, { weight: 800, anchor: 'middle', fontId: bodyFontId });
  } else if (st === 'new' && themed) {
    b += doneBadge(83, topY - 1, sealSz + 2, o.look);
  } else if (st === 'new' && brand) {
    b += stamp(83, topY - 1, sealSz + 1, BRUSH, s.doneStamp);
  } else {
    const word = o.look.words[st];
    const w = measure(word, 13, false, bodyFontId);
    // A long word ("잔잔한 물") leaves no room for the mark beside the seal: the word alone.
    if (103 - w - 15 >= 34) b += mark(st, 103 - w - 15, topY + 5, 12, P[st], bg);
    b += T(103, topY + 15, 13, word, P[st], { weight: 800, anchor: 'end', fontId: bodyFontId });
  }
  // Option A: 2 visible title lines above the fixed bottom project nameplate (3 lines when no projectName).
  const maxLines = project ? 2 : 3;
  const all = titleLines(row, o.look);
  const offset = Math.min(o.titleOffset || 0, Math.max(0, all.length - maxLines));
  const titleY0 = project ? 46 : 50;
  all.slice(offset, offset + maxLines).forEach((line, i) => { b += T(9, titleY0 + i * 20, 16, line, P.fg, { weight: gungseo ? 400 : 800, font: titleFont, fontId: titleFontId }); });
  if (all.length > maxLines) b += `<path d="M98 ${project ? 74 : 100} l5 6 l5 -6 z" fill="${P.dim}" opacity="${offset + maxLines >= all.length ? 0.35 : 0.9}"/>`;
  if (project) b += renderKeyProjectBar(project, o.look, { compact: false });
  if (o.selected) b += `<rect x="1.5" y="1.5" width="109" height="109" rx="${themed ? cardRx : 6}" fill="none" stroke="${P.sel}" stroke-width="3"/>`;
  if (o.dimmed) b += `<rect width="112" height="112" fill="${P.bg}" opacity="0.5"/>`;
  return keySvg(b, keyPx);
}

/** Back key on knobless decks (Mini, Neo, MK.2, XL): leaves the naru profile back to the user's main screen.
 *  Naru Surface key: always follows the active naru theme. */
function renderBackKey(o) {
  const { palette: P, themed, titleFontId, bodyFontId } = o.look;
  const s = o.look.s || deckStrings('ko');
  const compact = o.density === 'compact';
  const keyPx = o.keyPx;
  const accent = themed ? (P.primary || P.fg) : P.fg;
  let b = `<rect width="112" height="112" fill="${P.bg}"/>`;
  if (themed) b += themedCardFrame(o.look, P.rule, 1.8);
  // Crisp left-return arrow vector (no font dependency)
  b += `<path d="M68 38 H38 M48 26 L36 38 L48 50" stroke="${accent}" stroke-width="${compact ? 5.5 : 4.5}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
  b += T(56, compact ? 84 : 78, compact ? 20 : 17, s.backAction, P.fg, { weight: 800, anchor: 'middle', fontId: titleFontId, strokeWidth: compactStroke(titleFontId, compact) });
  if (!compact) b += T(56, 98, 13, s.backHint, P.dim, { weight: 700, anchor: 'middle', fontId: bodyFontId });
  return keySvg(b, keyPx);
}

/** The "naru" key on the user's own Elgato main screen: enters the naru profile.
 *  Follows the active theme's derived home artwork (character/boat/landscape) or themed card. */
function renderHomeKey(counts, o) {
  const { palette: P, brand, ink, themed, cardRx, brushFontId, titleFontId, bodyFontId } = o.look;
  const s = o.look.s || deckStrings('ko');
  const compact = o.density === 'compact';
  const keyPx = o.keyPx;
  const c = counts || { wait: 0, new: 0, run: 0 };
  let b = `<rect width="112" height="112" fill="${P.bg}"/>`;

  if (themed) {
    const homeImg = o.look.art ? (ink ? (o.look.art.homeDark || o.look.art.home) : o.look.art.home) : null;
    if (homeImg) {
      b += image(homeImg, 0, 0, 112, 112);
      b += `<defs><linearGradient id="foot" x1="0" y1="0" x2="0" y2="1"><stop offset="0.60" stop-color="${P.bg}" stop-opacity="0"/><stop offset="0.88" stop-color="${P.bg}" stop-opacity="0.94"/></linearGradient></defs><rect width="112" height="112" fill="url(#foot)"/>`;
      b += T(56, 102, compact ? 24 : 20, s.brandWordmark, P.fg, { weight: 700, anchor: 'middle', fontId: brushFontId || titleFontId });
    } else {
      const primary = P.primary || P.run;
      const accent = P.accent || P.new;
      b += themedCardFrame(o.look, primary, 2);
      b += `<rect x="20" y="18" width="72" height="6" rx="3" fill="${primary}" opacity="0.75"/>`;
      b += `<circle cx="32" cy="88" r="4" fill="${accent}" opacity="0.7"/><circle cx="80" cy="88" r="4" fill="${primary}" opacity="0.55"/>`;
      b += T(56, 66, compact ? 30 : 26, s.brandWordmark, P.fg, { weight: 800, anchor: 'middle', fontId: brushFontId || titleFontId });
    }
    if (o.offline) return keySvg(b + T(56, 22, compact ? 15 : 12, s.offline, P.dim, { weight: 800, anchor: 'middle', fontId: bodyFontId }), keyPx);
    const n = c.wait || 0;
    if (n) b += `<circle cx="90" cy="21" r="${compact ? 16 : 14}" fill="${P.accent || P.wait}"/>${T(90, compact ? 28 : 27, n > 9 ? (compact ? 16 : 14) : (compact ? 21 : 18), String(n), '#FFFFFF', { weight: 800, anchor: 'middle', fontId: titleFontId })}`;
    return keySvg(b, keyPx);
  }

  if (brand) b += image(ink ? ART.keysInk?.boat : ART.keys?.boat, 0, -8, 112, 112);
  b += `<defs><linearGradient id="foot" x1="0" y1="0" x2="0" y2="1"><stop offset="0.45" stop-color="${P.bg}" stop-opacity="0"/><stop offset="0.8" stop-color="${P.bg}" stop-opacity="0.95"/></linearGradient></defs><rect width="112" height="112" fill="url(#foot)"/>`;
  b += T(56, 101, compact ? 25 : 22, s.brandWordmark, P.fg, { weight: 700, anchor: 'middle', font: BRUSH });
  if (o.offline) return keySvg(b + T(56, 22, compact ? 15 : 13, s.offline, P.dim, { weight: 800, anchor: 'middle' }), keyPx);
  const n = c.wait || 0;
  if (n) b += `<g transform="rotate(-6 92 20)"><rect x="77" y="5" width="30" height="30" rx="3" fill="#a8392b"/>${T(92, 27, n > 9 ? 15 : 19, String(n), '#f6e7d8', { weight: 800, anchor: 'middle' })}</g>`;
  return keySvg(b, keyPx);
}

/**
 * A window key (§9.2): shown only while its program runs.
 * Boundary rule (deck-universal §9): PC shortcut keys (app · desktop · window) stay strictly
 * separate from naru's active theme. Optional `settings.bg` lets OSS users match their own
 * main-screen icon palette (default: WINDOW_PAPER).
 */
const WINDOW_PAPER = '#ecdcb0';
function windowTextColor(bgHex) {
  const r = parseInt(bgHex.slice(1, 3), 16) || 0;
  const g = parseInt(bgHex.slice(3, 5), 16) || 0;
  const b = parseInt(bgHex.slice(5, 7), 16) || 0;
  return (r * 0.299 + g * 0.587 + b * 0.114) < 140 ? '#f1efe9' : '#23201b';
}
function renderWindowKey(settings, open, o = null) {
  const keyPx = o?.keyPx;
  if (!open) return keySvg('<rect width="112" height="112" fill="#000"/>', keyPx);
  const s = settings || {};
  const label = String(s.label || String(s.process || '').replace(/^"|"$/g, '').split(/[\\/]/).pop().replace(/\.exe$/i, '')).trim();
  const icon = WINDOW_ICONS[s.icon] || WINDOW_ICONS.stethoscope;
  const bg = HEX.test(String(s.bg ?? '')) ? s.bg : WINDOW_PAPER;
  const fg = windowTextColor(bg);
  let b = `<rect width="112" height="112" fill="${bg}"/>`;
  b += image(icon, 33, 21, 46, 46);
  b += T(56, 97, label.length > 5 ? 13 : 16, label, fg, { weight: 800, anchor: 'middle' });
  return keySvg(b, keyPx);
}

// ── The plan-usage key (§20.2–§20.5): Claude · Gemini · Codex ─────────────────────────────

const USAGE_WARN = 70;
const PROVIDER_NAMES = { claude: 'Claude', gemini: 'Gemini', codex: 'Codex' };

/** The list the deck draws: [{ provider, name, plan, usage }]. An older desktop app sends Claude's reading alone. */
function usageList(value) {
  if (Array.isArray(value)) return value.filter((item) => item && item.usage);
  if (value && (value.fiveHour || value.weekly || value.models?.length)) return [{ provider: 'claude', name: 'Claude', plan: null, usage: value }];
  return [];
}

/** Short names for model windows: Claude & GPT → C·GPT, 30d → 30일, Gemini 4 Argon → Argon. */
function windowName(name, s) {
  const n = String(name || '').trim();
  if (/claude.*gpt/i.test(n)) return 'C·GPT';
  const days = n.match(/^(\d+)d$/);
  if (days) return s.daysWindow(Number(days[1]));
  return n.replace(/^Gemini \d+(\.\d+)? /i, '').slice(0, 7) || '—';
}

/** Every window an AI has, in order: 5 hours, the week, then its model windows. Missing ones are left out. */
function usageWindows(u, s) {
  const out = [];
  if (u?.fiveHour) out.push([s.fiveHour, u.fiveHour]);
  if (u?.weekly) out.push([s.weekly, u.weekly]);
  for (const m of u?.models || []) out.push([windowName(m.name, s), m]);
  return out.filter(([, w]) => Number.isFinite(Number(w?.usedPct)));
}

/**
 * The one window the summary row shows (§20.5): the fuller of 5 hours / week; a model window
 * (Fable, a Gemini model group) only once it is past 70% and fuller still; with neither base
 * window (Codex free: one 30-day window), the fullest there is.
 */
function usageHeadline(u, s) {
  const fullest = (list) => list.reduce((a, c) => (Number(c[1].usedPct) > Number(a[1].usedPct) ? c : a));
  const base = [];
  if (u?.fiveHour) base.push([s.fiveHour, u.fiveHour]);
  if (u?.weekly) base.push([s.weekly, u.weekly]);
  const models = (u?.models || []).map((m) => [windowName(m.name, s), m]);
  if (!base.length) return models.length ? fullest(models) : null;
  const main = fullest(base);
  const hot = models.filter(([, m]) => m.usedPct >= USAGE_WARN && m.usedPct > main[1].usedPct);
  return hot.length ? fullest(hot) : main;
}

function usageBar(x, y, w, h, pct, P) {
  const color = usageColor(pct, P);
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${P.rule}"/><rect x="${x}" y="${y}" width="${Math.max(pct ? h : 0, Math.round(w * Math.min(pct, 100) / 100))}" height="${h}" rx="${h / 2}" fill="${color}"/>`;
}
const usageColor = (pct, P) => (pct >= 90 ? P.stop : pct >= USAGE_WARN ? P.wait : P.fg);
const pctText = (pct, s) => (pct >= 100 ? s.usedUp : `${pct}%`);

/**
 * The plan-usage key. o.usagePage: -1 (or none) = every AI on one key, a row each;
 * 0..n-1 = that AI with all its windows (each press of the key moves on, §20.2).
 */
function renderUsageKey(value, o, now = Date.now()) {
  const { palette: P, themed, titleFontId, bodyFontId } = o.look;
  const s = o.look.s || deckStrings('ko');
  const keyPx = o.keyPx;
  const list = usageList(value);
  let b = `<rect width="112" height="112" fill="${P.bg}"/>`;
  if (themed) b += themedCardFrame(o.look, P.rule, 1.6);
  if (!list.length) return keySvg(b + T(56, 62, 16, s.usageEmpty, P.dim, { weight: 800, anchor: 'middle', fontId: bodyFontId }), keyPx);
  const page = Number.isInteger(o.usagePage) && o.usagePage >= 0 && o.usagePage < list.length ? o.usagePage : -1;

  if (page < 0) {
    // One row per AI: mark · window · % · bar. Rows sit 34 px apart (three fill the key).
    const gap = 34;
    const top = 8 + Math.round(((3 - Math.min(list.length, 3)) * gap) / 2);
    list.slice(0, 3).forEach((item, k) => {
      const y = top + k * gap;
      b += providerLogo(item.provider, 8, y + 4, 15, P.fg);
      const h = usageHeadline(item.usage, s);
      if (!h) { b += T(29, y + 17, 13, '—', P.dim, { fontId: bodyFontId }); return; }
      const pct = Math.round(Number(h[1].usedPct));
      b += T(29, y + 17, 13, h[0], pct >= USAGE_WARN ? usageColor(pct, P) : P.dim, { weight: 800, fontId: bodyFontId });
      b += T(102, y + 17, 15, pctText(pct, s), usageColor(pct, P), { weight: 800, anchor: 'end', fontId: titleFontId });
      b += usageBar(29, y + 25, 73, 5, pct, P);
    });
    return keySvg(b, keyPx);
  }

  // One AI, every window it has (1–4 rows), which one of the list in dots at the top right.
  const item = list[page];
  const rows = usageWindows(item.usage, s).slice(0, 4);
  b += providerLogo(item.provider, 9, 7, 16, P.fg);
  b += T(30, 20, 14, item.name || PROVIDER_NAMES[item.provider] || item.provider, P.fg, { weight: 800, fontId: titleFontId });
  list.forEach((_, k) => { b += `<circle cx="${103 - (list.length - 1 - k) * 8}" cy="15" r="2.6" fill="${k === page ? P.fg : P.dim}" opacity="${k === page ? 1 : 0.45}"/>`; });
  const n = rows.length;
  if (!n) return keySvg(b + T(56, 66, 13, s.usageEmpty, P.dim, { weight: 800, anchor: 'middle', fontId: bodyFontId }), keyPx);
  const gap = n >= 4 ? 21 : n === 3 ? 25 : 30;
  const top = n === 1 ? 40 : 30;
  rows.forEach(([name, w], k) => {
    const y = top + k * gap;
    const pct = Math.round(Number(w.usedPct));
    b += T(10, y + 12, n >= 3 ? 13 : 14, name, P.fg, { weight: 800, fontId: bodyFontId });
    b += T(102, y + 12, n >= 3 ? 14 : 16, pctText(pct, s), usageColor(pct, P), { weight: 800, anchor: 'end', fontId: titleFontId });
    b += usageBar(10, y + 17, 92, n >= 4 ? 4 : 5, pct, P);
  });
  if (n <= 2) {
    // A paid plan names itself; a free one says nothing (§20.7).
    if (n === 1 && item.plan && !/^free$/i.test(item.plan)) b += T(10, 84, 13, s.planLabel(item.plan), P.dim, { weight: 700, fontId: bodyFontId });
    // A used-up window: when it comes back; otherwise when the last row (the week) starts again.
    const [, w] = rows.find(([, x]) => Number(x.usedPct) >= 100) || rows[rows.length - 1];
    const reset = Date.parse(w.resetsAt || '');
    if (Number.isFinite(reset)) {
      const d = new Date(Math.round(reset / 3_600_000) * 3_600_000);
      const hh = String(d.getHours()).padStart(2, '0');
      const line = Number(w.usedPct) >= 100 ? s.backAt(d.getMonth() + 1, d.getDate(), hh) : s.resetAt(s.weekdays[d.getDay()], hh);
      b += T(56, 104, 13, line, P.dim, { weight: 700, anchor: 'middle', fontId: bodyFontId });
    }
  }
  return keySvg(b, keyPx);
}

function renderSideKey(slot, o) {
  const { palette: P, brand, themed, cardRx, titleFontId, bodyFontId } = o.look;
  const s = o.look.s || deckStrings('ko');
  const keyPx = o.keyPx;
  let b = `<rect width="112" height="112" fill="${P.bg}"/>`;
  if (themed) b += themedCardFrame(o.look, P.rule, 1.6);
  const center = (y, size, text, color, weight = 800, font = SANS, fontId = bodyFontId) => T(56, y, size, text, color, { weight, anchor: 'middle', font, fontId });
  if (slot === 'top') {
    if (o.picked) {
      if (o.fromSide) return keySvg(b + center(52, 24, s.openAction, P.new, 800, SANS, titleFontId) + center(80, 13, s.pressAgain, P.dim) + center(97, 13, s.naruOpenLine, P.dim), keyPx);
      return keySvg(b + center(44, 16, s.fromDeck, P.fg, 800, SANS, bodyFontId) + center(72, 24, s.hideAction, P.fg, 800, SANS, titleFontId) + center(98, 13, s.staysInNaru, P.dim), keyPx);
    }
    const c = o.counts || { wait: 0, new: 0, run: 0 };
    const run = c.run || 0;
    const see = (c.wait || 0) + (c.new || 0);
    if (!run && !see) return keySvg(b + center(52, 20, brand || themed ? s.calmBrand : s.calmPlain, P.dim, 700, brand ? o.look.titleFont : SANS, titleFontId) + center(80, 13, s.noWaitingWork, P.dim), keyPx);
    const row = (y, word, n, color) => T(12, y, 16, word, color, { weight: 800, fontId: bodyFontId }) + T(100, y + 1, 24, String(n), color, { weight: 800, anchor: 'end', fontId: titleFontId });
    b += row(40, s.workingRow, run, run ? P.run : P.dim);
    b += `<rect x="12" y="52" width="88" height="1" fill="${P.rule}"/>`;
    b += row(78, s.toSeeRow, see, c.wait ? P.wait : see ? P.new : P.dim);
    b += center(102, 13, s.pressFirstToSee, P.dim, 700);
    return keySvg(b, keyPx);
  }
  if (o.picked) {
    if (themed) {
      b += `<rect x="20" y="16" width="72" height="62" rx="${Math.min(16, (cardRx || 8) + 2)}" fill="${P.accent || P.stop}"/>${T(56, 56, s.archiveSeal.length > 2 ? 19 : 24, s.archiveSeal, '#FFFFFF', { weight: 700, anchor: 'middle', fontId: titleFontId })}`;
      return keySvg(b + center(100, 13, s.toNaruArchive, P.dim, 700), keyPx);
    }
    b += `<g transform="rotate(-5 56 48)"><rect x="24" y="16" width="64" height="64" rx="5" fill="#a8392b"/>${T(56, 59, s.archiveSeal.length > 2 ? 20 : 26, s.archiveSeal, '#f6e7d8', { weight: 700, anchor: 'middle', font: BRUSH })}</g>`;
    return keySvg(b + center(102, 13, s.toNaruArchive, P.dim, 700), keyPx);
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
  const { brand, themed, titleFont, titleFontId, bodyFontId, gungseo } = o.look;
  const s = o.look.s || deckStrings('ko');
  const headSize = gungseo ? 26 : 23;
  const head = (x, y, text, lines = 2) => wrap(text, headSize, 152, lines, gungseo, titleFontId).map((line, i) => T(x, y + i * (headSize + 3), headSize, line, P.fg, { weight: gungseo ? 400 : 800, font: titleFont, fontId: titleFontId })).join('');
  const body = (x, y, text, lines = 4) => wrap(text, 17, 152, lines, false, bodyFontId).map((line, i) => T(x, y + i * 21, 17, line, P.fg, { weight: 600, fontId: bodyFontId })).join('');
  const label = (x, y, text, color = P.dim) => T(x, y, 13, text, color, { weight: 800, fontId: bodyFontId });
  const who = (x, y, row) => {
    const where = row.computerName ? shortComputer(row.computerName) : '';
    if (themed) return themedSeal(x, y - 15, 19, row.seal || '?', o.look, false) + T(x + 26, y, 16, where, P.fg, { weight: 800, fontId: bodyFontId });
    if (brand) return seal(x, y - 15, 19, row.seal || '?', P.fg, false, P.zone) + T(x + 26, y, 16, where, P.fg, { weight: 800 });
    return T(x, y, 16, where, P.fg, { weight: 800, fontId: bodyFontId });
  };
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
      zones[0] += label(12, 32, o.look.words.wait) + T(12, 72, 30, String(c.wait), P.wait, { weight: 800, fontId: titleFontId });
      zones[1] += T(12, 70, 40, `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, P.fg, { weight: 800, fontId: titleFontId });
      zones[2] += body(12, 58, s.monthDay(d.getMonth() + 1, d.getDate()), 1);
      zones[3] += label(12, 32, o.look.words.run) + T(12, 72, 30, String(c.run), P.run, { weight: 800, fontId: titleFontId });
      return zones;
    }
    const items = [['wait', o.look.words.wait, c.wait], ['run', brand || themed ? s.onRiverBrand : o.look.words.run, c.run], [c.stop ? 'stop' : 'new', c.stop ? o.look.words.stop : o.look.words.new, c.stop || c.new], [null, brand || themed ? s.todayBrand : s.todayPlain, c.today]];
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
      items.forEach(([state, word, n], i) => { zones[i] += label(12, 32, word) + T(12, 74, 30, String(n), state ? P[state] : P.fg, { weight: 800, fontId: titleFontId }); });
    }
    return zones;
  }
  const row = model.row;
  const st = row.state;
  const project = projectNameOf(row);
  if (model.kind === 'banner') {
    const summarized = Boolean(row.deckLine);
    zones[0] += accent(st);
    if (st === 'new' && themed) zones[0] += doneBadge(12, 10, 24, o.look);
    else if (st === 'new' && brand) zones[0] += stamp(12, 10, 24, BRUSH, s.doneStamp);
    else zones[0] += mark(st, 14, 14, 18, P[st], P.zone);
    zones[0] += T(44, 31, 17, st === 'new' ? s.justDone : o.look.words[st], P[st], { weight: 900, fontId: titleFontId });
    zones[0] += who(14, project ? 61 : 78, row);
    if (project) zones[0] += renderProjectPill(12, 72, project, o.look, { height: 22, fontSize: 14, maxWidth: 150 }).svg;
    zones[1] += label(12, 26, st === 'wait' ? (row.waiting === 'approval' ? s.approvalRequest : s.question) : summarized ? s.summary : s.sessionFallback) + head(12, 54, (st === 'wait' && row.waitingFor) || row.deckHead || row.title || s.sessionFallback);
    const line = st === 'wait' ? (row.waitingDetail || (row.waitingFor ? '' : row.deckLine || row.latest?.preview)) : st === 'stop' ? (row.deckLine || row.statusLine || row.latest?.preview) : (row.deckLine || row.latest?.preview);
    zones[2] += body(12, 30, line || '', summarized || st !== 'new' ? 4 : 3);
    if (!summarized && st === 'new') zones[2] += label(12, 92, s.writingSummary);
    zones[3] += label(12, 26, s.elapsed) + T(12, 60, 30, turnLength(row, o.now, s) || '—', P.fg, { weight: 800, fontId: titleFontId });
    const meta = [row.latest?.files ? s.filesCount(row.latest.files) : null, row.latest?.commits ? s.commitsCount(row.latest.commits) : null].filter(Boolean).join(' · ');
    if (meta) zones[3] += label(12, 80, meta);
    zones[3] += `<rect x="12" y="88" width="140" height="4" rx="2" fill="${P.rule}"/><rect x="12" y="88" width="${Math.round(140 * (model.remaining ?? 1))}" height="4" rx="2" fill="${P.fg}"/>`;
    return zones;
  }
  const pages = pagesOf(row, s);
  const page = pages[(model.page ?? 0) % pages.length];
  zones[0] += accent(st) + mark(st, 14, 15, 14, P[st], P.zone) + T(34, 28, 13, `${o.look.words[st]} · ${timeLabel(row, o.now, s)}`, P[st], { weight: 800, fontId: bodyFontId });
  zones[0] += who(14, project ? 59 : 66, row);
  if (project) zones[0] += renderProjectPill(12, 72, project, o.look, { height: 22, fontSize: 14, maxWidth: 150 }).svg;
  let x = 12;
  pages.forEach((p, i) => {
    zones[1] += T(x, 22, 13, p.tab, i === (model.page ?? 0) % pages.length ? P.fg : P.dim, { weight: 800, fontId: bodyFontId });
    if (i === (model.page ?? 0) % pages.length) zones[1] += `<rect x="${x}" y="27" width="${Math.max(18, measure(p.tab, 13, false, bodyFontId))}" height="3" fill="${P.fg}"/>`;
    x += measure(p.tab, 13, false, bodyFontId) + 12;
  });
  zones[1] += head(12, 58, page.head || '');
  zones[2] += body(12, 30, page.body || '', 4);
  zones[3] += label(12, 26, page.metaLabel || s.elapsed) + T(12, 60, 30, (page.metaBig === 'since' ? span(o.now - Date.parse(row.since), s) : page.metaBig) || turnLength(row, o.now, s) || '—', P.fg, { weight: 800, fontId: titleFontId });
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
  const { brand, themed, titleFont, titleFontId, bodyFontId, gungseo } = o.look;
  const s = o.look.s || deckStrings('ko');
  const label = (x, y, text, color = P.dim) => T(x, y, 13, text, color, { weight: 800, fontId: bodyFontId });
  const lines = (x, y, text, size, width, max, step, color = P.fg, weight = 600, font = SANS, brush = false, fontId = bodyFontId) =>
    wrap(text, size, width, max, brush, fontId).map((line, i) => T(x, y + i * step, size, line, color, { weight, font, fontId })).join('');
  const title = (x, y, text, width, max = 1) => lines(x, y, text, gungseo ? 24 : 22, width, max, 27, P.fg, gungseo ? 400 : 800, titleFont, gungseo, titleFontId);
  let b = `<rect width="${STRIP_W}" height="100" fill="${P.zone}"/>`;
  const scene = () => {
    if (!brand || themed || !ART.scene) return '';
    const href = o.look.ink ? ART.sceneInk : ART.scene;
    return `<defs><linearGradient id="fade" x1="0" x2="1"><stop offset="0" stop-color="${P.zone}" stop-opacity="1"/><stop offset="1" stop-color="${P.zone}" stop-opacity="0"/></linearGradient></defs>`
      + image(href, 620, 0, 180, 100) + `<rect x="620" y="0" width="70" height="100" fill="url(#fade)"/>`;
  };
  const status = (row, word, hint) => {
    const st = row.state;
    let out = `<rect x="0" y="0" width="${themed ? 6 : 4}" height="100" fill="${P[st]}"/>`;
    if (st === 'new' && themed) out += doneBadge(14, 9, 24, o.look);
    else if (st === 'new' && brand && word) out += stamp(13, 9, 22, BRUSH, s.doneStamp);
    else out += mark(st, 14, 15, 15, P[st], P.zone);
    out += T(themed && st === 'new' ? 44 : 40, 28, 16, word || o.look.words[st], P[st], { weight: 900, fontId: titleFontId });
    out += label(14, 50, timeLabel(row, o.now, s));
    const where = row.computerName ? shortComputer(row.computerName) : '';
    if (themed) out += themedSeal(14, 59, 18, row.seal || '?', o.look, false) + T(38, 74, 16, where, P.fg, { weight: 800, fontId: bodyFontId });
    else if (brand) out += seal(14, 59, 18, row.seal || '?', P.fg, false, P.zone) + T(38, 74, 16, where, P.fg, { weight: 800 });
    else out += T(14, 74, 16, where, P.fg, { weight: 800, fontId: bodyFontId });
    if (hint) out += label(14, 94, hint, P[st]);
    return out;
  };
  const X = 144;
  const block = (head, body, W = STRIP_W - X - 14, projectName = '', moreReserve = 0) => {
    const project = String(projectName || '').trim();
    if (project) {
      const size = gungseo ? 23 : 21;
      const heads = wrap(head, size, W, 2, gungseo, titleFontId);
      let out = '';
      if (heads.length <= 1) {
        const pill = renderProjectPill(X, 7, project, o.look, { height: 24, fontSize: 16, maxWidth: Math.min(340, W - moreReserve) });
        out += pill.svg;
        const headY = body ? 58 : 66;
        if (heads[0]) out += T(X, headY, size, heads[0], P.fg, { weight: gungseo ? 400 : 800, font: titleFont, fontId: titleFontId });
        if (body) {
          const line = wrap(body, 17, W, 1, false, bodyFontId)[0];
          if (line) out += T(X, 85, 17, line, P.fg, { weight: 600, fontId: bodyFontId });
        }
      } else {
        const pill = renderProjectPill(X, 5, project, o.look, { height: 22, fontSize: 15, maxWidth: Math.min(320, W - moreReserve) });
        out += pill.svg;
        const compactSize = gungseo ? 21 : 19;
        const tightHeads = wrap(head, compactSize, W, 2, gungseo, titleFontId);
        tightHeads.forEach((line, i) => {
          out += T(X, 48 + i * 21, compactSize, line, P.fg, { weight: gungseo ? 400 : 800, font: titleFont, fontId: titleFontId });
        });
        if (body) {
          const line = wrap(body, 16, W, 1, false, bodyFontId)[0];
          if (line) out += T(X, 91, 16, line, P.fg, { weight: 600, fontId: bodyFontId });
        }
      }
      return out;
    }
    const size = gungseo ? 24 : 22;
    const heads = wrap(head, size, W, 2, gungseo, titleFontId);
    const bodies = body ? wrap(body, 17, W, heads.length > 1 ? 1 : 2, false, bodyFontId) : [];
    const height = heads.length * 27 + bodies.length * 21;
    let y = Math.round((100 - height) / 2) + 20;
    let out = '';
    for (const line of heads) { out += T(X, y, size, line, P.fg, { weight: gungseo ? 400 : 800, font: titleFont, fontId: titleFontId }); y += 27; }
    y -= 2;
    for (const line of bodies) { out += T(X, y, 17, line, P.fg, { weight: 600, fontId: bodyFontId }); y += 21; }
    return out;
  };

  if (model.kind === 'offline') {
    b += T(16, 44, 22, s.naruOff, P.fg, { weight: 800, font: titleFont, fontId: titleFontId });
    b += lines(150, 44, s.naruNotRespondingLine, 17, 450, 2, 22);
    return b + scene();
  }

  if (model.kind === 'idle') {
    const c = model.counts;
    if (paints(o)) return b + painting(o, model.paintingOffset) + marksChip(model.marks, s, o.look);
    if (o.idleStrip === 'clock') {
      const d = new Date(o.now);
      b += T(16, 66, 44, `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, P.fg, { weight: 800, fontId: titleFontId });
      b += T(150, 44, 17, s.monthDay(d.getMonth() + 1, d.getDate()), P.dim, { weight: 700, fontId: bodyFontId });
      b += T(150, 72, 17, s.summaryLine(c.wait, c.run, c.stop), P.fg, { weight: 700, fontId: bodyFontId });
      return b + scene();
    }
    const items = [['wait', o.look.words.wait, c.wait], ['run', brand || themed ? s.onRiverBrand : o.look.words.run, c.run], ['stop', o.look.words.stop, c.stop], ['new', o.look.words.new, c.new]];
    let x = 16;
    for (const [state, word, n] of items) {
      b += mark(state, x, 17, 14, P[state], P.zone);
      const text = `${word} ${n}`;
      b += T(x + 20, 30, 17, text, n ? P[state] : P.dim, { weight: 800, fontId: bodyFontId });
      x += 20 + measure(text, 17, false, bodyFontId) + 20;
    }
    b += T(x, 30, 17, `${brand || themed ? s.todayBrand : s.todayPlain} ${c.today}`, P.dim, { weight: 700, font: brand ? titleFont : SANS, fontId: bodyFontId });
    const top = model.top;
    if (top) {
      const head = (top.state === 'wait' && top.waitingFor) || top.deckHead || top.title || s.sessionFallback;
      const topProject = projectNameOf(top);
      b += label(16, 60, s.upNext, P[top.state]);
      b += title(96, 62, head, 500);
      const line = top.state === 'wait' ? (top.waitingDetail || nextOf(top, s)) : (top.deckLine || top.latest?.preview || nextOf(top, s));
      const prefix = [top.computerName ? shortComputer(top.computerName) : null, topProject || null].filter(Boolean).join(' · ');
      b += lines(96, 88, `${prefix ? prefix + ' · ' : ''}${line || ''}`, 16, 500, 1, 20, P.dim, 600);
    } else {
      b += title(16, 70, brand || themed ? s.calmStripBrand : s.calmStripPlain, 560);
    }
    return b + scene();
  }

  const row = model.row;
  const st = row.state;
  const project = projectNameOf(row);
  const head = (st === 'wait' && row.waitingFor) || row.deckHead || row.title || s.sessionFallback;
  const body = st === 'wait' ? (row.waitingDetail || '') : st === 'limit' && row.schedule ? s.scheduledAt(row.schedule) : (row.deckLine || row.statusLine || row.latest?.preview || (st === 'new' ? s.writingSummary : ''));
  const moreTag = model.more ? label(STRIP_W - 40, 16, `+${model.more}`, P.dim) : '';
  const moreReserve = model.more ? 44 : 0;
  if (model.kind === 'banner') {
    b += status(row, st === 'new' ? s.justDone : o.look.words[st]) + block(head, body, STRIP_W - X - 14, project, moreReserve) + moreTag;
    b += `<rect x="0" y="97" width="${Math.round(STRIP_W * (model.remaining ?? 1))}" height="3" fill="${P[st]}" opacity="0.8"/>`;
    return b;
  }
  if (model.kind === 'sheet') {
    if (!paints(o)) return b + status(row, st === 'new' ? s.doneBadge : o.look.words[st]) + block(head, body, STRIP_W - X - 14, project, moreReserve) + moreTag;
    const SHEET = 600;
    b += painting(o, 0);
    b += `<defs><linearGradient id="sheetEdge" x1="0" x2="1"><stop offset="0" stop-color="${P.zone}" stop-opacity="1"/><stop offset="1" stop-color="${P.zone}" stop-opacity="0"/></linearGradient></defs>`;
    b += `<rect x="0" y="0" width="${SHEET}" height="100" fill="${P.zone}"/><rect x="${SHEET}" y="0" width="70" height="100" fill="url(#sheetEdge)"/>`;
    b += status(row, st === 'new' ? s.doneBadge : o.look.words[st]) + block(head, body, SHEET - X - 10, project, moreReserve);
    if (model.more) b += label(SHEET - 34, 16, `+${model.more}`, P.dim);
    return b;
  }
  return b + status(row, null, s.pressAgainOpen) + block(head, body, STRIP_W - X - 14, project, 0);
}

function stripArtList(o) {
  if (o.look.themed) {
    if (!o.look.art) return null;
    return o.look.ink ? (o.look.art.stripDark || o.look.art.strip) : o.look.art.strip;
  }
  if (o.look.plain) return null;
  return ART.strip;
}

function paints(o) {
  const list = stripArtList(o);
  return Boolean(list?.length) && o.idleStrip !== 'count' && o.idleStrip !== 'clock';
}

function painting(o, offset = 0) {
  const list = stripArtList(o);
  const n = list.length;
  const pic = list[(((stripPainting(o.now, n) + offset) % n) + n) % n];
  return `<image x="0" y="0" width="${STRIP_W}" height="100" preserveAspectRatio="none" href="${pic}" xlink:href="${pic}"/>`;
}

function marksChip(marks, s = deckStrings('ko'), look = null) {
  if (!marks || (!marks.wait && !marks.new)) return '';
  const P = look?.themed ? look.palette : HANJI;
  const fid = look?.bodyFontId || null;
  const parts = [marks.wait ? ['wait', `${s.words.wait} ${marks.wait}`] : null, marks.new ? ['new', `${s.doneBadge} ${marks.new}`] : null].filter(Boolean);
  let x = 18;
  let out = '';
  const width = parts.reduce((w, [, text]) => w + 22 + measure(text, 15, false, fid) + 10, 6);
  out += `<rect x="10" y="9" width="${width}" height="26" rx="13" fill="${P.chip}" opacity="0.92"/>`;
  for (const [state, text] of parts) {
    out += `<circle cx="${x + 6}" cy="22" r="4.5" fill="${P[state]}"/>`;
    out += T(x + 16, 27, 15, text, P.fg, { weight: 800, fontId: fid });
    x += 22 + measure(text, 15, false, fid) + 10;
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
  return `<rect x="${x0 - 6}" y="30" width="${w + 12}" height="52" rx="${look.themed ? Math.min(12, look.cardRx || 8) : 6}" fill="${P.zone}" opacity="0.93"/>`
    + T(x0, 54, 17, word, P.fg, { weight: 800, fontId: look.titleFontId })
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

// ── D2: Virtual bottom strip (Mode B), Neo info bar (Mode C), Full overlay (Mode D) ──────

/** Primary summary head & body extracted from a session row for compact/multi-key summaries. */
function summaryContent(row, s) {
  if (!row) return { head: '', body: '', meta: '' };
  const page = pagesOf(row, s)[0] || {};
  const title = row.deckHead || row.title || row.projectName || s.sessionFallback;
  const head = row.state === 'wait' ? (row.waitingFor || title) : title;
  const body = page.body || row.deckLine || row.statusLine || row.latest?.preview || nextOf(row, s);
  return { head, body, meta: page.meta || '' };
}

/**
 * Mode B (virtual-strip): renders one key of a 3–5 key virtual bottom strip on MK.2 / XL / Ulanzi.
 * - Idle: bezel-gap compensated panorama mosaic (+ marks chip on slot 0), or clean count bar.
 * - Banner / Sheet / Detail: bezel-safe per-key word wrap so letters never split across key gaps.
 */
function renderVirtualStripKey(slotIndex, totalCols, model, o) {
  const { palette: P, brand, themed, titleFont, titleFontId, bodyFontId, gungseo, cardRx } = o.look;
  const s = o.look.s || deckStrings('ko');
  const compact = o.density === 'compact';
  const keyPx = o.keyPx;
  const cols = Math.max(3, Math.floor(Number(totalCols) || 5));
  const gapRatio = Number.isFinite(o.bezelGapRatio) ? o.bezelGapRatio : 0.18;

  if (!model || model.kind === 'offline') {
    let b = `<rect width="112" height="112" fill="${P.zone}"/>`;
    if (themed) b += themedCardFrame(o.look, P.rule, 1.4);
    if (slotIndex === 0) b += T(56, 62, compact ? 18 : 16, s.naruOff, P.dim, { weight: 800, anchor: 'middle', fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
    return keySvg(b, keyPx);
  }

  if (model.kind === 'idle') {
    const list = stripArtList(o);
    if (list?.length && o.idleStrip !== 'count' && o.idleStrip !== 'clock') {
      // Bezel-compensated mosaic: skip bezel gap widths between neighboring keys.
      const gap = Math.round(112 * gapRatio);
      const totalW = cols * 112 + (cols - 1) * gap;
      const offsetX = slotIndex * (112 + gap);
      const pic = list[(((stripPainting(o.now || Date.now(), list.length)) % list.length) + list.length) % list.length];
      let b = `<rect width="112" height="112" fill="${P.zone}"/>`;
      b += `<image x="${-offsetX}" y="0" width="${totalW}" height="112" preserveAspectRatio="xMidYMid slice" href="${pic}" xlink:href="${pic}"/>`;
      if (slotIndex === 0 && model.marks && (model.marks.wait || model.marks.new)) {
        const badgeColor = model.marks.wait ? P.wait : (P.accent || P.new);
        const count = (model.marks.wait || 0) + (model.marks.new || 0);
        b += `<rect x="8" y="8" width="44" height="24" rx="12" fill="${P.chip}" opacity="0.93"/><circle cx="20" cy="20" r="5" fill="${badgeColor}"/>${T(36, 25, 14, String(count), P.fg, { weight: 800, anchor: 'middle', fontId: titleFontId })}`;
      }
      return keySvg(b, keyPx);
    }
    // Solid / count-only idle strip across the bottom row
    let b = `<rect width="112" height="112" fill="${P.zone}"/>`;
    if (themed) b += themedCardFrame(o.look, P.rule, 1.4);
    if (slotIndex === 0) {
      const c = model.counts || { wait: 0, run: 0, new: 0 };
      const see = (c.wait || 0) + (c.new || 0);
      b += T(56, 48, 26, String(see), c.wait ? P.wait : see ? P.new : P.dim, { weight: 800, anchor: 'middle', fontId: titleFontId });
      b += T(56, 82, compact ? 16 : 14, s.toSeeRow, P.dim, { weight: 700, anchor: 'middle', fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
    } else if (slotIndex === 1) {
      const label = brand || themed ? s.calmStripBrand : s.calmStripPlain;
      wrap(label, compact ? 17 : 15, 94, 3, false, bodyFontId).forEach((line, i) => {
        b += T(10, 40 + i * 22, compact ? 17 : 15, line, P.dim, { weight: 700, fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
      });
    }
    return keySvg(b, keyPx);
  }

  // Active summary (banner / sheet / detail)
  const row = model.row;
  if (!row) return keySvg(`<rect width="112" height="112" fill="${P.zone}"/>`, keyPx);
  const st = row.state;
  const project = projectNameOf(row);
  const accentCol = st === 'wait' ? P.wait : st === 'new' ? (P.accent || P.new) : st === 'stop' ? P.stop : (P.primary || P.run);
  const { head, body, meta } = summaryContent(row, s);
  const isDetail = model.kind === 'detail';
  const frame = (col = accentCol) => `<rect width="112" height="112" fill="${P.bg}"/>` + (themed ? themedCardFrame(o.look, col, 2) : `<rect x="0" y="0" width="112" height="112" fill="${P.zone}"/><rect x="0" y="0" width="112" height="4" fill="${col}"/>`);

  // 3–4 column layout (e.g. Ulanzi D200 bottom 3 keys)
  if (cols <= 4) {
    if (slotIndex === 0) {
      let b = frame();
      if (themed) b += themedSeal(8, 7, 20, row.seal || '?', o.look, row.isHub);
      else b += seal(8, 7, 20, row.seal || '?', P.fg, row.isHub, P.zone);
      b += T(103, 22, 14, st === 'new' ? s.doneBadge : o.look.words[st], P[st], { weight: 800, anchor: 'end', fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
      const maxTitleLines = project ? 2 : 3;
      wrap(head, compact ? 19 : 17, 94, maxTitleLines, gungseo, titleFontId).forEach((line, i) => {
        b += T(9, (project ? 48 : 52) + i * 22, compact ? 19 : 17, line, P.fg, { weight: 800, font: titleFont, fontId: titleFontId, strokeWidth: compactStroke(titleFontId, compact) });
      });
      if (project) b += renderKeyProjectBar(project, o.look, { compact });
      return keySvg(b, keyPx);
    }
    if (slotIndex === cols - 1) {
      let b = frame(isDetail ? (P.new || accentCol) : accentCol);
      const actLabel = isDetail ? s.openAction : s.confirmAction;
      b += T(56, 56, compact ? 24 : 22, actLabel, isDetail ? (P.new || P.fg) : accentCol, { weight: 800, anchor: 'middle', fontId: titleFontId, strokeWidth: compactStroke(titleFontId, compact) });
      b += T(56, 88, compact ? 15 : 13, isDetail ? s.hintOpen : s.pressAgainOpen, P.dim, { weight: 700, anchor: 'middle', fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
      return keySvg(b, keyPx);
    }
    let b = frame(P.rule);
    wrap(body || head, compact ? 17 : 15, 94, 4, false, bodyFontId).forEach((line, i) => {
      b += T(9, 28 + i * 21, compact ? 17 : 15, line, P.fg, { weight: 700, fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
    });
    return keySvg(b, keyPx);
  }

  // 5-column layout (MK.2 bottom 5 keys / XL bottom-left 5 keys):
  // [0] status & seal · [1] title + project · [2] summary part 1 · [3] summary part 2 / meta · [4] open / confirm
  const bodySize = compact ? 17 : 15;
  const bodyLines = wrap(body, bodySize, 94, 8, false, bodyFontId);
  if (slotIndex === 0) {
    let b = frame();
    if (st === 'new' && themed) b += doneBadge(40, 12, 32, o.look);
    else if (st === 'new' && brand) b += stamp(40, 12, 32, BRUSH, s.doneStamp);
    else b += mark(st, 42, 16, 28, P[st], P.zone);
    b += T(56, 70, compact ? 19 : 17, st === 'new' ? s.doneBadge : o.look.words[st], P[st], { weight: 800, anchor: 'middle', fontId: titleFontId, strokeWidth: compactStroke(titleFontId, compact) });
    b += T(56, 95, compact ? 15 : 13, row.computerName ? shortComputer(row.computerName) : (row.seal || ''), P.dim, { weight: 700, anchor: 'middle', fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
    return keySvg(b, keyPx);
  }
  if (slotIndex === 1) {
    let b = frame(P.rule);
    const titleSize = compact ? 20 : 17;
    const maxTitleLines = project ? (compact ? 2 : 3) : (compact ? 3 : 4);
    wrap(head, titleSize, 94, maxTitleLines, gungseo, titleFontId).forEach((line, i) => {
      b += T(9, (project ? 28 : 32) + i * (titleSize + 4), titleSize, line, P.fg, { weight: gungseo ? 400 : 800, font: titleFont, fontId: titleFontId, strokeWidth: compactStroke(titleFontId, compact) });
    });
    if (project) b += renderKeyProjectBar(project, o.look, { compact });
    return keySvg(b, keyPx);
  }
  if (slotIndex === 2) {
    let b = frame(P.rule);
    const perKey = compact ? 3 : 4;
    bodyLines.slice(0, perKey).forEach((line, i) => {
      b += T(9, 28 + i * (bodySize + 6), bodySize, line, P.fg, { weight: 700, fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
    });
    return keySvg(b, keyPx);
  }
  if (slotIndex === 3) {
    let b = frame(P.rule);
    const perKey = compact ? 3 : 4;
    const rest = bodyLines.slice(perKey, perKey * 2);
    if (rest.length) {
      rest.forEach((line, i) => {
        b += T(9, 28 + i * (bodySize + 6), bodySize, line, P.fg, { weight: 700, fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
      });
    } else {
      const elapsed = turnLength(row, o.now || Date.now(), s) || timeLabel(row, o.now || Date.now(), s);
      b += T(56, 48, 22, elapsed || '—', P.fg, { weight: 800, anchor: 'middle', fontId: titleFontId });
      if (meta) b += T(56, 82, 13, meta.slice(0, 14), P.dim, { weight: 700, anchor: 'middle', fontId: bodyFontId });
    }
    return keySvg(b, keyPx);
  }
  // slotIndex === 4: Open / Confirm
  let b = frame(isDetail ? (P.new || accentCol) : accentCol);
  b += T(56, 54, compact ? 24 : 22, isDetail ? s.openAction : s.confirmAction, isDetail ? (P.new || P.fg) : accentCol, { weight: 800, anchor: 'middle', fontId: titleFontId, strokeWidth: compactStroke(titleFontId, compact) });
  b += T(56, 86, compact ? 14 : 13, isDetail ? s.naruOpenLine : s.pressAgain, P.dim, { weight: 700, anchor: 'middle', fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
  return keySvg(b, keyPx);
}

/**
 * Mode C (infobar-overlay): renders the 232x50 Elgato Stream Deck Neo info bar.
 */
function renderInfobar(model, o) {
  const { palette: P, themed, titleFontId, bodyFontId } = o.look;
  const s = o.look.s || deckStrings('ko');
  let b = `<rect width="232" height="50" fill="${P.zone}"/>`;
  if (!model || model.kind === 'offline') {
    b += T(116, 31, 15, s.naruOff, P.dim, { weight: 800, anchor: 'middle', fontId: bodyFontId });
    return svg(232, 50, b);
  }
  if ((model.kind === 'banner' || model.kind === 'sheet' || model.kind === 'detail') && model.row) {
    const row = model.row;
    const st = row.state;
    const project = projectNameOf(row);
    const col = st === 'wait' ? P.wait : st === 'new' ? (P.accent || P.new) : st === 'stop' ? P.stop : (P.primary || P.run);
    const { head, body } = summaryContent(row, s);
    b += `<rect x="0" y="0" width="5" height="50" fill="${col}"/>`;
    let headX = 26;
    if (project) {
      const pill = renderProjectPill(10, 6, project, o.look, { height: 18, fontSize: 11, maxWidth: 84 });
      b += pill.svg;
      headX = 10 + pill.width + 6;
    } else {
      b += `<circle cx="16" cy="17" r="4.5" fill="${col}"/>`;
    }
    const headLine = wrap(head, 14, Math.max(60, 224 - headX), 1, false, titleFontId)[0] || '';
    const bodyLine = wrap(body, 12, 206, 1, false, bodyFontId)[0] || '';
    b += T(headX, 20, 14, headLine, P.fg, { weight: 800, fontId: titleFontId });
    if (bodyLine) b += T(14, 41, 12, bodyLine, P.dim, { weight: 700, fontId: bodyFontId });
    return svg(232, 50, b);
  }
  // Idle status line
  const c = model.counts || { wait: 0, run: 0, stop: 0, new: 0 };
  const line = (c.wait || c.run || c.stop) ? s.summaryLine(c.wait, c.run, c.stop) : (themed ? s.calmStripBrand : s.calmStripPlain);
  const accent = c.wait ? P.wait : c.run ? (P.primary || P.run) : (P.accent || P.new);
  b += `<rect x="0" y="0" width="5" height="50" fill="${accent}"/>`;
  b += T(14, 31, 14, wrap(line, 14, 208, 1, false, bodyFontId)[0] || '', P.fg, { weight: 800, fontId: bodyFontId });
  return svg(232, 50, b);
}

/**
 * Mode C detail / Mode D full-overlay: renders one key of the temporary summary overlay.
 * Note: 'hide' and 'archive' roles are only produced by overlayPlan() on explicit user picks.
 */
function renderOverlayKey(slot, o) {
  const { palette: P, brand, themed, titleFont, titleFontId, bodyFontId, gungseo, cardRx } = o.look;
  const s = o.look.s || deckStrings('ko');
  const compact = o.density === 'compact';
  const keyPx = o.keyPx;
  const role = slot?.role || 'blank';
  const row = slot?.row || null;
  const st = row?.state || 'new';
  const accentCol = st === 'wait' ? P.wait : st === 'new' ? (P.accent || P.new) : st === 'stop' ? P.stop : (P.primary || P.run);
  const frame = (col = P.rule, width = 2) => `<rect width="112" height="112" fill="${P.bg}"/>` + (themed ? themedCardFrame(o.look, col, width) : `<rect x="2" y="2" width="108" height="108" rx="6" fill="${P.card || P.zone}" stroke="${col}" stroke-width="${width}"/>`);

  if (role === 'blank' || !row) return keySvg(frame(P.rule, 1.2), keyPx);

  const { head, body } = summaryContent(row, s);
  const project = projectNameOf(row);
  const bodySize = compact ? 18 : 15;
  const bodyLines = wrap(body, bodySize, 94, 6, false, bodyFontId);

  if (role === 'status') {
    let b = frame(accentCol, 2.4);
    if (st === 'new' && themed) b += doneBadge(40, 12, 32, o.look);
    else if (st === 'new' && brand) b += stamp(40, 12, 32, BRUSH, s.doneStamp);
    else b += mark(st, 42, 16, 28, P[st], P.card || P.zone);
    b += T(56, 72, compact ? 20 : 17, st === 'new' ? s.doneBadge : o.look.words[st], P[st], { weight: 800, anchor: 'middle', fontId: titleFontId, strokeWidth: compactStroke(titleFontId, compact) });
    b += T(56, 96, 14, row.computerName ? shortComputer(row.computerName) : (row.seal || ''), P.dim, { weight: 700, anchor: 'middle', fontId: bodyFontId });
    return keySvg(b, keyPx);
  }
  if (role === 'title') {
    let b = frame(accentCol, 2);
    const sz = compact ? 21 : 18;
    const maxTitleLines = project ? 2 : 3;
    wrap(head, sz, 94, maxTitleLines, gungseo, titleFontId).forEach((line, i) => {
      b += T(9, (project ? 32 : 34) + i * (sz + 6), sz, line, P.fg, { weight: 800, font: titleFont, fontId: titleFontId, strokeWidth: compactStroke(titleFontId, compact) });
    });
    if (project) b += renderKeyProjectBar(project, o.look, { compact });
    return keySvg(b, keyPx);
  }
  if (role === 'statusTitle') {
    let b = frame(accentCol, 2.4);
    if (themed) b += themedSeal(8, 6, 20, row.seal || '?', o.look, row.isHub);
    else b += seal(8, 6, 20, row.seal || '?', P.fg, row.isHub, P.card || P.zone);
    b += T(103, 22, 14, st === 'new' ? s.doneBadge : o.look.words[st], P[st], { weight: 800, anchor: 'end', fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
    const sz = compact ? 19 : 16;
    wrap(head, sz, 94, 2, gungseo, titleFontId).forEach((line, i) => {
      b += T(9, (project ? 48 : 58) + i * (sz + 4), sz, line, P.fg, { weight: 800, font: titleFont, fontId: titleFontId, strokeWidth: compactStroke(titleFontId, compact) });
    });
    if (project) b += renderKeyProjectBar(project, o.look, { compact });
    return keySvg(b, keyPx);
  }
  if (role === 'summary1' || role === 'summary2') {
    let b = frame(P.rule, 1.8);
    const per = compact ? 3 : 4;
    const chunk = role === 'summary1' ? bodyLines.slice(0, per) : bodyLines.slice(per, per * 2);
    (chunk.length ? chunk : [nextOf(row, s)]).forEach((line, i) => {
      b += T(9, 30 + i * (bodySize + 6), bodySize, line, P.fg, { weight: 700, fontId: bodyFontId, strokeWidth: compactStroke(bodyFontId, compact) });
    });
    return keySvg(b, keyPx);
  }
  if (role === 'open') {
    let b = frame(P.new || accentCol, 2.6);
    b += T(56, 56, compact ? 26 : 23, s.openAction, P.new || accentCol, { weight: 800, anchor: 'middle', fontId: titleFontId, strokeWidth: compactStroke(titleFontId, compact) });
    b += T(56, 88, 14, s.naruOpenLine, P.dim, { weight: 700, anchor: 'middle', fontId: bodyFontId });
    return keySvg(b, keyPx);
  }
  if (role === 'close') {
    let b = frame(P.rule, 1.8);
    b += T(56, 62, compact ? 24 : 21, s.closeAction, P.fg, { weight: 800, anchor: 'middle', fontId: titleFontId, strokeWidth: compactStroke(titleFontId, compact) });
    return keySvg(b, keyPx);
  }
  if (role === 'hide') {
    let b = frame(P.dim, 1.8);
    b += T(56, 54, compact ? 24 : 21, s.hideAction, P.fg, { weight: 800, anchor: 'middle', fontId: titleFontId, strokeWidth: compactStroke(titleFontId, compact) });
    b += T(56, 86, 13, s.staysInNaru, P.dim, { weight: 700, anchor: 'middle', fontId: bodyFontId });
    return keySvg(b, keyPx);
  }
  if (role === 'archive') {
    let b = frame(P.stop, 2.2);
    b += `<rect x="20" y="18" width="72" height="52" rx="${themed ? Math.min(14, (cardRx || 8) + 2) : 5}" fill="${themed ? (P.accent || P.stop) : '#a8392b'}"/>`;
    b += T(56, 52, 22, s.archiveSeal, '#FFFFFF', { weight: 800, anchor: 'middle', fontId: titleFontId });
    b += T(56, 94, 13, s.toNaruArchive, P.dim, { weight: 700, anchor: 'middle', fontId: bodyFontId });
    return keySvg(b, keyPx);
  }
  return keySvg(frame(P.rule, 1.2), keyPx);
}

module.exports = { lookOf, renderKey, renderBackKey, renderSideKey, renderWindowKey, renderVirtualStripKey, renderInfobar, renderOverlayKey, titleLines, renderHomeKey, renderUsageKey, usageList, usageHeadline, usageWindows, renderStrip, stripJoined, stripPainting, nextOf, pagesOf, wrap, measure, span, ago, projectAccent, contrastRatio, INK, HANJI, KITTY_LIGHT, KITTY_DARK, WORD };
