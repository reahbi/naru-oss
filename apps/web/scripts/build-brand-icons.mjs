// naru brand icons: writes every favicon, PWA and desktop-app icon from one mark.
// Run from apps/web with Node 22: `node scripts/build-brand-icons.mjs`
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';

const run = promisify(execFile);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(rootDir, 'public');
const iconsDir = path.join(publicDir, 'icons');
const assetsDir = path.join(rootDir, 'electron', 'assets');

// The mark is 324 of the 2026-11-09 sheet (Gemini, then traced to an alpha mask):
// a Joseon scholar in a gat, working on a laptop in a ferry. Below 64 px the fine
// lines vanish, so small sizes use a thickened copy of the same drawing.
const brandDir = path.join(rootDir, 'scripts', 'brand');
const markFile = path.join(brandDir, 'seonbi-mark.png');
const boldFile = path.join(brandDir, 'seonbi-mark-bold.png');
// The desktop app icon alone is one brush stroke: a ferry with its bow raised, cell 2
// of the 2026-11-11 "one stroke" sheet (Gemini), ink tone kept as alpha. Below 64 px
// the pale wash fades out, so small sizes use a darker, slightly thicker copy.
const desktopFile = path.join(brandDir, 'naru-boat.png');
const desktopBoldFile = path.join(brandDir, 'naru-boat-bold.png');
const PAPER = '#F2EDE3';

/** The square tile at `size`. `radius` is on a 64 grid; 0 is the full bleed a maskable icon wants. */
async function tile(size, radius, fill = 0.86, source = null) {
  const rx = (radius * size) / 64;
  const paper = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${rx}" fill="${PAPER}"/></svg>`);
  const box = Math.round(size * fill);
  const mark = await sharp(source ?? (size < 64 ? boldFile : markFile))
    .resize(box, box, { fit: 'inside', kernel: 'lanczos3' })
    .png()
    .toBuffer();
  return sharp(paper).composite([{ input: mark, gravity: 'center' }]).png().toBuffer();
}

const png = (size) => tile(size, 14);
const maskablePng = (size) => tile(size, 0, 0.66);
const desktopPng = (size) => tile(size, 14, 0.8, size < 64 ? desktopBoldFile : desktopFile);

/** An SVG shell around the raster tile, for the places that ask for .svg by name. */
const svgOf = (data) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><image width="64" height="64" href="data:image/png;base64,${data.toString('base64')}"/></svg>\n`;

/** Minimal ICO container: Windows reads PNG-compressed entries from Vista on. */
function ico(entries) {
  const header = Buffer.alloc(6 + entries.length * 16);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(entries.length, 4);
  let offset = header.length;
  for (const [index, { size, data }] of entries.entries()) {
    const at = 6 + index * 16;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  }
  return Buffer.concat([header, ...entries.map((entry) => entry.data)]);
}

const roundedSvg = svgOf(await png(128));
const maskableSvg = svgOf(await maskablePng(128));

await fs.writeFile(path.join(publicDir, 'favicon.svg'), roundedSvg);
await fs.writeFile(path.join(publicDir, 'logo.svg'), roundedSvg);
await fs.writeFile(path.join(publicDir, 'favicon.png'), await png(32));
for (const size of [32, 64, 128, 256, 512]) {
  await fs.writeFile(path.join(publicDir, `logo-${size}.png`), await png(size));
}

// The ink alone, for the sidebar: the page paints it through a CSS mask in the text colour.
await fs.writeFile(path.join(publicDir, 'brand-mark.png'), await sharp(markFile).resize({ height: 160 }).png().toBuffer());

// PWA icons are declared "maskable any", so they are full bleed: Android crops
// them to the launcher shape itself, and a pre-rounded tile would lose corners.
for (const size of [72, 96, 128, 144, 152, 192, 384, 512]) {
  await fs.writeFile(path.join(iconsDir, `icon-${size}x${size}.svg`), maskableSvg);
  await fs.writeFile(path.join(iconsDir, `icon-${size}x${size}.png`), await maskablePng(size));
}

// Desktop app: macOS rounds the tile itself, Windows does not.
await fs.writeFile(path.join(assetsDir, 'logo-macos.png'), await desktopPng(1024));
await fs.writeFile(
  path.join(assetsDir, 'logo-windows.ico'),
  ico(await Promise.all([16, 24, 32, 48, 64, 128, 256].map(async (size) => ({ size, data: await desktopPng(size) })))),
);

// .icns needs an iconset folder; iconutil is macOS only, so skip it elsewhere.
if (process.platform === 'darwin') {
  const iconset = path.join(assetsDir, 'logo-macos.iconset');
  await fs.rm(iconset, { recursive: true, force: true });
  await fs.mkdir(iconset, { recursive: true });
  for (const size of [16, 32, 64, 128, 256, 512, 1024]) {
    await fs.writeFile(path.join(iconset, `icon_${size}x${size}.png`), await desktopPng(size));
    if (size >= 32) {
      await fs.writeFile(path.join(iconset, `icon_${size / 2}x${size / 2}@2x.png`), await desktopPng(size));
    }
  }
  await run('iconutil', ['-c', 'icns', iconset, '-o', path.join(assetsDir, 'logo-macos.icns')]);
  await fs.rm(iconset, { recursive: true, force: true });
} else {
  console.log('skipped logo-macos.icns (needs macOS iconutil)');
}

console.log('brand icons written');
