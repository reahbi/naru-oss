'use strict';
// naru deck (M15): ink-wash icons for the user's own Elgato keys (Edge, folder) in the naru look.
// Writes SVGs; `node scripts/make-icons.js <outDir>` then render to 144x144 PNG.
const fs = require('fs');
const path = require('path');
const out = process.argv[2] || path.join(__dirname, '..', 'icons');
fs.mkdirSync(out, { recursive: true });
const PAPER = '#f3eee2';
const INK = '#23201b';
const FONT = "'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif";
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 112 112"><rect width="112" height="112" fill="${PAPER}"/>${body}</svg>`;
const label = (text) => `<text x="56" y="101" font-family="${FONT}" font-size="17" font-weight="800" fill="${INK}" text-anchor="middle">${text}</text>`;
const icons = {
  // A wave curling in (the browser's wave, drawn as one brush stroke) over a sea-green wash.
  edge: svg(`<circle cx="56" cy="44" r="28" fill="#6fa9a0" opacity="0.26"/>
    <path d="M24 62 C24 34 50 20 72 28 C88 34 90 54 76 60 C64 65 54 54 62 45" fill="none" stroke="${INK}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M30 66 C44 70 60 70 80 64" fill="none" stroke="${INK}" stroke-width="3.5" stroke-linecap="round" opacity="0.55"/>${label('엣지')}`),
  // A folder in ink line over a paper-brown wash.
  folder: svg(`<path d="M24 30 h22 l7 8 h35 v34 h-64 z" fill="#d9c49a" opacity="0.55"/>
    <path d="M24 30 h22 l7 8 h35 v34 h-64 z" fill="none" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>
    <path d="M24 46 h64" stroke="${INK}" stroke-width="3" opacity="0.6"/>${label('폴더')}`),
};
for (const [name, body] of Object.entries(icons)) fs.writeFileSync(path.join(out, `${name}.svg`), body);
console.log(Object.keys(icons).map((n) => path.join(out, `${n}.svg`)).join('\n'));
