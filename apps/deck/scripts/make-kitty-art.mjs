#!/usr/bin/env node
/**
 * Generate Elgato/Mirabox-safe JPEG/PNG data URI deck assets for the shipped `kitty-coding` theme.
 * Reads apps/web/server/modules/theme/shipped/kitty-coding/art/* and writes
 * apps/deck/plugin/com.naru.deck.sdPlugin/assets/kitty-art.json.
 *
 * Ensures every 800x100 strip JPEG stays under Mirabox's ~10KB firmware ceiling.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const mainWebPkg = process.env.NARU_WEB_PKG
  || path.join(repoRoot, 'apps/web/package.json');
const require = createRequire(mainWebPkg);
const sharp = require('sharp');

const artDir = path.join(repoRoot, 'apps/web/server/modules/theme/shipped/kitty-coding/art');
const outFile = path.join(repoRoot, 'apps/deck/plugin/com.naru.deck.sdPlugin/assets/kitty-art.json');

const LIGHT_BG = { r: 245, g: 247, b: 252, alpha: 1 }; // #F5F7FC
const DARK_BG  = { r: 27,  g: 25,  b: 38,  alpha: 1 }; // #1B1926

const toDataUri = (buf, mime) => `data:${mime};base64,${buf.toString('base64')}`;

async function jpegUnder(pipeline, maxBytes, startQ = 82) {
  for (let q = startQ; q >= 42; q -= 6) {
    const buf = await pipeline.clone().jpeg({ quality: q, mozjpeg: true }).toBuffer();
    if (buf.length <= maxBytes) return { buf, q };
  }
  const buf = await pipeline.clone().jpeg({ quality: 40 }).toBuffer();
  return { buf, q: 40 };
}

async function tintMaskPng(maskPath, hex, size) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  // boat.png is black silhouette on transparent background -> replace RGB with target colour, keep alpha
  const { data, info } = await sharp(maskPath).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 0) {
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
}

async function main() {
  const charPath = path.join(artDir, 'character.png');
  const landPath = path.join(artDir, 'landscape.webp');
  const boatPath = path.join(artDir, 'boat.png');

  const landMeta = await sharp(landPath).metadata();
  const LW = landMeta.width;
  const LH = landMeta.height;
  console.log(`landscape: ${LW}x${LH}`);

  // 1. Home key character on pastel light & dark grounds (112x112)
  const charFitted = await sharp(charPath).resize(88, 88, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const homeLightBuf = await sharp({ create: { width: 112, height: 112, channels: 4, background: LIGHT_BG } })
    .composite([{ input: charFitted, left: 12, top: 4 }]).jpeg({ quality: 82 }).toBuffer();
  const homeDarkBuf = await sharp({ create: { width: 112, height: 112, channels: 4, background: DARK_BG } })
    .composite([{ input: charFitted, left: 12, top: 4 }]).jpeg({ quality: 82 }).toBuffer();

  // 2. Five idle key tiles (whole subjects, never sliced awkwardly)
  // (a) Character hugging keyboard centered
  const tileChar = await sharp(charPath).resize(94, 94, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const keyCharLight = await sharp({ create: { width: 112, height: 112, channels: 4, background: { r: 238, g: 242, b: 252, alpha: 1 } } })
    .composite([{ input: tileChar, left: 9, top: 9 }]).jpeg({ quality: 80 }).toBuffer();
  const keyCharDark = await sharp({ create: { width: 112, height: 112, channels: 4, background: { r: 34, g: 31, b: 48, alpha: 1 } } })
    .composite([{ input: tileChar, left: 9, top: 9 }]).jpeg({ quality: 80 }).toBuffer();

  // (b) Glasses cat face crop from landscape (right-lower area)
  const cropCat = { left: Math.round(LW * 0.61), top: Math.round(LH * 0.34), width: Math.round(LW * 0.27), height: Math.round(LW * 0.27) };
  cropCat.height = Math.min(cropCat.height, LH - cropCat.top);
  const catSquare = Math.min(cropCat.width, cropCat.height);
  const keyGlassesLight = await sharp(landPath).extract({ left: cropCat.left, top: cropCat.top, width: catSquare, height: catSquare }).resize(112, 112).jpeg({ quality: 80 }).toBuffer();
  const keyGlassesDark  = await sharp(landPath).extract({ left: cropCat.left, top: cropCat.top, width: catSquare, height: catSquare }).resize(112, 112).modulate({ brightness: 0.55, saturation: 0.85 }).jpeg({ quality: 80 }).toBuffer();

  // (c) Heart laptop crop from landscape
  const cropLap = { left: Math.round(LW * 0.50), top: Math.round(LH * 0.58), width: Math.round(LH * 0.40), height: Math.round(LH * 0.40) };
  const keyLapLight = await sharp(landPath).extract(cropLap).resize(112, 112).jpeg({ quality: 80 }).toBuffer();
  const keyLapDark  = await sharp(landPath).extract(cropLap).resize(112, 112).modulate({ brightness: 0.55, saturation: 0.85 }).jpeg({ quality: 80 }).toBuffer();

  // (d) Paw print gentle pattern tile
  const pawPink42 = await tintMaskPng(boatPath, '#EB7D9B', 42);
  const pawBlue24 = await tintMaskPng(boatPath, '#96A6F0', 24);
  const keyPawLight = await sharp({ create: { width: 112, height: 112, channels: 4, background: { r: 245, g: 240, b: 250, alpha: 1 } } })
    .composite([
      { input: pawPink42, left: 35, top: 35 },
      { input: pawBlue24, left: 12, top: 14 },
      { input: pawBlue24, left: 76, top: 76 },
    ]).jpeg({ quality: 82 }).toBuffer();
  const keyPawDark = await sharp({ create: { width: 112, height: 112, channels: 4, background: { r: 32, g: 28, b: 44, alpha: 1 } } })
    .composite([
      { input: pawPink42, left: 35, top: 35 },
      { input: pawBlue24, left: 12, top: 14 },
      { input: pawBlue24, left: 76, top: 76 },
    ]).jpeg({ quality: 82 }).toBuffer();

  // (e) Cozy full cat+laptop scene on cushion (right side of landscape)
  const sceneS = Math.round(LH * 0.72);
  const cropScene = { left: LW - sceneS - Math.round(LW * 0.02), top: LH - sceneS, width: sceneS, height: sceneS };
  const keySceneLight = await sharp(landPath).extract(cropScene).resize(112, 112).jpeg({ quality: 80 }).toBuffer();
  const keySceneDark  = await sharp(landPath).extract(cropScene).resize(112, 112).modulate({ brightness: 0.55, saturation: 0.85 }).jpeg({ quality: 80 }).toBuffer();

  // 3. 800x100 idle strip banner (light & dark):
  // Left: calm pastel sky gradient + playful paw trails + small keyboard-hugging cat
  // Right: glasses cat + heart laptop scene blended smoothly
  const rightSceneH = 100;
  const rightCrop = await sharp(landPath)
    .extract({ left: Math.round(LW * 0.47), top: Math.round(LH * 0.30), width: Math.round(LW * 0.51), height: Math.round(LH * 0.68) })
    .resize(null, rightSceneH)
    .png()
    .toBuffer();
  const rightMeta = await sharp(rightCrop).metadata();
  const charMini = await sharp(charPath).resize(78, 78, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const pawStrip1 = await tintMaskPng(boatPath, '#EB7D9B', 22);
  const pawStrip2 = await tintMaskPng(boatPath, '#8E9EEB', 18);

  const buildStrip = async (dark) => {
    const bgSvg = dark
      ? `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#191726"/><stop offset="0.55" stop-color="#221E36"/><stop offset="1" stop-color="#1E2538"/></linearGradient></defs><rect width="800" height="100" fill="url(#g)"/></svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#EEF2FC"/><stop offset="0.55" stop-color="#F6EFF8"/><stop offset="1" stop-color="#EDF4FC"/></linearGradient></defs><rect width="800" height="100" fill="url(#g)"/></svg>`;
    const fadeColor = dark ? '#221E36' : '#F6EFF8';
    const fadeSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="100"><defs><linearGradient id="f" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${fadeColor}" stop-opacity="1"/><stop offset="1" stop-color="${fadeColor}" stop-opacity="0"/></linearGradient></defs><rect width="80" height="100" fill="url(#f)"/></svg>`;
    const rightImg = dark ? await sharp(rightCrop).modulate({ brightness: 0.58, saturation: 0.85 }).png().toBuffer() : rightCrop;
    const leftX = 800 - (rightMeta.width || 160);
    const composed = sharp(Buffer.from(bgSvg)).composite([
      { input: rightImg, left: Math.max(0, leftX), top: 0 },
      { input: Buffer.from(fadeSvg), left: Math.max(0, leftX), top: 0 },
      { input: charMini, left: 210, top: 12 },
      { input: pawStrip1, left: 56, top: 56 },
      { input: pawStrip2, left: 118, top: 44 },
      { input: pawStrip1, left: 316, top: 56 },
      { input: pawStrip2, left: 372, top: 34 },
      { input: pawStrip1, left: 428, top: 56 },
      { input: pawStrip2, left: 484, top: 36 },
      { input: pawStrip1, left: 538, top: 54 },
    ]);
    return jpegUnder(composed, 9400, 82);
  };

  const stripLight = await buildStrip(false);
  const stripDark  = await buildStrip(true);
  console.log(`stripLight=${stripLight.buf.length}B (q=${stripLight.q})  stripDark=${stripDark.buf.length}B (q=${stripDark.q})`);

  // 4. Small paw stamp (coral pink on transparent)
  const pawStampBuf = await tintMaskPng(boatPath, '#EB7D9B', 32);
  const pawWhiteBuf = await tintMaskPng(boatPath, '#FFFFFF', 24);

  const out = {
    themeId: 'kitty-coding',
    home: toDataUri(homeLightBuf, 'image/jpeg'),
    homeDark: toDataUri(homeDarkBuf, 'image/jpeg'),
    keys: {
      boat: toDataUri(keyCharLight, 'image/jpeg'),
      pine: toDataUri(keyGlassesLight, 'image/jpeg'),
      peak: toDataUri(keyLapLight, 'image/jpeg'),
      far:  toDataUri(keyPawLight, 'image/jpeg'),
      rock: toDataUri(keySceneLight, 'image/jpeg'),
    },
    keysDark: {
      boat: toDataUri(keyCharDark, 'image/jpeg'),
      pine: toDataUri(keyGlassesDark, 'image/jpeg'),
      peak: toDataUri(keyLapDark, 'image/jpeg'),
      far:  toDataUri(keyPawDark, 'image/jpeg'),
      rock: toDataUri(keySceneDark, 'image/jpeg'),
    },
    strip: [toDataUri(stripLight.buf, 'image/jpeg')],
    stripDark: [toDataUri(stripDark.buf, 'image/jpeg')],
    pawStamp: toDataUri(pawStampBuf, 'image/png'),
    pawWhite: toDataUri(pawWhiteBuf, 'image/png'),
  };

  fs.writeFileSync(outFile, JSON.stringify(out));
  console.log(`kitty-art.json written: ${(fs.statSync(outFile).size / 1024).toFixed(1)} KB`);

  // Optional visual preview PNG when `--preview <dir>` is passed.
  const previewIdx = process.argv.indexOf('--preview');
  const previewDir = previewIdx >= 0 ? process.argv[previewIdx + 1] : null;
  if (previewDir) {
    fs.mkdirSync(previewDir, { recursive: true });
    await sharp({ create: { width: 840, height: 390, channels: 4, background: { r: 36, g: 34, b: 44, alpha: 1 } } })
      .composite([
        { input: homeLightBuf, left: 20, top: 20 },
        { input: keyCharLight, left: 148, top: 20 },
        { input: keyGlassesLight, left: 276, top: 20 },
        { input: keyLapLight, left: 404, top: 20 },
        { input: keyPawLight, left: 532, top: 20 },
        { input: keySceneLight, left: 660, top: 20 },
        { input: stripLight.buf, left: 20, top: 152 },
        { input: stripDark.buf, left: 20, top: 268 },
      ])
      .png()
      .toFile(path.join(previewDir, 'kitty-art-check.png'));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
