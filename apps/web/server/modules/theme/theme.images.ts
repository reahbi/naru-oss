/**
 * naru (docs/specs/theming.md §4, §5, §5.7, §7 — P2): the picture work behind `theme_asset`.
 *
 * Pure functions over buffers: no HTTP, no database. Every output is re-encoded by
 * sharp (metadata dropped); SVG is never accepted as input. The rules measured in
 * §5.7 live here:
 *   - HEIC: sharp cannot read it; on a Mac hub `sips` converts it to JPEG first.
 *   - Background: green is keyed out everywhere (enclosed gaps too); white only from
 *     the edges inward (enclosed white stays). A mask character takes alpha from
 *     darkness, so enclosed white disappears there as well.
 *   - The bold small version: bleed the edge colours outward first, then grow the
 *     alpha — growing alpha alone leaves a white fringe or a grey band.
 *   - An ink mask covering more than 35 % (or narrower than 1.3:1) is refused, the
 *     same rule theme.art.ts applies when a screen asks for it.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { openSync } from 'fontkit';
import type { Font } from 'fontkit';
import sharp from 'sharp';

import type { LandscapeAnchor } from '../../../shared/themeSlots.js';
import { findApplicationRoot, getModuleDirectory } from '../../shared/utils.js';

import { MASK_MAX_COVERAGE } from './theme.art.js';

const run = promisify(execFile);

export const MAX_INPUT_BYTES = 40 * 1024 * 1024;
export const MAX_INPUT_PIXELS = 60_000_000;
/** A mask narrower than this climbs under the first screen's text (theme.art.ts). */
export const MASK_MIN_RATIO = 1.3;
/** The first screen lays a mask out at 1024/572 (§2.3). */
const MASK_RATIO = 1024 / 572;
const PHOTO_RATIO = 16 / 9;
/** §2.3: pictures stay under 400 KB. */
const LANDSCAPE_MAX_BYTES = 400 * 1024;

export type PictureSlot = 'landscape' | 'character' | 'boat' | 'icon' | 'runner' | 'any';

export type PictureCheck = {
  width: number;
  height: number;
  bytes: number;
  /** Share of the picture covered by ink / subject (alpha), for pictures with transparency. */
  coverage?: number;
  /**
   * The first screen's text area (upper-left 2/3): the share of it covered by ink or
   * subject (alpha pictures) or busy with detail (opaque photos).
   */
  topLeftCoverage?: number;
  /** The same measure mirrored: true when flipping left–right would clear the text area. */
  mirrorHelps?: boolean;
  /** A small high-contrast blob in a corner unlike the rest — likely a web generator's watermark. */
  cornerMark?: boolean;
  warnings: string[];
};

type Raw = { data: Buffer; width: number; height: number };

const fail = (message: string): never => {
  throw new Error(message);
};

const open = (input: Buffer) => sharp(input, { limitInputPixels: MAX_INPUT_PIXELS });

/** RGBA bytes of a picture (auto-rotated), optionally fitted inside `maxSide`. */
async function toRaw(input: Buffer, maxSide?: number): Promise<Raw> {
  let pipeline = open(input).rotate();
  if (maxSide) pipeline = pipeline.resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true });
  const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

const fromRaw = (raw: Raw) => sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: 4 } });

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
const HEX = /^#[0-9a-f]{6}$/i;
const hexRgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const checkHex = (value: string, what: string) => {
  if (!HEX.test(value)) fail(`${what} must be a colour like #1a2b3c`);
};

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);

/** An ISO-BMFF file whose brands say HEIF (and not AVIF, which sharp reads). */
function isHeif(buf: Buffer): boolean {
  if (buf.length < 16 || buf.toString('latin1', 4, 8) !== 'ftyp') return false;
  const boxSize = Math.min(buf.readUInt32BE(0), buf.length, 256);
  const brands: string[] = [buf.toString('latin1', 8, 12)];
  for (let at = 16; at + 4 <= boxSize; at += 4) brands.push(buf.toString('latin1', at, at + 4));
  if (brands.includes('avif') || brands.includes('avis')) return false;
  return brands.some((brand) => HEIF_BRANDS.has(brand));
}

function looksLikeSvg(buf: Buffer): boolean {
  const head = buf.subarray(0, 1024).toString('utf8').replace(/^﻿/, '').trimStart().toLowerCase();
  return head.startsWith('<') && (head.includes('<svg') || head.startsWith('<?xml') || head.startsWith('<!doctype svg'));
}

async function heicToJpeg(input: Buffer, platform: NodeJS.Platform): Promise<Buffer> {
  if (platform !== 'darwin') fail('HEIC: please send JPEG or PNG');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-heic-'));
  try {
    const from = path.join(dir, 'in.heic');
    const to = path.join(dir, 'out.jpg');
    fs.writeFileSync(from, input);
    try {
      await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '92', from, '--out', to], { timeout: 60_000 });
    } catch {
      fail('HEIC: this picture could not be converted; please send JPEG or PNG');
    }
    return fs.readFileSync(to);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Any picture sharp reads, plus HEIC/HEIF (converted with `sips` on a Mac), turned
 * upright by its EXIF orientation and returned as an RGBA PNG without metadata.
 * Refuses SVG, more than 40 MB and more than 60 megapixels.
 */
export async function readPicture(input: Buffer, nameHint?: string, options: { platform?: NodeJS.Platform } = {}): Promise<Buffer> {
  if (!Buffer.isBuffer(input) || input.length === 0) fail('empty picture');
  if (input.length > MAX_INPUT_BYTES) fail(`the picture is ${Math.round(input.length / 1024 / 1024)} MB (at most 40 MB)`);
  if (looksLikeSvg(input) || /\.svgz?$/i.test(nameHint ?? '')) fail('SVG pictures are not accepted; send PNG, JPEG or WebP');
  let source = input;
  if (isHeif(input) || /\.hei[cf]$/i.test(nameHint ?? '')) source = await heicToJpeg(input, options.platform ?? process.platform);

  let meta: sharp.Metadata;
  try {
    meta = await sharp(source, { limitInputPixels: false }).metadata();
  } catch {
    return fail('not a picture this computer can read (send PNG, JPEG or WebP)');
  }
  if (meta.format === 'svg') fail('SVG pictures are not accepted; send PNG, JPEG or WebP');
  if (meta.format === 'heif' && meta.compression !== 'av1' && source === input) {
    return readPicture(await heicToJpeg(source, options.platform ?? process.platform), undefined, options);
  }
  if (!meta.width || !meta.height) fail('the picture has no size');
  const pixels = meta.width! * meta.height!;
  if (pixels > MAX_INPUT_PIXELS) fail(`the picture is ${Math.round(pixels / 1e6)} megapixels (at most 60)`);
  try {
    return await open(source).rotate().ensureAlpha().png({ compressionLevel: 6 }).toBuffer();
  } catch {
    return fail('not a picture this computer can read (send PNG, JPEG or WebP)');
  }
}

// ---------------------------------------------------------------------------
// Pixel helpers
// ---------------------------------------------------------------------------

/**
 * Gives every (nearly) transparent pixel the colour of the nearest visible one,
 * ring by ring outward, so growing or softening the alpha later never shows the
 * old background colour (§5.7-3).
 */
function bleed(raw: Raw, solid = 8): void {
  const { data, width: w, height: h } = raw;
  const n = w * h;
  const done = new Uint8Array(n);
  let front: number[] = [];
  for (let i = 0; i < n; i++) if (data[i * 4 + 3] > solid) done[i] = 1;
  const neighbours = (i: number, visit: (j: number) => void) => {
    const x = i % w;
    const y = (i - x) / w;
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (y > 0) visit(i - w);
    if (y < h - 1) visit(i + w);
  };
  for (let i = 0; i < n; i++) {
    if (done[i]) continue;
    let near = false;
    neighbours(i, (j) => { if (done[j] === 1) near = true; });
    if (near) front.push(i);
  }
  const queued = new Uint8Array(n);
  for (const i of front) queued[i] = 1;
  while (front.length) {
    for (const i of front) {
      let r = 0, g = 0, b = 0, c = 0;
      neighbours(i, (j) => {
        if (done[j]) { r += data[j * 4]; g += data[j * 4 + 1]; b += data[j * 4 + 2]; c++; }
      });
      if (c) { data[i * 4] = Math.round(r / c); data[i * 4 + 1] = Math.round(g / c); data[i * 4 + 2] = Math.round(b / c); }
    }
    for (const i of front) done[i] = 1;
    const next: number[] = [];
    for (const i of front) neighbours(i, (j) => { if (!done[j] && !queued[j]) { queued[j] = 1; next.push(j); } });
    front = next;
  }
}

/** Grows the alpha by a disc of `radius` pixels (a max filter). */
function dilateAlpha(raw: Raw, radius: number): void {
  if (radius <= 0) return;
  const { data, width: w, height: h } = raw;
  const src = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) src[i] = data[i * 4 + 3];
  const r = Math.ceil(radius);
  const offsets: [number, number][] = [];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= radius * radius + 0.01) offsets.push([dx, dy]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let best = src[y * w + x];
      if (best === 255) continue;
      for (const [dx, dy] of offsets) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const v = src[yy * w + xx];
        if (v > best) { best = v; if (best === 255) break; }
      }
      data[(y * w + x) * 4 + 3] = best;
    }
  }
}

/** A 1-pixel soft edge: a [1 2 1] blur of the alpha. */
function featherAlpha(raw: Raw): void {
  const { data, width: w, height: h } = raw;
  const a = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) a[i] = data[i * 4 + 3];
  const t = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    t[i] = (a[x > 0 ? i - 1 : i] + 2 * a[i] + a[x < w - 1 ? i + 1 : i]) / 4;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    data[i * 4 + 3] = Math.round((t[y > 0 ? i - w : i] + 2 * t[i] + t[y < h - 1 ? i + w : i]) / 4);
  }
}

/** The box around pixels whose alpha is above `min`, or null when there are none. */
function alphaBox(raw: Raw, min = 8): { left: number; top: number; width: number; height: number } | null {
  const { data, width: w, height: h } = raw;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (data[(y * w + x) * 4 + 3] > min) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

function crop(raw: Raw, box: { left: number; top: number; width: number; height: number }): Raw {
  const out = Buffer.alloc(box.width * box.height * 4);
  for (let y = 0; y < box.height; y++) {
    raw.data.copy(out, y * box.width * 4, ((box.top + y) * raw.width + box.left) * 4, ((box.top + y) * raw.width + box.left + box.width) * 4);
  }
  return { data: out, width: box.width, height: box.height };
}

/** Pixels along the outer two rings. */
function borderPixels(raw: Raw): number[] {
  const { width: w, height: h } = raw;
  const out: number[] = [];
  for (let ring = 0; ring < 2 && ring * 2 < Math.min(w, h); ring++) {
    for (let x = ring; x < w - ring; x++) { out.push(ring * w + x, (h - 1 - ring) * w + x); }
    for (let y = ring + 1; y < h - 1 - ring; y++) { out.push(y * w + ring, y * w + (w - 1 - ring)); }
  }
  return out;
}

const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/** How green a pixel is: 1 for pure key green, 0 for anything without a green cast. */
const greenness = (r: number, g: number, b: number) => (g < 40 ? 0 : Math.max(0, g - Math.max(r, b)) / g);

// ---------------------------------------------------------------------------
// Cutting the subject out
// ---------------------------------------------------------------------------

export type CutBackground = 'auto' | 'white' | 'green';

function detectBackground(raw: Raw): 'keep' | 'green' | 'white' {
  const border = borderPixels(raw);
  const { data } = raw;
  const clear = border.filter((i) => data[i * 4 + 3] < 32).length;
  if (clear > border.length * 0.5) return 'keep';
  const green = border.filter((i) => data[i * 4 + 3] >= 32 && greenness(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) > 0.35).length;
  return green > border.length * 0.6 ? 'green' : 'white';
}

function keyGreen(raw: Raw): void {
  const { data, width: w, height: h } = raw;
  const border = borderPixels(raw).filter((i) => greenness(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) > 0.35);
  const key = [0, 1, 2].map((c) => median(border.map((i) => data[i * 4 + c])));
  // A service asked for #00ff00 sometimes paints a duller green to suit the style (2026-12-01:
  // a "neon night" sheet came back dark teal-green and a third of each figure's square stayed
  // half see-through). Whatever is close to the measured key goes too, not only what is green.
  const nearKey = (r: number, g: number, b: number) => Math.hypot(r - key[0], g - key[1], b - key[2]);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    const r = data[p], g = data[p + 1], b = data[p + 2];
    const s = greenness(r, g, b);
    const solid = Math.min(1 - smoothstep(0.2, 0.5, s), border.length ? smoothstep(28, 80, nearKey(r, g, b)) : 1);
    const a = solid * (data[p + 3] / 255);
    if (a <= 0.02) { data[p + 3] = 0; continue; }
    let rr = r, gg = g, bb = b;
    if (a < 0.98 && border.length) {
      // Un-mix the key from an edge pixel: c = a·F + (1 − a)·K.
      rr = (r - (1 - a) * key[0]) / a;
      gg = (g - (1 - a) * key[1]) / a;
      bb = (b - (1 - a) * key[2]) / a;
    }
    // Despill: no green cast left on the figure's edges.
    if (s > 0.08 || a < 0.98) gg = Math.min(gg, Math.max(rr, bb));
    data[p] = Math.round(Math.min(255, Math.max(0, rr)));
    data[p + 1] = Math.round(Math.min(255, Math.max(0, gg)));
    data[p + 2] = Math.round(Math.min(255, Math.max(0, bb)));
    data[p + 3] = Math.round(a * 255);
  }
}

/** Keys the background out from the edges; returns the share of the figure that still looks like background (enclosed). */
function keyWhite(raw: Raw): number {
  const { data, width: w, height: h } = raw;
  const n = w * h;
  const border = borderPixels(raw);
  const bg = [0, 1, 2].map((c) => median(border.map((i) => data[i * 4 + c])));
  const tolerance = 26;
  const isBg = (i: number) => Math.max(Math.abs(data[i * 4] - bg[0]), Math.abs(data[i * 4 + 1] - bg[1]), Math.abs(data[i * 4 + 2] - bg[2])) <= tolerance;
  // Flood from the edges only: white the figure encloses stays (§5.7-2).
  const state = new Uint8Array(n); // 1 = background
  const stack: number[] = [];
  for (const i of border) if (!state[i] && isBg(i)) { state[i] = 1; stack.push(i); }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w, y = (i - x) / w;
    const visit = (j: number) => { if (!state[j] && isBg(j)) { state[j] = 1; stack.push(j); } };
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (y > 0) visit(i - w);
    if (y < h - 1) visit(i + w);
  }
  const touchesBg = (i: number) => {
    const x = i % w, y = (i - x) / w;
    return (x > 0 && state[i - 1] === 1) || (x < w - 1 && state[i + 1] === 1) || (y > 0 && state[i - w] === 1) || (y < h - 1 && state[i + w] === 1);
  };
  const ring: number[] = [];
  for (let i = 0; i < n; i++) if (!state[i] && touchesBg(i)) ring.push(i);
  for (const i of ring) state[i] = 2;
  // The edge ring is a mix of figure and background: take the figure colour from
  // just inside, and the alpha from how far the pixel sits from the background.
  const updates: [number, number, number[]][] = [];
  for (const i of ring) {
    const x = i % w, y = (i - x) / w;
    const inner: number[] = [0, 0, 0];
    let c = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const j = yy * w + xx;
      if (state[j] !== 0) continue;
      inner[0] += data[j * 4]; inner[1] += data[j * 4 + 1]; inner[2] += data[j * 4 + 2]; c++;
    }
    const px = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
    let figure = px;
    let alpha: number;
    if (c) {
      figure = inner.map((v) => v / c);
      const d = figure.map((v, k) => v - bg[k]);
      const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
      alpha = len2 < 30 * 30 ? 1 : clamp01(((px[0] - bg[0]) * d[0] + (px[1] - bg[1]) * d[1] + (px[2] - bg[2]) * d[2]) / len2);
    } else {
      // A hairline with nothing inside it: colour-to-alpha against the background.
      alpha = clamp01(Math.max(...px.map((v, k) => (bg[k] - v) / Math.max(1, bg[k]))) * 1.2);
      figure = px.map((v, k) => (alpha > 0.05 ? bg[k] - (bg[k] - v) / alpha : v));
    }
    updates.push([i, alpha, figure]);
  }
  for (const [i, alpha, figure] of updates) {
    data[i * 4] = Math.round(Math.min(255, Math.max(0, figure[0])));
    data[i * 4 + 1] = Math.round(Math.min(255, Math.max(0, figure[1])));
    data[i * 4 + 2] = Math.round(Math.min(255, Math.max(0, figure[2])));
    data[i * 4 + 3] = Math.round(alpha * (data[i * 4 + 3] / 255) * 255);
  }
  let figure = 0, enclosed = 0;
  for (let i = 0; i < n; i++) {
    if (state[i] === 1) { data[i * 4 + 3] = 0; continue; }
    figure++;
    if (state[i] === 0 && isBg(i)) enclosed++;
  }
  return figure ? enclosed / figure : 0;
}

type Cut = { raw: Raw; mode: 'keep' | 'green' | 'white'; enclosed: number };

async function cutRaw(src: Buffer, background: CutBackground = 'auto'): Promise<Cut> {
  const raw = await toRaw(src, 2048);
  const mode = background === 'auto' ? detectBackground(raw) : background;
  let enclosed = 0;
  if (mode === 'green') keyGreen(raw);
  else if (mode === 'white') enclosed = keyWhite(raw);
  bleed(raw);
  if (mode !== 'keep') featherAlpha(raw);
  const box = alphaBox(raw) ?? fail('nothing is left after removing the background');
  return { raw: crop(raw, box), mode, enclosed };
}

/** A white background enclosed by the figure stays (§5.7-2): say so when it is a noticeable part. */
const enclosedWarning = (cut: Cut) => (cut.mode === 'white' && cut.enclosed > 0.03
  ? [`${Math.round(cut.enclosed * 100)} % of the figure is background the figure encloses (it stays white); for a "colour" picture ask for a transparent or flat green (#00ff00) background`]
  : []);

/**
 * The picture's subject on transparency, trimmed. 'green' keys chroma green out
 * everywhere (gaps the figure encloses too); 'white' removes the background only
 * from the edges inward; 'auto' keeps an existing transparency, or picks green when
 * the edges are mostly green, else white. 1-pixel soft edge, green spill removed.
 */
export async function cutSubject(src: Buffer, options: { background?: CutBackground } = {}): Promise<Buffer> {
  return fromRaw((await cutRaw(src, options.background)).raw).png().toBuffer();
}

// ---------------------------------------------------------------------------
// Slot pictures
// ---------------------------------------------------------------------------

const ANCHOR_POSITION: Record<LandscapeAnchor, [number, number]> = {
  'bottom-right': [1, 1],
  bottom: [0.5, 1],
  right: [1, 0.5],
  center: [0.5, 0.5],
  'bottom-left': [0, 1],
};

/**
 * A first-screen photo: cut to 16:9 around the anchor, 1600–2400 wide (never
 * enlarged beyond 1.25×), WebP q78 (lower only if needed to stay under 400 KB).
 */
export async function makeLandscapePhoto(src: Buffer, options: { anchor?: LandscapeAnchor } = {}): Promise<{ file: Buffer; width: number; height: number; check: PictureCheck }> {
  const anchor = options.anchor ?? 'bottom-right';
  const position = ANCHOR_POSITION[anchor] ?? fail(`unknown anchor ${String(anchor)}`);
  const meta = await open(src).metadata();
  const w = meta.autoOrient?.width ?? meta.width ?? fail('the picture has no size');
  const h = meta.autoOrient?.height ?? meta.height ?? fail('the picture has no size');
  const cropW = w / h > PHOTO_RATIO ? Math.round(h * PHOTO_RATIO) : w;
  const cropH = w / h > PHOTO_RATIO ? h : Math.round(w / PHOTO_RATIO);
  const left = Math.round((w - cropW) * position[0]);
  const top = Math.round((h - cropH) * position[1]);
  const width = cropW > 2400 ? 2400 : cropW >= 1600 ? cropW : Math.min(1600, Math.floor(cropW * 1.25));
  const height = Math.round(width / PHOTO_RATIO);
  const base = open(src).rotate().extract({ left, top, width: cropW, height: cropH }).resize(width, height, { fit: 'fill', kernel: 'lanczos3' }).removeAlpha();
  const flat = await base.png().toBuffer();
  let file = await sharp(flat).webp({ quality: 78 }).toBuffer();
  for (const quality of [70, 62, 55]) {
    if (file.length <= LANDSCAPE_MAX_BYTES) break;
    file = await sharp(flat).webp({ quality }).toBuffer();
  }
  const check = await checkPicture(file, 'landscape');
  if (width < 1280) check.warnings.unshift(`only ${width} px wide after cropping (the first screen looks sharp from 1280; 1600 or more is best)`);
  return { file, width, height, check };
}

/**
 * The chat's backdrop (2026-12-01): any picture, at most 1920 on its long side. The screen
 * lays it blurred and faint behind the chat, so detail does not matter; a small file does.
 */
export async function makeChatBackdrop(src: Buffer): Promise<{ file: Buffer; width: number; height: number; check: PictureCheck }> {
  const flat = await open(src).rotate().resize(1920, 1920, { fit: 'inside', withoutEnlargement: true }).removeAlpha().png().toBuffer();
  const meta = await sharp(flat).metadata();
  const width = meta.width ?? fail('the picture has no size');
  const height = meta.height ?? fail('the picture has no size');
  let file = await sharp(flat).webp({ quality: 72 }).toBuffer();
  for (const quality of [62, 50]) {
    if (file.length <= 1_200_000) break;
    file = await sharp(flat).webp({ quality }).toBuffer();
  }
  const warnings = Math.max(width, height) < 960 ? [`only ${width}×${height}; behind a wide chat it will look soft even before the blur`] : [];
  return { file, width, height, check: { width, height, bytes: file.length, warnings } };
}

/**
 * A first-screen ink mask: darkness becomes alpha (black ink on transparency),
 * fitted into the screen's 1024/572 frame with empty space top-left, at least 1024
 * wide. Refused when narrower than 1.3:1 or when the ink covers more than 35 %.
 */
export async function makeLandscapeMask(src: Buffer): Promise<{ file: Buffer; width: number; height: number; check: PictureCheck }> {
  const flat = await open(src).rotate().flatten({ background: '#ffffff' }).resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const raw: Raw = { data: flat.data, width: flat.info.width, height: flat.info.height };
  if (raw.width / raw.height < MASK_MIN_RATIO) fail(`landscape: a mask picture must be wide (${raw.width}×${raw.height}; at least 1.3:1, about 16:9)`);
  const n = raw.width * raw.height;
  const lums: number[] = [];
  const step = Math.max(1, Math.floor(n / 40000));
  for (let i = 0; i < n; i += step) lums.push(luma(raw.data[i * 4], raw.data[i * 4 + 1], raw.data[i * 4 + 2]));
  lums.sort((a, b) => a - b);
  const paper = Math.max(160, lums[Math.floor(lums.length * 0.9)]) - 10;
  const ink = Math.min(lums[Math.floor(lums.length * 0.01)], paper - 90);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const l = luma(raw.data[p], raw.data[p + 1], raw.data[p + 2]);
    raw.data[p] = 0; raw.data[p + 1] = 0; raw.data[p + 2] = 0;
    raw.data[p + 3] = Math.round(clamp01((paper - l) / (paper - ink)) * 255);
  }
  const width = Math.min(2048, Math.max(1024, raw.width));
  const height = Math.round(width / MASK_RATIO);
  const upscale = width / raw.width;
  const file = await fromRaw(raw).resize(width, height, { fit: 'contain', position: 'southeast', background: { r: 0, g: 0, b: 0, alpha: 0 }, kernel: 'lanczos3' })
    .webp({ quality: 80, alphaQuality: 90 }).toBuffer();
  const { data } = await sharp(file).ensureAlpha().extractChannel(3).resize(64, 64, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const coverage = data.reduce((sum, value) => sum + value, 0) / (data.length * 255);
  if (coverage > MASK_MAX_COVERAGE) fail(`landscape: the ink covers ${Math.round(coverage * 100)} % (mask pictures stay under ${MASK_MAX_COVERAGE * 100} %; use "photo" for a full picture)`);
  const check = await checkPicture(file, 'landscape');
  if (upscale > 1.5) check.warnings.unshift(`enlarged ${upscale.toFixed(1)}× (the source is ${raw.width} px wide); the lines may look soft`);
  return { file, width, height, check };
}

/** Fits a cut subject into a transparent square with `margin` on each side. */
async function fitSquare(raw: Raw, size: number, margin: number): Promise<Buffer> {
  const box = Math.round(size * (1 - 2 * margin));
  const inner = await fromRaw(raw).resize(box, box, { fit: 'inside', kernel: 'lanczos3' }).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: inner, gravity: 'center' }]).png().toBuffer();
}

/** One colour: alpha = cut alpha × darkness (enclosed white disappears, §5.7-2). */
function toInkMask(raw: Raw): void {
  const { data } = raw;
  const n = raw.width * raw.height;
  const lums: number[] = [];
  for (let i = 0; i < n; i++) if (data[i * 4 + 3] > 128) lums.push(luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]));
  lums.sort((a, b) => a - b);
  const ink = lums.length ? lums[Math.floor(lums.length * 0.02)] : 0;
  const paper = Math.max(ink + 60, 245);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const dark = clamp01((paper - luma(data[p], data[p + 1], data[p + 2])) / (paper - ink));
    data[p + 3] = Math.round(dark * data[p + 3]);
    data[p] = 0; data[p + 1] = 0; data[p + 2] = 0;
  }
}

/**
 * A character: the subject on a 1024² transparent square (6 % margin) plus the bold
 * small version (256²) the tiny sizes use. 'mask' = one colour, alpha from darkness;
 * 'colour' = as drawn.
 */
export async function makeCharacter(src: Buffer, mode: 'mask' | 'colour', options: { background?: CutBackground } = {}): Promise<{ file: Buffer; small: Buffer; check: PictureCheck }> {
  const cut = await cutRaw(src, options.background);
  const raw = cut.raw;
  if (mode === 'mask') toInkMask(raw);
  const trimmed = alphaBox(raw) ?? fail('nothing is left of the character');
  const file = await fitSquare(crop(raw, trimmed), 1024, 0.06);
  const small = await boldSmall(file, 256, { forSize: 32 });
  const check = await checkPicture(file, 'character');
  if (mode === 'colour') check.warnings.push(...enclosedWarning(cut));
  if (mode === 'mask' && (check.coverage ?? 0) > 0.45) check.warnings.push('a one-colour character this solid reads as a blob; open line work suits "mask" (or use "colour")');
  return { file, small, check };
}

/** The boat beside the login title and in the flow map: a black silhouette, 108×124 (4× the 27×31 place). */
export async function makeBoat(src: Buffer, options: { background?: CutBackground } = {}): Promise<{ file: Buffer; check: PictureCheck }> {
  const { raw } = await cutRaw(src, options.background);
  for (let i = 0; i < raw.width * raw.height; i++) { raw.data[i * 4] = 0; raw.data[i * 4 + 1] = 0; raw.data[i * 4 + 2] = 0; }
  const inner = await fromRaw(raw).resize(100, 116, { fit: 'inside', kernel: 'lanczos3' }).png().toBuffer();
  const file = await sharp({ create: { width: 108, height: 124, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: inner, gravity: 'center' }]).png().toBuffer();
  return { file, check: await checkPicture(file, 'boat') };
}

export const RUNNER_FRAMES = 6;
export const RUNNER_FRAME_W = 180;
export const RUNNER_FRAME_H = 132;

/**
 * Slices a 3×2 (6-frame) running sprite sheet into a single transparent 1080×132
 * horizontal WebP strip with consistent cross-frame scaling and locked ground baseline.
 * Accepts either chroma-green/white colour sheets (`mode: 'colour'`) or ink-on-paper
 * sheets (`mode: 'mask'`).
 */
export async function makeRunnerStrip(
  src: Buffer,
  mode: 'mask' | 'colour' = 'colour',
  options: { background?: CutBackground } = {},
): Promise<{ file: Buffer; frames: number; frameWidth: number; frameHeight: number; width: number; height: number; inkMask: boolean; check: PictureCheck }> {
  const oriented = await open(src).rotate().ensureAlpha().png().toBuffer();
  const meta = await sharp(oriented).metadata();
  const totalW = meta.width ?? fail('runner sheet has no width');
  const totalH = meta.height ?? fail('runner sheet has no height');
  const cols = totalW / totalH >= 4 ? RUNNER_FRAMES : 3;
  const rows = cols === RUNNER_FRAMES ? 1 : 2;
  const cellW = Math.floor(totalW / cols);
  const cellH = Math.floor(totalH / rows);
  if (cellW < 32 || cellH < 32) fail(`runner sheet cells are too small (${cellW}×${cellH})`);
  const insetX = Math.max(0, Math.round(cellW * 0.02));
  const insetY = Math.max(0, Math.round(cellH * 0.02));

  const extracted: (Raw | null)[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const left = c * cellW + insetX;
      const top = r * cellH + insetY;
      const width = Math.max(16, cellW - insetX * 2);
      const height = Math.max(16, cellH - insetY * 2);
      const cellBuf = await sharp(oriented).extract({ left, top, width, height }).png().toBuffer();
      try {
        const cut = await cutRaw(cellBuf, options.background);
        const raw = cut.raw;
        if (mode === 'mask') toInkMask(raw);
        const trimmed = alphaBox(raw);
        extracted.push(trimmed ? crop(raw, trimmed) : null);
      } catch {
        extracted.push(null);
      }
    }
  }

  const valid = extracted.filter((frame): frame is Raw => frame !== null);
  if (valid.length < 2) fail('nothing is left of the runner sprite sheet after removing the background');

  // Fill any rare blank cell from the nearest valid frame so the loop never blinks empty.
  const filled: Raw[] = extracted.map((frame, index) => {
    if (frame) return frame;
    for (let dist = 1; dist < extracted.length; dist++) {
      if (index - dist >= 0 && extracted[index - dist]) return extracted[index - dist]!;
      if (index + dist < extracted.length && extracted[index + dist]) return extracted[index + dist]!;
    }
    return valid[0];
  });

  const maxW = Math.max(...valid.map((f) => f.width));
  const maxH = Math.max(...valid.map((f) => f.height));
  const padX = 8;
  const padBottom = 8;
  const padTop = 8;
  const scale = Math.min((RUNNER_FRAME_W - padX * 2) / maxW, (RUNNER_FRAME_H - padTop - padBottom) / maxH);

  const composites: sharp.OverlayOptions[] = [];
  for (let i = 0; i < filled.length; i++) {
    const f = filled[i];
    const targetW = Math.max(1, Math.min(RUNNER_FRAME_W - padX * 2, Math.round(f.width * scale)));
    const targetH = Math.max(1, Math.min(RUNNER_FRAME_H - padTop - padBottom, Math.round(f.height * scale)));
    const resized = await fromRaw(f).resize(targetW, targetH, { fit: 'inside', kernel: 'lanczos3' }).png().toBuffer();
    const rMeta = await sharp(resized).metadata();
    const rw = rMeta.width ?? targetW;
    const rh = rMeta.height ?? targetH;
    const x = i * RUNNER_FRAME_W + Math.round((RUNNER_FRAME_W - rw) / 2);
    const y = Math.max(padTop, RUNNER_FRAME_H - padBottom - rh);
    composites.push({ input: resized, left: x, top: y });
  }

  const stripWidth = RUNNER_FRAME_W * filled.length;
  const stripHeight = RUNNER_FRAME_H;
  const file = await sharp({
    create: { width: stripWidth, height: stripHeight, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite(composites)
    .webp({ quality: 84, alphaQuality: 92 })
    .toBuffer();

  const check: PictureCheck = {
    width: stripWidth,
    height: stripHeight,
    bytes: file.length,
    warnings: valid.length < filled.length ? [`${filled.length - valid.length} of ${filled.length} runner frames were empty and filled from a neighbour`] : [],
  };
  return {
    file,
    frames: filled.length,
    frameWidth: RUNNER_FRAME_W,
    frameHeight: RUNNER_FRAME_H,
    width: stripWidth,
    height: stripHeight,
    inkMask: mode === 'mask',
    check,
  };
}

/**
 * The bold version of a mark for tiny sizes (§5.7-3): edge colours bled outward
 * first, then the alpha grown by half a pixel of the display size on each side (and
 * pale strokes darkened), then resized to `size`. `forSize` is the size it will be
 * shown at when that differs from `size` (the 256² `small` is shown at 16–48).
 */
export async function boldSmall(mark: Buffer, size: number, options: { forSize?: number } = {}): Promise<Buffer> {
  const forSize = options.forSize ?? size;
  const work = Math.min(1024, Math.max(size, forSize * 8));
  const fitted = await open(mark).rotate().resize(work, work, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 }, kernel: 'lanczos3' })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const raw: Raw = { data: fitted.data, width: fitted.info.width, height: fitted.info.height };
  bleed(raw, 24);
  // Pale washes fade first at tiny sizes: lift the alpha a little.
  for (let i = 0; i < raw.width * raw.height; i++) raw.data[i * 4 + 3] = Math.round(255 * (raw.data[i * 4 + 3] / 255) ** 0.7);
  dilateAlpha(raw, (work / forSize) * 0.5);
  return fromRaw(raw).resize(size, size, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer();
}

// ---------------------------------------------------------------------------
// Seal (a stamp of letters)
// ---------------------------------------------------------------------------

const FONT_FILES = { gungseo: 'ChosunGs.subset.woff2', pretendard: 'PretendardVariable.woff2' } as const;
/** Extra stroke around each glyph, in em: Pretendard Regular → about ExtraBold; the brush font as it is. */
const FONT_WEIGHT = { gungseo: 0.012, pretendard: 0.06 } as const;
const fontCache = new Map<string, Font>();

/** apps/web/public/fonts, from the source tree or the compiled dist-server. */
export function fontsDir(): string {
  return path.join(findApplicationRoot(getModuleDirectory(import.meta.url)), 'public', 'fonts');
}

function loadFont(name: keyof typeof FONT_FILES): Font {
  const hit = fontCache.get(name);
  if (hit) return hit;
  const file = path.join(fontsDir(), FONT_FILES[name]);
  // fontkit's getVariation() cannot rebuild a WOFF2 font, so a variable font is read
  // at its default weight and the seal makes it heavier with a stroke (FONT_WEIGHT).
  const font = openSync(file);
  fontCache.set(name, font);
  return font;
}

/**
 * A seal mark (1024² PNG): one or two characters drawn from naru's own font files
 * (generators break Hangul, §5.2) inside a square frame. Without `paper` it is a red
 * seal: ink border and glyphs on transparency; with `paper` the square is filled.
 * Throws when the font lacks a character.
 */
export async function sealMark(text: string, options: { font: 'gungseo' | 'pretendard'; ink: string; paper?: string | null }): Promise<Buffer> {
  const chars = Array.from((text ?? '').trim()).filter((c) => c.trim());
  if (chars.length < 1 || chars.length > 2) fail('a seal takes one or two characters');
  if (!(options.font in FONT_FILES)) fail(`unknown font ${String(options.font)}`);
  checkHex(options.ink, 'ink');
  if (options.paper) checkHex(options.paper, 'paper');
  const font = loadFont(options.font);
  const glyphs = chars.map((c) => {
    const glyph = font.glyphForCodePoint(c.codePointAt(0)!);
    if (!glyph || glyph.id === 0) fail(`the ${options.font} font has no "${c}"`);
    return glyph;
  });
  const S = 1024;
  const frame = 72; // outer margin
  const stroke = 56;
  const inner = S - 2 * frame - 2 * stroke;
  const pad = 44;
  const cellW = inner - 2 * pad;
  const cellH = (inner - 2 * pad - (glyphs.length - 1) * 24) / glyphs.length;
  const paths = glyphs.map((glyph, index) => {
    const grow = (FONT_WEIGHT[options.font] * font.unitsPerEm) / 2;
    const { minX, minY, maxX, maxY } = { minX: glyph.bbox.minX - grow, minY: glyph.bbox.minY - grow, maxX: glyph.bbox.maxX + grow, maxY: glyph.bbox.maxY + grow };
    const gw = Math.max(1, maxX - minX), gh = Math.max(1, maxY - minY);
    const scale = Math.min(cellW / gw, cellH / gh);
    const cx = S / 2;
    const cy = frame + stroke + pad + cellH / 2 + index * (cellH + 24);
    const tx = cx - ((minX + maxX) / 2) * scale;
    const ty = cy + ((minY + maxY) / 2) * scale;
    return `<path transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${scale.toFixed(5)} ${(-scale).toFixed(5)})" stroke-width="${(grow * 2).toFixed(1)}" d="${glyph.path.toSVG()}"/>`;
  });
  const box = frame + stroke / 2;
  const side = S - 2 * box;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">`
    + `<rect x="${box}" y="${box}" width="${side}" height="${side}" rx="40" fill="${options.paper ?? 'none'}" stroke="${options.ink}" stroke-width="${stroke}"/>`
    + `<g fill="${options.ink}" stroke="${options.ink}" stroke-linejoin="round">${paths.join('')}</g></svg>`;
  return sharp(Buffer.from(svg)).ensureAlpha().png().toBuffer();
}

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------

/** Windows ICO with PNG-compressed entries (read from Vista on). */
export function icoFile(entries: { size: number; data: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + entries.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  let offset = header.length;
  entries.forEach(({ size, data }, index) => {
    const at = 6 + index * 16;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt8(0, at + 2);
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...entries.map((entry) => entry.data)]);
}

const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256] as const;
const PNG_SIZES = [16, 32, 48, 128, 180, 192, 256, 512] as const;
export type IconSet = {
  macPng1024: Buffer;
  ico: Buffer;
  png: Record<(typeof PNG_SIZES)[number], Buffer>;
  badge96: Buffer;
};

/** Paints every visible pixel one colour, keeping the alpha. */
async function recolour(mark: Buffer, hex: string): Promise<Buffer> {
  const raw = await toRaw(mark);
  const [r, g, b] = hexRgb(hex);
  for (let i = 0; i < raw.width * raw.height; i++) { raw.data[i * 4] = r; raw.data[i * 4 + 1] = g; raw.data[i * 4 + 2] = b; }
  return fromRaw(raw).png().toBuffer();
}

/**
 * Every icon file from one mark (§5.1, §5.7): the Mac picture on Apple's grid (824
 * body + transparent margin, mark at 0.8 of the body), a Windows ICO (16–256),
 * rounded full-bleed tiles for tabs and logos (mark at 0.86), and a one-colour
 * white push badge. Below 64 px the bold version is used: `small` when given, else
 * boldSmall(mark). `ink` paints a one-colour (mask) mark before it goes on the tile.
 */
export async function iconSet(mark: Buffer, options: { tile: string; small?: Buffer; ink?: string }): Promise<IconSet> {
  checkHex(options.tile, 'tile');
  if (options.ink) checkHex(options.ink, 'ink');
  const big = options.ink ? await recolour(mark, options.ink) : mark;
  const small = options.small ? (options.ink ? await recolour(options.small, options.ink) : options.small) : null;
  const markAt = async (box: number, shownAt: number) => {
    if (shownAt < 64) {
      if (small) return open(small).resize(box, box, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 }, kernel: 'lanczos3' }).png().toBuffer();
      return boldSmall(big, box);
    }
    return open(big).resize(box, box, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 }, kernel: 'lanczos3' }).png().toBuffer();
  };
  /** A rounded tile of `body` px at (`offset`, `offset`) in a `size` canvas, the mark at `fill`. */
  const tile = async (size: number, body: number, offset: number, radius: number, fill: number) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect x="${offset}" y="${offset}" width="${body}" height="${body}" rx="${radius}" fill="${options.tile}"/></svg>`;
    const box = Math.max(1, Math.round(body * fill));
    const inner = await markAt(box, size);
    const at = offset + Math.round((body - box) / 2);
    return sharp(Buffer.from(svg)).composite([{ input: inner, left: at, top: at }]).png().toBuffer();
  };
  const roundTile = (size: number, fill: number) => tile(size, size, 0, (14 * size) / 64, fill);

  // Apple's grid: a 1024 canvas, an 824 body with a 185.4 corner radius, 100 px margin.
  const macPng1024 = await tile(1024, 824, 100, 185.4, 0.8);
  const ico = icoFile(await Promise.all(ICO_SIZES.map(async (size) => ({ size, data: await roundTile(size, 0.8) }))));
  const png = Object.fromEntries(await Promise.all(PNG_SIZES.map(async (size) => [size, await roundTile(size, 0.86)] as const))) as IconSet['png'];
  // Android draws the badge as an alpha silhouette: white on transparency.
  const badgeMark = await boldSmall(big, 84, { forSize: 48 });
  const badgeWhite = await recolour(badgeMark, '#ffffff');
  const badge96 = await sharp({ create: { width: 96, height: 96, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: badgeWhite, gravity: 'center' }]).png().toBuffer();
  return { macPng1024, ico, png, badge96 };
}

// ---------------------------------------------------------------------------
// 16 px legibility (§5.3)
// ---------------------------------------------------------------------------

async function alphaAt(mark: Buffer, size: number): Promise<Float32Array> {
  const { data } = await open(mark).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 }, kernel: 'lanczos3' })
    .ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  return Float32Array.from(data, (v) => v / 255);
}

function components(mask: Uint8Array, w: number, h: number): number {
  const seen = new Uint8Array(w * h);
  let count = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || seen[i]) continue;
    count++;
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % w, y = (j - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const k = yy * w + xx;
        if (mask[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
      }
    }
  }
  return count;
}

/**
 * Local stroke width of every ink pixel (the "local thickness": the widest inscribed
 * disc that covers it), from a chamfer distance transform, in pixels.
 */
function strokeWidths(mask: Uint8Array, w: number, h: number): number[] {
  const INF = 1e9;
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = mask[i] ? INF : 0;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : d[y * w + x]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!d[i]) continue;
    d[i] = Math.min(d[i], at(x - 1, y) + 1, at(x, y - 1) + 1, at(x - 1, y - 1) + 1.4142, at(x + 1, y - 1) + 1.4142);
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    if (!d[i]) continue;
    d[i] = Math.min(d[i], at(x + 1, y) + 1, at(x, y + 1) + 1, at(x + 1, y + 1) + 1.4142, at(x - 1, y + 1) + 1.4142);
  }
  const thick = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const r = d[y * w + x];
    if (!r) continue;
    const reach = Math.ceil(r) - 1;
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h || dx * dx + dy * dy >= r * r) continue;
      const j = yy * w + xx;
      if (mask[j] && thick[j] < r) thick[j] = r;
    }
  }
  const widths: number[] = [];
  for (let i = 0; i < w * h; i++) if (mask[i]) widths.push(2 * thick[i] - 1);
  return widths;
}

export type Legibility = { coverage: number; thinnestStroke: number; blobs: number; score: number; preview8x: Buffer };

/**
 * How well a mark reads at 16 px (§5.3): alpha coverage at 16, the thinnest stroke
 * (10th percentile of the ink's local stroke width, in 16-px pixels), the number of separate blobs
 * at 16, a 0–1 score, and the 16 px bold render enlarged ×8 to look at.
 */
export async function legibility(mark: Buffer): Promise<Legibility> {
  const a16 = await alphaAt(mark, 16);
  const coverage = a16.reduce((s, v) => s + v, 0) / a16.length;
  const ink16 = Uint8Array.from(a16, (v) => (v >= 0.5 ? 1 : 0));
  const blobs = components(ink16, 16, 16);
  const mid = a16.filter((v) => v > 0.15 && v < 0.85).length;
  const inked = a16.filter((v) => v > 0.15).length;
  const muddiness = inked ? mid / inked : 1;

  const a64 = await alphaAt(mark, 64);
  const widths = strokeWidths(Uint8Array.from(a64, (v) => (v >= 0.5 ? 1 : 0)), 64, 64).sort((x, y) => x - y);
  const thinnestStroke = widths.length ? widths[Math.floor(widths.length * 0.1)] / 4 : 0;

  const sCoverage = coverage < 0.06 ? 0 : coverage < 0.2 ? (coverage - 0.06) / 0.14 : coverage <= 0.55 ? 1 : Math.max(0.3, 1 - (coverage - 0.55) / 0.43);
  const sStroke = clamp01((thinnestStroke - 0.4) / 1.1);
  const sBlobs = blobs === 0 ? 0 : blobs <= 3 ? 1 : Math.max(0, 1 - (blobs - 3) * 0.15);
  const sCrisp = clamp01(1 - muddiness);
  const score = Math.round((0.3 * sCoverage + 0.3 * sStroke + 0.2 * sBlobs + 0.2 * sCrisp) * 1000) / 1000;

  const preview = await boldSmall(mark, 16);
  const preview8x = await sharp(preview).resize(128, 128, { kernel: 'nearest' }).png().toBuffer();
  return { coverage: Math.round(coverage * 1000) / 1000, thinnestStroke: Math.round(thinnestStroke * 100) / 100, blobs, score, preview8x };
}

// ---------------------------------------------------------------------------
// Checks (§4.4)
// ---------------------------------------------------------------------------

/** Luminance gradient magnitude (Sobel, 0–1) of an RGB(A) raw picture. */
function gradient(raw: Raw): Float32Array {
  const { data, width: w, height: h } = raw;
  const l = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) l[i] = luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) / 255;
  const g = new Float32Array(w * h);
  const at = (x: number, y: number) => l[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
    const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
    g[y * w + x] = Math.hypot(gx, gy) / 4;
  }
  return g;
}

/** Mean of `values` over a rectangle. */
function regionMean(values: Float32Array, w: number, x0: number, y0: number, x1: number, y1: number): number {
  let sum = 0, count = 0;
  for (let y = Math.max(0, y0); y < y1; y++) for (let x = Math.max(0, x0); x < x1; x++) { sum += values[y * w + x]; count++; }
  return count ? sum / count : 0;
}

/**
 * A watermark from a web generator: a small, high-contrast blob that sits wholly
 * inside one corner (touching neither the picture's edge nor the rest of the
 * scene), where the strip next to it along the same edges is much calmer.
 */
function findCornerMark(raw: Raw): boolean {
  const { width: w, height: h } = raw;
  const g = gradient(raw);
  const strong = Uint8Array.from(g, (v) => (v > 0.12 ? 1 : 0));
  const s = Math.max(8, Math.round(Math.min(w, h) * 0.14));
  /** Share of an s×s patch taken by blobs that touch none of its sides (the scene's lines run on; a stamp does not). */
  const compactDensity = (px: number, py: number) => {
    if (px < 0 || py < 0 || px + s > w || py + s > h) return 0;
    const seen = new Uint8Array(s * s);
    let compact = 0;
    for (let start = 0; start < s * s; start++) {
      if (seen[start] || !strong[(py + Math.floor(start / s)) * w + px + (start % s)]) continue;
      const stack = [start];
      seen[start] = 1;
      let size = 0, touches = false;
      while (stack.length) {
        const k = stack.pop()!;
        const x = k % s, y = (k - x) / s;
        size++;
        if (x === 0 || y === 0 || x === s - 1 || y === s - 1) touches = true;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= s || yy >= s) continue;
          const j = yy * s + xx;
          if (!seen[j] && strong[(py + yy) * w + px + xx]) { seen[j] = 1; stack.push(j); }
        }
      }
      if (!touches && size >= 4) compact += size;
    }
    return compact / (s * s);
  };
  for (const [cx, cy] of [[0, 0], [w - s, 0], [0, h - s], [w - s, h - s]] as [number, number][]) {
    const density = compactDensity(cx, cy);
    if (density < 0.03) continue;
    // Unlike its neighbours along both edges (a starry sky or rain has blobs everywhere).
    const stepX = cx === 0 ? s : -s;
    const stepY = cy === 0 ? s : -s;
    const around = Math.max(compactDensity(cx + stepX, cy), compactDensity(cx + 2 * stepX, cy), compactDensity(cx, cy + stepY), compactDensity(cx, cy + 2 * stepY));
    if (density >= 3 * around + 0.01) return true;
  }
  return false;
}

/**
 * What a picture is like (§4.4): size and weight; for pictures with transparency the
 * ink/subject coverage; for the first-screen picture how much of the upper-left 2/3
 * (the text area) is taken and whether mirroring would help; and a likely corner
 * watermark.
 */
export async function checkPicture(buf: Buffer, slot: PictureSlot): Promise<PictureCheck> {
  const meta = await open(buf).metadata();
  const width = meta.autoOrient?.width ?? meta.width ?? 0;
  const height = meta.autoOrient?.height ?? meta.height ?? 0;
  const check: PictureCheck = { width, height, bytes: buf.length, warnings: [] };
  const raw = await toRaw(buf, 256);
  const { data, width: w, height: h } = raw;
  const n = w * h;
  let transparent = 0;
  for (let i = 0; i < n; i++) if (data[i * 4 + 3] < 250) transparent++;
  const hasAlpha = transparent > n * 0.01;
  if (hasAlpha) {
    const { data: a } = await open(buf).rotate().ensureAlpha().extractChannel(3).resize(64, 64, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
    check.coverage = Math.round((a.reduce((s, v) => s + v, 0) / (a.length * 255)) * 1000) / 1000;
  }
  if (slot === 'landscape') {
    const values = new Float32Array(n);
    if (hasAlpha) {
      for (let i = 0; i < n; i++) values[i] = data[i * 4 + 3] > 64 ? 1 : 0;
    } else {
      const g = gradient(raw);
      for (let i = 0; i < n; i++) values[i] = g[i] > 0.06 ? 1 : 0;
    }
    const left = regionMean(values, w, 0, 0, Math.round((w * 2) / 3), Math.round((h * 2) / 3));
    const right = regionMean(values, w, Math.round(w / 3), 0, w, Math.round((h * 2) / 3));
    check.topLeftCoverage = Math.round(left * 1000) / 1000;
    const busy = hasAlpha ? 0.12 : 0.2;
    check.mirrorHelps = left > busy && right < left * 0.6;
    if (left > busy) {
      check.warnings.push(check.mirrorHelps
        ? `the text area (upper-left) is ${Math.round(left * 100)} % taken; mirroring left–right would clear it (not when the picture has text or faces)`
        : `the text area (upper-left) is ${Math.round(left * 100)} % taken; the heading may be hard to read`);
    }
    if (buf.length > LANDSCAPE_MAX_BYTES) check.warnings.push(`${Math.round(buf.length / 1024)} KB (keep under 400 KB)`);
  }
  if (slot === 'landscape' || slot === 'any') {
    const flat = hasAlpha ? await toRaw(await open(buf).rotate().flatten({ background: '#ffffff' }).png().toBuffer(), 256) : raw;
    check.cornerMark = findCornerMark(flat);
    if (check.cornerMark) check.warnings.push('a small mark in a corner, likely a watermark; crop it or use another picture');
  }
  if (slot === 'character') {
    if (width !== height) check.warnings.push(`not square (${width}×${height})`);
    if (check.coverage !== undefined && check.coverage < 0.03) check.warnings.push('almost empty');
  }
  if (slot === 'character' || slot === 'icon') {
    if (!hasAlpha) check.warnings.push('no transparency: the background would show as a box');
  }
  return check;
}

// ---------------------------------------------------------------------------
// Pictures the board's AI draws itself, and photo treatments
// (docs/specs/theme-pictures.md §4-B, §4-C, 2026-12-10)
// ---------------------------------------------------------------------------

/** The size an AI-drawn SVG is rendered at, by what it is for. */
const SVG_TARGET: Record<'landscape-photo' | 'landscape-mask' | 'chat-photo' | 'character' | 'boat' | 'mark' | 'runner-sheet', [number, number]> = {
  'landscape-photo': [2400, 1350],
  'landscape-mask': [2400, 1350],
  'chat-photo': [1920, 1080],
  character: [1024, 1024],
  boat: [1024, 1024],
  mark: [1024, 1024],
  'runner-sheet': [1080, 720],
};
export const SVG_MAX_BYTES = 200 * 1024;

/**
 * Whether an SVG the AI wrote is safe to render: nothing outside the document is reached
 * (no <image>, no href/src/url() other than "#…", no @import, no entities or doctype),
 * nothing runs (<script>, on…= handlers, <foreignObject>). Returns the reason it is not.
 */
export function svgProblem(svg: string): string | null {
  if (typeof svg !== 'string' || !svg.trim()) return 'empty SVG';
  if (Buffer.byteLength(svg, 'utf8') > SVG_MAX_BYTES) return `the SVG is larger than ${SVG_MAX_BYTES / 1024} KB`;
  const text = svg.replace(/<!--[\s\S]*?-->/g, '');
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) return 'no DOCTYPE or ENTITY';
  if (!/^\s*(<\?xml[^>]*\?>\s*)?<svg[\s>]/i.test(text)) return 'it must start with <svg>';
  if (/<\?xml-stylesheet/i.test(text)) return 'no stylesheets from outside';
  if (/<\s*(script|foreignObject|image|iframe|object|embed|audio|video|feImage)\b/i.test(text)) return 'no <script>, <foreignObject>, <image>, <feImage> or embedded content; draw with shapes and paths';
  if (/\son[a-z]+\s*=/i.test(text)) return 'no event attributes';
  if (/@import/i.test(text)) return 'no @import';
  for (const match of text.matchAll(/\b(?:xlink:href|href|src)\s*=\s*(["'])(.*?)\1/gi)) {
    if (!match[2].trim().startsWith('#')) return 'links may only point inside the SVG (href="#id")';
  }
  for (const match of text.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gi)) {
    if (!match[2].trim().startsWith('#')) return 'url() may only point inside the SVG (url(#id))';
  }
  if (!/viewBox\s*=\s*["'][^"']+["']/i.test(text)) return 'give the <svg> a viewBox';
  return null;
}

/**
 * An AI-drawn SVG as a PNG of the size its slot needs. The root's width and height are
 * replaced by the target size, so the renderer never starts from a huge canvas.
 */
export async function renderModelSvg(svg: string, as: keyof typeof SVG_TARGET): Promise<Buffer> {
  const problem = svgProblem(svg);
  if (problem) fail(`SVG refused: ${problem}`);
  const [width, height] = SVG_TARGET[as] ?? fail(`unknown picture use "${as}"`);
  // A wide picture fills its frame (never black bands); a figure keeps its shape on clear ground.
  const wide = as === 'landscape-photo' || as === 'landscape-mask' || as === 'chat-photo';
  const sized = svg.replace(/<svg\b([^>]*)>/i, (_tag, attrs: string) => {
    let rest = attrs.replace(/\s(width|height)\s*=\s*(["']).*?\2/gi, '');
    if (wide) rest = rest.replace(/\spreserveAspectRatio\s*=\s*(["']).*?\1/gi, '') + ' preserveAspectRatio="xMidYMid slice"';
    return `<svg${rest} width="${width}" height="${height}">`;
  });
  try {
    return await sharp(Buffer.from(sized, 'utf8'), { limitInputPixels: MAX_INPUT_PIXELS })
      .timeout({ seconds: 20 })
      .resize(width, height, { fit: wide ? 'cover' : 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .ensureAlpha().png().toBuffer();
  } catch {
    return fail('the SVG could not be drawn; check that it is well-formed');
  }
}

export const PHOTO_TREATMENTS = ['duotone', 'poster', 'paper', 'ink', 'soft'] as const;
export type PhotoTreatment = (typeof PHOTO_TREATMENTS)[number];
export type TreatColours = { ink: string; ground: string; primary: string; accent: string };

const rgbOf = (hex: string): [number, number, number] => {
  const value = /^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1] ?? '808080';
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
};

/** Lightness 0–1 of each pixel mapped between two colours (dark → `dark`, light → `light`). */
async function mapTwoColours(src: Buffer, dark: string, light: string, curve: (l: number) => number): Promise<Buffer> {
  const { data, info } = await open(src).rotate().resize(2400, 2400, { fit: 'inside', withoutEnlargement: true }).greyscale().normalise().raw().toBuffer({ resolveWithObject: true });
  const a = rgbOf(dark), b = rgbOf(light);
  const out = Buffer.alloc(info.width * info.height * 3);
  for (let i = 0, j = 0; i < data.length; i += info.channels, j += 3) {
    const l = curve(data[i] / 255);
    out[j] = Math.round(a[0] + (b[0] - a[0]) * l);
    out[j + 1] = Math.round(a[1] + (b[1] - a[1]) * l);
    out[j + 2] = Math.round(a[2] + (b[2] - a[2]) * l);
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 3 } }).png().toBuffer();
}

/** Fine grain for a paper feel: random light and dark specks, mostly transparent. */
async function grain(width: number, height: number, strength = 22): Promise<Buffer> {
  const data = Buffer.alloc(width * height * 4);
  let seed = 12345;
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const v = seed % 256;
    data[i] = data[i + 1] = data[i + 2] = v > 127 ? 255 : 0;
    data[i + 3] = Math.round((Math.abs(v - 127) / 128) * strength);
  }
  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/**
 * A photo made to read as a picture in the theme's colours, for when no picture service can
 * redraw it: duotone (ink to ground), poster (few flat colours), paper (soft colours on grain),
 * ink (ink lines and masses on the ground), soft (blurred, for the chat backdrop).
 */
export async function treatPhoto(src: Buffer, treat: PhotoTreatment, colours: TreatColours): Promise<Buffer> {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  switch (treat) {
    case 'duotone':
      return mapTwoColours(src, colours.ink, colours.ground, (l) => clamp(l * 1.05));
    case 'ink':
      return mapTwoColours(src, colours.ink, colours.ground, (l) => clamp((l - 0.28) / 0.42));
    case 'poster': {
      const base = await open(src).rotate().resize(2400, 2400, { fit: 'inside', withoutEnlargement: true }).median(5).modulate({ saturation: 1.15 }).removeAlpha().png({ palette: true, colors: 7, dither: 0 }).toBuffer();
      return sharp(base).removeAlpha().png().toBuffer();
    }
    case 'paper': {
      // Painted on paper: detail melted into soft patches (small median at a third of the size, then
      // back up), paler colours, a wash of the ground colour and a visible grain.
      const sized = await open(src).rotate().resize(2400, 2400, { fit: 'inside', withoutEnlargement: true }).removeAlpha().png().toBuffer();
      const { width = 1, height = 1 } = await sharp(sized).metadata();
      const small = await sharp(sized).resize(Math.max(1, Math.round(width / 3)), Math.max(1, Math.round(height / 3))).median(5).png().toBuffer();
      const painted = await sharp(small).resize(width, height, { kernel: 'cubic' }).blur(1.2).modulate({ saturation: 0.62, brightness: 1.1 }).png().toBuffer();
      const [r, g, b] = rgbOf(colours.ground);
      const wash = await sharp({ create: { width, height, channels: 4, background: { r, g, b, alpha: 0.3 } } }).png().toBuffer();
      return sharp(painted).composite([{ input: wash }, { input: await grain(width, height, 40), blend: 'overlay' }]).removeAlpha().png().toBuffer();
    }
    case 'soft': {
      const flat = await open(src).rotate().resize(1920, 1920, { fit: 'inside', withoutEnlargement: true }).removeAlpha().blur(18).modulate({ saturation: 0.8 }).png().toBuffer();
      const { width = 1, height = 1 } = await sharp(flat).metadata();
      const [r, g, b] = rgbOf(colours.ground);
      const wash = await sharp({ create: { width, height, channels: 4, background: { r, g, b, alpha: 0.3 } } }).png().toBuffer();
      return sharp(flat).composite([{ input: wash }]).removeAlpha().png().toBuffer();
    }
    default:
      return fail(`unknown treatment "${String(treat)}"`);
  }
}
