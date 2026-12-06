import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import sharp from 'sharp';

import {
  boldSmall, checkPicture, cutSubject, iconSet, legibility, makeBoat, makeCharacter,
  makeLandscapeMask, makeLandscapePhoto, readPicture, sealMark,
} from '../theme.images.js';

// naru (docs/specs/theming.md §4, §5, §5.7 — P2): the picture work behind theme_asset.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-theme-images-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const svg = (width: number, height: number, body: string) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`));

/** A pink figure with a ring whose hole shows the background, on `ground`. */
const figure = (ground: string) => svg(800, 800, `<rect width="800" height="800" fill="${ground}"/>
  <circle cx="400" cy="470" r="200" fill="#ff4fa3"/>
  <circle cx="400" cy="190" r="120" fill="none" stroke="#2a2f45" stroke-width="40"/>
  <circle cx="400" cy="470" r="40" fill="#ffffff"/>`).jpeg({ quality: 92 }).toBuffer();

async function rawOf(buf: Buffer) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = (x: number, y: number) => {
    const i = (y * info.width + x) * 4;
    return [data[i], data[i + 1], data[i + 2], data[i + 3]];
  };
  return { data, info, px };
}

/** Bounding box of pixels with alpha above `min`. */
async function alphaBox(buf: Buffer, min = 16) {
  const { data, info } = await rawOf(buf);
  let x0 = info.width, y0 = info.height, x1 = -1, y1 = -1;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (data[(y * info.width + x) * 4 + 3] > min) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  return { x0, y0, x1, y1 };
}

// ---------------------------------------------------------------------------

test('readPicture: EXIF orientation is applied and metadata dropped', async () => {
  const sideways = await svg(60, 30, '<rect width="30" height="30" fill="#ff0000"/><rect x="30" width="30" height="30" fill="#0000ff"/>')
    .jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const out = await readPicture(sideways, 'phone.jpg');
  const meta = await sharp(out).metadata();
  assert.equal(meta.format, 'png');
  assert.equal(meta.channels, 4);
  assert.equal(meta.width, 30);
  assert.equal(meta.height, 60);
  assert.equal(meta.orientation, undefined);
  assert.equal(meta.exif, undefined);
  // Rotated 90° clockwise: the red (left) half is now on top.
  const { px } = await rawOf(out);
  assert.ok(px(15, 10)[0] > 200 && px(15, 10)[2] < 60, `top ${px(15, 10)}`);
  assert.ok(px(15, 50)[2] > 200, `bottom ${px(15, 50)}`);
});

test('readPicture: refuses SVG, more than 40 MB, more than 60 megapixels, and non-pictures', async () => {
  await assert.rejects(readPicture(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), /SVG/);
  await assert.rejects(readPicture(Buffer.from('<?xml version="1.0"?><svg/>'), 'a.png'), /SVG/);
  await assert.rejects(readPicture(Buffer.alloc(40 * 1024 * 1024 + 1)), /40 MB/);
  const huge = await sharp({ create: { width: 8000, height: 8000, channels: 3, background: '#808080' } }).png({ compressionLevel: 1 }).toBuffer();
  await assert.rejects(readPicture(huge), /megapixels/);
  await assert.rejects(readPicture(Buffer.from('hello, not a picture')), /not a picture/);
});

test('readPicture: HEIC goes through sips on a Mac and asks for JPEG elsewhere', async (t) => {
  const fakeHeic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.from([0, 0, 0, 0]), Buffer.from('mif1heic'), Buffer.alloc(64)]);
  await assert.rejects(readPicture(fakeHeic, 'IMG_0001.HEIC', { platform: 'win32' }), /HEIC: please send JPEG or PNG/);
  if (process.platform !== 'darwin') {
    t.skip('sips is macOS only');
    return;
  }
  const jpg = path.join(tmp, 'heic-src.jpg');
  const heic = path.join(tmp, 'photo.heic');
  await svg(120, 80, '<rect width="120" height="80" fill="#2a5db0"/><circle cx="60" cy="40" r="20" fill="#ffd400"/>').jpeg().toFile(jpg);
  execFileSync('sips', ['-s', 'format', 'heic', jpg, '--out', heic], { stdio: 'ignore' });
  await assert.rejects(sharp(fs.readFileSync(heic)).raw().toBuffer(), 'sharp itself cannot read HEIC (if this changes, the sips step can go)');
  const out = await readPicture(fs.readFileSync(heic), 'photo.heic');
  const meta = await sharp(out).metadata();
  assert.equal(meta.format, 'png');
  assert.deepEqual([meta.width, meta.height], [120, 80]);
});

// ---------------------------------------------------------------------------

test('cutSubject: green is keyed out everywhere, enclosed gaps too, with no green spill', async () => {
  const src = await figure('#00ff00');
  const cut = await cutSubject(src);
  const { data, info, px } = await rawOf(cut);
  // Trimmed to the figure (ring top 50 … body bottom 670, x 200 … 600), give or take the soft edge.
  assert.ok(Math.abs(info.width - 400) <= 6 && Math.abs(info.height - 620) <= 6, `${info.width}×${info.height}`);
  // The ring's hole (enclosed green) is transparent; the pink body and the white dot stay.
  assert.ok(px(200, 140)[3] < 10, `ring hole ${px(200, 140)}`);
  const body = px(200, 520);
  assert.ok(body[3] > 250 && body[0] > 200 && body[1] < 120, `pink body ${body}`);
  const dot = px(200, 420);
  assert.ok(dot[3] > 250 && Math.min(...dot.slice(0, 3)) > 220, `white dot ${dot}`);
  let greenish = 0;
  for (let i = 0; i < info.width * info.height; i++) {
    const [r, g, b, a] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]];
    if (a > 20 && g > Math.max(r, b) + 30) greenish++;
  }
  assert.equal(greenish, 0, 'no visible pixel keeps a green cast');
});

test('cutSubject: a duller green than asked for (a "neon night" sheet) still goes, all of it', async () => {
  const src = await figure('#3c8c50');
  const cut = await cutSubject(src);
  const { data, info, px } = await rawOf(cut);
  assert.ok(px(200, 140)[3] < 10, `ring hole ${px(200, 140)}`);
  assert.ok(px(200, 520)[3] > 250, 'the pink body stays');
  let half = 0;
  for (let i = 0; i < info.width * info.height; i++) if (data[i * 4 + 3] > 20 && data[i * 4 + 3] < 200) half++;
  assert.ok(half / (info.width * info.height) < 0.03, `${(half / (info.width * info.height) * 100).toFixed(1)} % left half see-through`);
});

test('cutSubject: white is removed from the edges only; white the figure encloses stays', async () => {
  const src = await figure('#ffffff');
  const cut = await cutSubject(src, { background: 'white' });
  const { px, info } = await rawOf(cut);
  assert.ok(Math.abs(info.width - 400) <= 6, `${info.width}`);
  assert.ok(px(200, 140)[3] > 240 && px(200, 140)[0] > 230, `ring hole stays white ${px(200, 140)}`);
  assert.ok(px(5, 5)[3] < 10, 'outside corner is transparent');
  // The white dot inside the body stays (it is enclosed).
  assert.ok(px(200, 420)[3] > 240 && px(200, 420)[1] > 230, `dot ${px(200, 420)}`);
  // auto picks white for this one and green for the green one.
  const auto = await rawOf(await cutSubject(src));
  assert.ok(auto.px(200, 140)[3] > 240);
});

test('cutSubject: auto keeps an existing transparency', async () => {
  const src = await svg(300, 300, '<circle cx="150" cy="150" r="100" fill="#123456"/>').png().toBuffer();
  const { info, px } = await rawOf(await cutSubject(src));
  assert.ok(Math.abs(info.width - 200) <= 2 && Math.abs(info.height - 200) <= 2, `${info.width}×${info.height}`);
  assert.ok(px(100, 100)[3] === 255);
});

// ---------------------------------------------------------------------------

test('makeCharacter colour: 1024² RGBA, ~6 % margin, a 256² small version', async () => {
  const { file, small, check } = await makeCharacter(await figure('#00ff00'), 'colour');
  const meta = await sharp(file).metadata();
  assert.deepEqual([meta.width, meta.height, meta.channels], [1024, 1024, 4]);
  const box = await alphaBox(file);
  // The figure is taller than wide: fitted to the height inside 6 % margins.
  assert.ok(Math.abs(box.y0 - 61) <= 4 && Math.abs(1023 - box.y1 - 61) <= 4, `vertical ${box.y0}…${box.y1}`);
  assert.ok(Math.abs((box.x0 + box.x1) / 2 - 511.5) <= 4, `centred ${box.x0}…${box.x1}`);
  const smallMeta = await sharp(small).metadata();
  assert.deepEqual([smallMeta.width, smallMeta.height, smallMeta.channels], [256, 256, 4]);
  assert.equal(check.width, 1024);
  assert.ok(check.coverage! > 0.15 && check.coverage! < 0.6, `coverage ${check.coverage}`);
  assert.deepEqual(check.warnings, []);
});

test('makeCharacter: a white background left inside a colour figure is reported; mask mode drops it', async () => {
  const src = await svg(800, 800, `<rect width="800" height="800" fill="#ffffff"/>
    <circle cx="400" cy="400" r="300" fill="none" stroke="#202020" stroke-width="60"/>`).jpeg({ quality: 92 }).toBuffer();
  const colour = await makeCharacter(src, 'colour');
  assert.ok(colour.check.warnings.some((w) => /encloses/.test(w)), colour.check.warnings.join(' | '));
  const enclosedColour = (await rawOf(colour.file)).px(512, 512);
  assert.ok(enclosedColour[3] > 240, 'colour keeps the enclosed white');
  const mask = await makeCharacter(src, 'mask');
  const { px, data } = await rawOf(mask.file);
  assert.ok(px(512, 512)[3] < 10, `mask drops the enclosed white ${px(512, 512)}`);
  let coloured = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 0 && (data[i] || data[i + 1] || data[i + 2])) coloured++;
  assert.equal(coloured, 0, 'a mask character is one colour (black + alpha)');
  assert.ok(mask.check.coverage! < colour.check.coverage!);
});

test('makeBoat: 108×124 black silhouette', async () => {
  const src = await svg(600, 400, '<rect width="600" height="400" fill="#fff"/><path d="M60 250 L540 250 L460 330 L140 330 Z" fill="#3a2a1a"/><rect x="290" y="60" width="16" height="190" fill="#3a2a1a"/>').png().toBuffer();
  const { file, check } = await makeBoat(src);
  const { info, data } = await rawOf(file);
  assert.deepEqual([info.width, info.height], [108, 124]);
  let visible = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 0) { visible++; assert.ok(data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0); }
  }
  assert.ok(visible > 300);
  assert.ok(check.coverage! > 0.05);
});

// ---------------------------------------------------------------------------

test('makeLandscapePhoto: 16:9 around the anchor, at most 2400 wide, webp', async () => {
  // Top half red, bottom half blue: a bottom anchor keeps mostly blue.
  const src = await svg(3000, 3000, '<rect width="3000" height="1500" fill="#d02020"/><rect y="1500" width="3000" height="1500" fill="#2020d0"/>').png().toBuffer();
  const out = await makeLandscapePhoto(src);
  assert.deepEqual([out.width, out.height], [2400, 1350]);
  const meta = await sharp(out.file).metadata();
  assert.equal(meta.format, 'webp');
  assert.deepEqual([meta.width, meta.height], [2400, 1350]);
  const { px } = await rawOf(out.file);
  // The crop keeps the bottom 1688 rows: red only in its top ~150 output rows.
  assert.ok(px(1200, 100)[0] > 150 && px(1200, 300)[2] > 150, 'bottom-right anchor keeps the bottom');
  const centre = await makeLandscapePhoto(src, { anchor: 'center' });
  const c = await rawOf(centre.file);
  assert.ok(c.px(1200, 10)[0] > 150 && c.px(1200, 1340)[2] > 150, 'centre anchor: red on top, blue below');
  assert.ok(out.file.length < 400 * 1024);
  assert.equal(out.check.cornerMark, false);
});

test('makeLandscapePhoto: a small picture is enlarged at most 1.25× and reported', async () => {
  const src = await svg(1000, 800, '<rect width="1000" height="800" fill="#406080"/>').jpeg().toBuffer();
  const out = await makeLandscapePhoto(src);
  assert.deepEqual([out.width, out.height], [1250, 703]);
  assert.ok(out.check.warnings.some((w) => /1280/.test(w)), out.check.warnings.join(' | '));
  const big = await makeLandscapePhoto(await svg(1800, 1200, '<rect width="1800" height="1200" fill="#406080"/>').jpeg().toBuffer());
  assert.equal(big.width, 1800);
  assert.ok(!big.check.warnings.some((w) => /1280/.test(w)));
});

test('makeLandscapeMask: darkness becomes ink alpha, ≥ 1024 wide, about 16:9', async () => {
  const src = await svg(1600, 900, `<rect width="1600" height="900" fill="#f4f0e7"/>
    <path d="M900 700 Q1150 300 1400 700" fill="none" stroke="#111" stroke-width="14"/>
    <path d="M1000 760 L1500 760" stroke="#333" stroke-width="8"/>`).jpeg().toBuffer();
  const out = await makeLandscapeMask(src);
  assert.ok(out.width >= 1024);
  assert.ok(Math.abs(out.width / out.height - 1024 / 572) < 0.01, `${out.width}×${out.height}`);
  const meta = await sharp(out.file).metadata();
  assert.equal(meta.format, 'webp');
  assert.equal(meta.hasAlpha, true);
  const { px } = await rawOf(out.file);
  assert.ok(px(50, 50)[3] < 10, 'paper is transparent');
  assert.ok(out.check.coverage! < 0.35);
  assert.ok(out.check.topLeftCoverage! < 0.05, `top-left ${out.check.topLeftCoverage}`);
});

test('makeLandscapeMask: a dark-heavy print is refused (over 35 %); so is a tall picture', async () => {
  const dark = await svg(1600, 900, `<rect width="1600" height="900" fill="#1d2a3a"/><rect x="100" y="80" width="600" height="300" fill="#e8d8b0"/>`).jpeg().toBuffer();
  await assert.rejects(makeLandscapeMask(dark), /ink covers \d+ % \(mask pictures stay under 35 %/);
  const tall = await svg(600, 900, '<rect width="600" height="900" fill="#fff"/><circle cx="300" cy="450" r="50" fill="#000"/>').png().toBuffer();
  await assert.rejects(makeLandscapeMask(tall), /must be wide \(600×900; at least 1\.3:1/);
});

// ---------------------------------------------------------------------------

test('boldSmall: thicker strokes with no light fringe even when the hidden colour is white', async () => {
  // A dark ring whose transparent pixels carry white colour (what a cut-out keeps underneath).
  const size = 512;
  const raw = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    const d = Math.hypot(x - 256, y - 256);
    const ink = d > 170 && d < 182;
    raw[i] = ink ? 30 : 255; raw[i + 1] = ink ? 30 : 255; raw[i + 2] = ink ? 40 : 255; raw[i + 3] = ink ? 255 : 0;
  }
  const mark = await sharp(raw, { raw: { width: size, height: size, channels: 4 } }).png().toBuffer();
  const bold = await rawOf(await boldSmall(mark, 32));
  assert.deepEqual([bold.info.width, bold.info.height], [32, 32]);
  // Naive: grow the alpha without bleeding the colour first.
  const naiveRaw = Buffer.from(raw);
  const grown = Buffer.from(raw);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let a = 0;
    for (let dy = -8; dy <= 8 && !a; dy++) for (let dx = -8; dx <= 8; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < size && yy < size && dx * dx + dy * dy <= 64 && naiveRaw[(yy * size + xx) * 4 + 3]) { a = 255; break; }
    }
    grown[(y * size + x) * 4 + 3] = a;
  }
  const naive = await rawOf(await sharp(grown, { raw: { width: size, height: size, channels: 4 } }).resize(32, 32).png().toBuffer());
  const brightest = (img: Awaited<ReturnType<typeof rawOf>>) => {
    let max = 0;
    for (let i = 0; i < img.data.length; i += 4) if (img.data[i + 3] > 64) max = Math.max(max, 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2]);
    return max;
  };
  assert.ok(brightest(naive) > 120, `the naive way shows a light band (${brightest(naive)})`);
  assert.ok(brightest(bold) < 50, `bold keeps the ink colour to the edge (${brightest(bold)})`);
  const cover = (img: Awaited<ReturnType<typeof rawOf>>) => img.data.reduce((s, v, i) => (i % 4 === 3 ? s + v : s), 0);
  const plain = await rawOf(await sharp(mark).resize(32, 32).png().toBuffer());
  assert.ok(cover(bold) > cover(plain) * 1.4, 'strokes are thicker than a plain resize');
});

// ---------------------------------------------------------------------------

test('iconSet: Mac grid, ICO entries, tiles and a white badge', async () => {
  const mark = (await makeCharacter(await figure('#00ff00'), 'colour')).file;
  const set = await iconSet(mark, { tile: '#1d2433' });

  const mac = await rawOf(set.macPng1024);
  assert.deepEqual([mac.info.width, mac.info.height], [1024, 1024]);
  for (const [x, y] of [[50, 512], [512, 50], [980, 512], [512, 980], [5, 5], [1018, 1018], [99, 99], [130, 130]]) {
    assert.ok(mac.px(x, y)[3] === 0, `transparent outside the 824 body at ${x},${y}`);
  }
  assert.ok(mac.px(110, 512)[3] === 255 && mac.px(512, 110)[3] === 255, 'the body starts at 100');
  assert.deepEqual(mac.px(120, 512).slice(0, 3), [0x1d, 0x24, 0x33]);
  const markBox = await alphaBox(set.macPng1024, 0);
  assert.deepEqual([markBox.x0, markBox.y0, markBox.x1, markBox.y1], [100, 100, 923, 923]);

  // ICO: header, eight PNG entries that read back at their sizes.
  const ico = set.ico;
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  const count = ico.readUInt16LE(4);
  assert.equal(count, 8);
  const sizes: number[] = [];
  for (let k = 0; k < count; k++) {
    const at = 6 + k * 16;
    const size = ico[at] || 256;
    const length = ico.readUInt32LE(at + 8);
    const offset = ico.readUInt32LE(at + 12);
    assert.equal(ico.readUInt16LE(at + 6), 32);
    const entry = ico.subarray(offset, offset + length);
    assert.deepEqual([...entry.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const meta = await sharp(entry).metadata();
    assert.deepEqual([meta.width, meta.height], [size, size]);
    sizes.push(size);
  }
  assert.deepEqual(sizes, [16, 20, 24, 32, 40, 48, 64, 256]);
  assert.equal(ico.readUInt32LE(6 + 12), 6 + 16 * count, 'the first picture follows the directory');

  for (const [size, file] of Object.entries(set.png)) {
    const meta = await sharp(file).metadata();
    assert.deepEqual([meta.width, meta.height], [Number(size), Number(size)]);
  }
  assert.deepEqual(Object.keys(set.png).map(Number), [16, 32, 48, 128, 180, 192, 256, 512]);
  // Full-bleed rounded tile: the corner is cut, the edge middle is the tile.
  const t512 = await rawOf(set.png[512]);
  assert.equal(t512.px(1, 1)[3], 0);
  assert.equal(t512.px(256, 2)[3], 255);

  const badge = await rawOf(set.badge96);
  assert.deepEqual([badge.info.width, badge.info.height], [96, 96]);
  let visible = 0;
  for (let i = 0; i < badge.data.length; i += 4) {
    if (badge.data[i + 3] > 0) { visible++; assert.deepEqual([badge.data[i], badge.data[i + 1], badge.data[i + 2]], [255, 255, 255]); }
  }
  assert.ok(visible > 500);
});

test('iconSet: small sizes use the given small version', async () => {
  const mark = await svg(1024, 1024, '<circle cx="512" cy="512" r="400" fill="#ff0000"/>').png().toBuffer();
  const small = await svg(256, 256, '<rect x="28" y="28" width="200" height="200" fill="#0000ff"/>').png().toBuffer();
  const set = await iconSet(mark, { tile: '#ffffff', small });
  const p16 = await rawOf(set.png[16]);
  assert.ok(p16.px(8, 8)[2] > 200 && p16.px(8, 8)[0] < 60, `16 uses small ${p16.px(8, 8)}`);
  const p128 = await rawOf(set.png[128]);
  assert.ok(p128.px(64, 64)[0] > 200 && p128.px(64, 64)[2] < 60, `128 uses the mark ${p128.px(64, 64)}`);
});

// ---------------------------------------------------------------------------

test('sealMark: a red seal from the brush font, transparent around; a missing glyph throws', async () => {
  const seal = await sealMark('나', { font: 'gungseo', ink: '#b0302a', paper: null });
  const { info, px, data } = await rawOf(seal);
  assert.deepEqual([info.width, info.height], [1024, 1024]);
  assert.equal(px(10, 10)[3], 0, 'outside the frame');
  assert.equal(px(160, 160)[3], 0, 'no paper inside a red seal');
  assert.deepEqual(px(100, 512).slice(0, 4), [0xb0, 0x30, 0x2a, 255], 'the frame is ink');
  let ink = 0;
  for (let y = 200; y < 824; y++) for (let x = 200; x < 824; x++) if (data[(y * 1024 + x) * 4 + 3] > 128) ink++;
  assert.ok(ink > 20000, `the glyph is drawn (${ink} px)`);

  const paper = await rawOf(await sealMark('나루', { font: 'pretendard', ink: '#1f1d1a', paper: '#f2ede3' }));
  assert.equal(paper.px(10, 10)[3], 0);
  assert.equal(paper.px(150, 150)[3], 255, 'inside the frame is paper');

  await assert.rejects(sealMark('龘', { font: 'gungseo', ink: '#b0302a' }), /has no "龘"/);
  await assert.rejects(sealMark('나루터', { font: 'gungseo', ink: '#b0302a' }), /one or two/);
  await assert.rejects(sealMark('나', { font: 'gungseo', ink: 'red' }), /colour/);
});

test('legibility: a thick simple mark scores above a thin detailed one', async () => {
  const thick = await svg(1024, 1024, '<circle cx="512" cy="512" r="380" fill="none" stroke="#000" stroke-width="170"/>').png().toBuffer();
  let lines = '';
  for (let i = 0; i < 40; i++) lines += `<line x1="${100 + i * 20}" y1="120" x2="${140 + i * 18}" y2="900" stroke="#000" stroke-width="5"/>`;
  for (let i = 0; i < 12; i++) lines += `<circle cx="${180 + i * 60}" cy="${200 + (i % 4) * 160}" r="14" fill="#000"/>`;
  const thin = await svg(1024, 1024, lines).png().toBuffer();
  const a = await legibility(thick);
  const b = await legibility(thin);
  assert.ok(a.score > b.score + 0.2, `thick ${a.score} vs thin ${b.score}`);
  assert.ok(a.thinnestStroke > 1.5, `thick stroke ${a.thinnestStroke}`);
  assert.ok(b.thinnestStroke < 0.6, `thin stroke ${b.thinnestStroke}`);
  assert.equal(a.blobs, 1);
  assert.ok(a.coverage > 0.2);
  const preview = await sharp(a.preview8x).metadata();
  assert.deepEqual([preview.width, preview.height], [128, 128]);
});

// ---------------------------------------------------------------------------

test('checkPicture: a small bright mark in a corner is flagged as a watermark', async () => {
  const sky = '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#20304a"/><stop offset="1" stop-color="#5a7aa0"/></linearGradient></defs><rect width="1600" height="900" fill="url(#g)"/><path d="M500 900 L850 450 L1200 900 Z" fill="#14202e"/>';
  const clean = await svg(1600, 900, sky).jpeg({ quality: 90 }).toBuffer();
  const star = '<path transform="translate(1530 830)" d="M0 -34 L8 -8 L34 0 L8 8 L0 34 L-8 8 L-34 0 L-8 -8 Z" fill="#ffffff" opacity="0.85"/>';
  const marked = await svg(1600, 900, sky + star).jpeg({ quality: 90 }).toBuffer();
  assert.equal((await checkPicture(clean, 'landscape')).cornerMark, false);
  const flagged = await checkPicture(marked, 'landscape');
  assert.equal(flagged.cornerMark, true);
  assert.ok(flagged.warnings.some((w) => /watermark/.test(w)));
});

test('checkPicture: the text area (upper-left 2/3) and the mirror hint', async () => {
  const left = await svg(1600, 900, '<rect width="1600" height="900" fill="#fff"/><circle cx="420" cy="330" r="260" fill="#000"/>').png().toBuffer();
  const mask = await makeLandscapeMask(left);
  assert.ok(mask.check.topLeftCoverage! > 0.15, `${mask.check.topLeftCoverage}`);
  assert.equal(mask.check.mirrorHelps, true);
  assert.ok(mask.check.warnings.some((w) => /mirroring/.test(w)));
  const right = await makeLandscapeMask(await sharp(left).flop().png().toBuffer());
  assert.ok(right.check.topLeftCoverage! < 0.08, `${right.check.topLeftCoverage}`);
  assert.equal(right.check.mirrorHelps, false);
  const opaque = await checkPicture(await svg(400, 300, '<rect width="400" height="300" fill="#406080"/>').jpeg().toBuffer(), 'character');
  assert.equal(opaque.coverage, undefined);
  assert.ok(opaque.warnings.some((w) => /transparency/.test(w)));
});
