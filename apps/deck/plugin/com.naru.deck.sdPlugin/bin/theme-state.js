'use strict';
// naru deck (deck-universal D3 preview): reads the desktop app's current look.json
// so the deck automatically follows naru's active theme (e.g. kitty-coding light/dark).

const fs = require('fs');
const os = require('os');
const path = require('path');

function lookFilePath() {
  if (process.env.NARU_LOOK_FILE) return process.env.NARU_LOOK_FILE;
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'naru-desktop', 'look.json');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'naru-desktop', 'look.json');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'naru-desktop', 'look.json');
}

/** Recognizes shipped kitty-coding colours in look.json (hue ~223-245 bg, ~230 primary). */
function detectThemeFromLook(look) {
  if (!look || typeof look !== 'object') return null;
  if (typeof look.themeId === 'string' && look.themeId) {
    return { id: look.themeId, dark: Boolean(look.dark) };
  }
  const c = look.colors || {};
  const primary = String(c.primary || '');
  const bg = String(c.background || '');
  // kitty-coding light: bg "223 54% 97%", primary "230 73% 66%"; dark: primary hue ~230
  if (/^230\s+7[0-9]%/.test(primary) || /^223\s+5[0-9]%\s+9[5-9]%/.test(bg)) {
    return { id: 'kitty-coding', dark: Boolean(look.dark) };
  }
  return null;
}

function readActiveTheme() {
  if (process.env.NARU_DECK_THEME) {
    return { id: process.env.NARU_DECK_THEME, dark: process.env.NARU_DECK_DARK === '1' };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(lookFilePath(), 'utf8'));
    return detectThemeFromLook(raw);
  } catch {
    return null;
  }
}

module.exports = { readActiveTheme, detectThemeFromLook, lookFilePath };
