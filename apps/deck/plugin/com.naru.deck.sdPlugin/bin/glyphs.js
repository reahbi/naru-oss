'use strict';
// naru deck (deck-universal D1b): pure-JS fontkit glyph-outline SVG text renderer.
// Renders any naru catalog or builtin font as SVG <path> outlines so every deck host
// (Elgato, OpenDeck) displays the exact theme font regardless of OS system fonts.
// Falls back gracefully to SVG <text> when fontkit or a font file is unavailable,
// or when a glyph is missing (prevents tofu boxes).

const fs = require('fs');
const os = require('os');
const path = require('path');

let appRootOverride = null;
let fontkit = undefined; // undefined = not tried yet, null = unavailable

function setAppRoot(root) {
  if (typeof root === 'string' && root.trim() && root !== appRootOverride) {
    appRootOverride = root.trim();
    if (fontkit === null) fontkit = undefined; // retry loading fontkit from the new appRoot
    loadedFonts.clear();
  }
}

function loadFontkit() {
  if (fontkit !== undefined) return fontkit;
  fontkit = null;
  const candidates = [
    'fontkit',
    appRootOverride ? path.join(appRootOverride, 'node_modules', 'fontkit') : null,
    process.env.NARU_APP_ROOT ? path.join(process.env.NARU_APP_ROOT, 'node_modules', 'fontkit') : null,
    path.join(os.homedir(), 'naru', 'apps', 'web', 'node_modules', 'fontkit'),
    path.resolve(__dirname, '..', '..', '..', '..', 'web', 'node_modules', 'fontkit'),
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Programs', 'naru', 'resources', 'app.asar.unpacked', 'node_modules', 'fontkit')
      : null,
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const mod = require(candidate);
      if (mod && typeof mod.openSync === 'function') { fontkit = mod; break; }
    } catch { /* try next */ }
  }
  return fontkit;
}

// Per-font optical adjustments matching apps/web/shared/fontCatalog.ts; any other
// catalog font downloaded to ~/.naru/fonts/<id>/ works dynamically with defaults.
const FONT_TWEAKS = {
  jua: { scale: 1.0, stroke: 0 },
  'gowun-dodum': { scale: 1.0, stroke: 0.35 },
  dongle: { scale: 1.38, stroke: 0 },
  'nanum-brush-script': { scale: 1.2, stroke: 0.25 },
  'nanum-pen-script': { scale: 1.2, stroke: 0.25 },
  'east-sea-dokdo': { scale: 1.25, stroke: 0.25 },
  'yeon-sung': { scale: 1.15, stroke: 0.2 },
  gaegu: { scale: 1.2, stroke: 0.3 },
  gungseo: { builtin: 'ChosunGs.subset.woff2', scale: 1.0, stroke: 0.3 },
  pretendard: { builtin: 'PretendardVariable.woff2', scale: 1.0, stroke: 0 },
};

const SAFE_FONT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const loadedFonts = new Map(); // fontId -> Font | null
const glyphPathCache = new Map(); // `${fontId}:${glyphId}` -> string

function pickFontInFolder(folder) {
  let entries;
  try {
    entries = fs.readdirSync(folder);
  } catch {
    return null;
  }
  const files = entries.filter((name) => /\.(ttf|otf)$/i.test(name) && !name.startsWith('.'));
  if (!files.length) return null;
  // Prefer Regular or Medium/Bold/SemiBold static faces cleanly (variable [wght] also works).
  files.sort((a, b) => {
    const score = (n) => (/Bold|SemiBold|Medium/i.test(n) ? 0 : /Regular/i.test(n) ? 1 : 2);
    return score(a) - score(b) || a.localeCompare(b);
  });
  return path.join(folder, files[0]);
}

function findFontFile(fontId) {
  if (!SAFE_FONT_ID.test(String(fontId || ''))) return null;
  const spec = FONT_TWEAKS[fontId];
  if (spec?.builtin) {
    const candidates = [
      appRootOverride ? path.join(appRootOverride, 'public', 'fonts', spec.builtin) : null,
      process.env.NARU_APP_ROOT ? path.join(process.env.NARU_APP_ROOT, 'public', 'fonts', spec.builtin) : null,
      path.join(os.homedir(), 'naru', 'apps', 'web', 'public', 'fonts', spec.builtin),
      path.resolve(__dirname, '..', '..', '..', '..', 'web', 'public', 'fonts', spec.builtin),
    ].filter(Boolean);
    for (const full of candidates) {
      if (fs.existsSync(full)) return full;
    }
    return null;
  }
  const roots = [
    process.env.NARU_FONTS_DIR,
    path.join(os.homedir(), '.naru', 'fonts'),
  ].filter(Boolean);
  for (const root of roots) {
    const picked = pickFontInFolder(path.join(root, fontId));
    if (picked) return picked;
  }
  return null;
}

function getFont(fontId) {
  const fk = loadFontkit();
  if (!fk || !fontId || !SAFE_FONT_ID.test(String(fontId))) return null;
  if (loadedFonts.has(fontId)) return loadedFonts.get(fontId);
  const file = findFontFile(fontId);
  if (!file) { loadedFonts.set(fontId, null); return null; }
  try {
    const font = fk.openSync(file);
    loadedFonts.set(fontId, font);
    return font;
  } catch {
    loadedFonts.set(fontId, null);
    return null;
  }
}

function glyphSvg(fontId, glyph) {
  const key = `${fontId}:${glyph.id}`;
  let d = glyphPathCache.get(key);
  if (d === undefined) {
    d = glyph.path.toSVG();
    glyphPathCache.set(key, d);
    if (glyphPathCache.size > 8000) glyphPathCache.clear();
  }
  return d;
}

function hasAllGlyphs(run) {
  for (const g of run.glyphs) {
    if (g.id === 0) return false;
  }
  return true;
}

/** Exact advance width when the theme font is available; returns null to let caller fall back. */
function measureFontText(text, size, fontId) {
  const font = getFont(fontId);
  if (!font || !text) return null;
  try {
    const spec = FONT_TWEAKS[fontId] || {};
    const effSize = size * (spec.scale || 1);
    const run = font.layout(String(text));
    if (!hasAllGlyphs(run)) return null;
    const scale = effSize / font.unitsPerEm;
    let w = 0;
    for (const p of run.positions) w += p.xAdvance;
    return w * scale;
  } catch {
    return null;
  }
}

/**
 * Renders text as SVG <path> glyph outlines. Returns null if fontkit/font is missing or
 * any character lacks a glyph in that font (caller falls back to SVG <text>).
 */
function renderFontText(x, y, size, text, fill, { anchor = 'start', fontId, strokeWidth } = {}) {
  if (!text) return '';
  const font = getFont(fontId);
  if (!font) return null;
  try {
    const spec = FONT_TWEAKS[fontId] || {};
    const effSize = size * (spec.scale || 1);
    const run = font.layout(String(text));
    if (!hasAllGlyphs(run)) return null;
    const scale = effSize / font.unitsPerEm;
    let totalW = 0;
    for (const p of run.positions) totalW += p.xAdvance;
    totalW *= scale;
    let cursorX = anchor === 'middle' ? x - totalW / 2 : anchor === 'end' ? x - totalW : x;
    const parts = [];
    for (let i = 0; i < run.glyphs.length; i += 1) {
      const glyph = run.glyphs[i];
      const pos = run.positions[i];
      const d = glyphSvg(fontId, glyph);
      if (d) {
        const gx = cursorX + pos.xOffset * scale;
        const gy = y - pos.yOffset * scale;
        parts.push(`<path transform="translate(${gx.toFixed(2)} ${gy.toFixed(2)}) scale(${scale.toFixed(5)} ${(-scale).toFixed(5)})" d="${d}"/>`);
      }
      cursorX += pos.xAdvance * scale;
    }
    const sw = strokeWidth ?? spec.stroke ?? 0;
    const strokeAttr = sw > 0 ? ` stroke="${fill}" stroke-width="${(sw / scale).toFixed(1)}" stroke-linejoin="round"` : '';
    return `<g fill="${fill}"${strokeAttr}>${parts.join('')}</g>`;
  } catch {
    return null;
  }
}

module.exports = { setAppRoot, getFont, measureFontText, renderFontText, hasFontkit: () => Boolean(loadFontkit()) };
