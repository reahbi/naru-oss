/**
 * naru (M13, docs/specs/browser-login.md §6.5): the `/browser-live` WebSocket
 * protocol, shared by the desktop viewer and naru-android.
 *
 * Connect: `ws(s)://<host>/browser-live?browser=aside&token=<jwt>` (through the
 * hub: `/c/<computerId>/browser-live?...`). The query names only the browser —
 * tab URLs and handoff details travel in the first message, because connection
 * URLs are logged.
 *
 * Client → server (JSON text frames):
 *   {type:'open', tab?: string, handoff?: string, session?: string, quality?: 20..80, side?: boolean}   first message
 *     side: opened from the side view (M17, side-view.md §5.1) — on a tab the session opened, a person may
 *     take it while Claude works; Claude's next browser call waits until they let go
 *   {type:'take', soft?: true} | {type:'cede'}       soft: a tab the person opened in the side view — Claude does not wait for it
 *   {type:'click', x, y, button?: 'left'|'right'|'middle', clickCount?: 1..3}           CSS px of the page viewport
 *   {type:'wheel', x, y, dx, dy}                                                          |dx|,|dy| ≤ 5000
 *   {type:'text', text}                                                                   1..2000 chars, typed (keydown per char)
 *   {type:'key', key, code?, mods?}                                                       key ≤ 32 chars, mods bits Alt 1 · Ctrl 2 · Meta 4 · Shift 8
 *   {type:'paste', text}                                                                  1..2000 chars, inserted at once
 *   {type:'clip', x, y, w, h} | {type:'clip', clip: null}                                 zoomed region (CSS px) or back to the whole page
 *   {type:'switchTab', id}
 *   {type:'move', x, y}                                                                   (M17) the holder's pointer: hover the page, answer with its cursor
 *   {type:'resize', width, height}                                                        (M17) the side view's size, for a naru Chrome tab the person opened (360–1920 × 300–1600)
 *   {type:'fit', w, h}                                                                    (M17) the size this viewer shows the page at, in device pixels (64–8192):
 *     polled whole frames are shrunk to fit inside it. A viewer that never sends it gets frames as captured
 *   {type:'done'} | {type:'fail'}                                                         finish the handoff this viewer opened
 *
 * Server → client:
 *   JSON {type:'ready', viewport:{width,height}, dpr, tabs:[{id,title,url,active}], tab:{id,url,title},
 *         control:{holder,by}, you, handoff:{id,status,site}|null, machine, browser, fit?: true}
 *     fit: (M17) this server takes `fit` — older servers refuse it as a bad message, so send it only then
 *   JSON {type:'tab', id, url, title, viewport, dpr}           the page navigated or the tab changed
 *   JSON {type:'control', holder:'user'|'agent'|'none', by: viewerId|null}
 *   JSON {type:'clip', clip:{x,y,w,h}|null, gen}               a clip request was applied; later frames carry `gen`
 *   JSON {type:'handoff', id, status}                          the handoff this viewer opened changed
 *   JSON {type:'cursor', cursor}                               (M17) the page's cursor under the holder's pointer (a CSS cursor name)
 *   JSON {type:'error', code, message}                         message is Korean, for the screen
 *   Binary frame = 8-byte header + one JPEG image:
 *     bytes 0-3  frame number, uint32 big-endian, per viewer, starts at 1 (gaps = frames dropped for a slow link)
 *     byte  4    flags: bit 0 set = the image is the clip region, not the whole viewport
 *     byte  5    clip generation (the `gen` of the `clip` message it belongs to, mod 256; 0 = whole page)
 *     bytes 6-7  reserved, 0
 *   The image is device pixels (viewport × dpr, or clip × dpr) — smaller after a `fit` — so map a tap back
 *   with the page sizes, not the image's: cssX = clipX + offsetX × (clipW or viewport.width) / shownWidth.
 */

export const FRAME_HEADER_BYTES = 8;
export const MAX_TEXT_CHARS = 2000;
export const MAX_KEY_CHARS = 32;
export const MAX_WHEEL_DELTA = 5000;
export const MAX_MESSAGE_BYTES = 16 * 1024;
export const MIN_CLIP_SIZE = 16;
export const DEFAULT_QUALITY = 50;

export const MOD_ALT = 1;
export const MOD_CTRL = 2;
export const MOD_META = 4;
export const MOD_SHIFT = 8;

export type Viewport = { width: number; height: number };
export type ClipRect = { x: number; y: number; w: number; h: number };

export type OpenMessage = { type: 'open'; tab: string | null; handoff: string | null; session: string | null; quality: number; side: boolean };
export type ClientInput =
  | { type: 'click'; x: number; y: number; button: 'left' | 'right' | 'middle'; clickCount: number }
  | { type: 'wheel'; x: number; y: number; dx: number; dy: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string; mods: number }
  | { type: 'paste'; text: string };
export type ClientMessage =
  | OpenMessage
  | ClientInput
  | { type: 'take'; soft?: boolean }
  | { type: 'cede' }
  | { type: 'clip'; clip: ClipRect | null }
  | { type: 'switchTab'; id: string }
  | { type: 'move'; x: number; y: number }
  | { type: 'resize'; width: number; height: number }
  | { type: 'fit'; w: number; h: number }
  | { type: 'done' }
  | { type: 'fail' };

export type ParseResult = { ok: true; message: ClientMessage } | { ok: false; code: 'bad_message'; reason: string };

const INPUT_TYPES = new Set(['click', 'wheel', 'text', 'key', 'paste']);
export const isInput = (message: ClientMessage): message is ClientInput => INPUT_TYPES.has(message.type);

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const bad = (reason: string): ParseResult => ({ ok: false, code: 'bad_message', reason });
const ID_RE = /^[A-Za-z0-9:_-]{1,64}$/;
// A named key (Enter, ArrowLeft, F5, PageDown …) or one character.
const KEY_NAME_RE = /^[A-Za-z][A-Za-z0-9]{0,31}$/;

/** Ids and short strings in `open`: null when absent, undefined when malformed. */
function optionalString(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > max) return undefined;
  return value;
}

function inViewport(x: unknown, y: unknown, viewport: Viewport | null): boolean {
  if (!finite(x) || !finite(y)) return false;
  const maxX = viewport ? viewport.width : 10_000;
  const maxY = viewport ? viewport.height : 10_000;
  return x >= 0 && y >= 0 && x <= maxX && y <= maxY;
}

function textValue(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  // Count characters, not UTF-16 units, so 2000 Korean syllables or emoji fit the same.
  return [...value].length <= MAX_TEXT_CHARS ? value : null;
}

/**
 * The allow-list check every client frame passes before anything acts on it
 * (Skyvern-style): known kinds only, coordinates inside the viewport, bounded
 * strings, modifier bits 0–15, wheel deltas ±5000. Unknown fields are dropped.
 */
export function parseClientMessage(raw: unknown, viewport: Viewport | null): ParseResult {
  let text: string;
  if (typeof raw === 'string') text = raw;
  else if (Buffer.isBuffer(raw)) text = raw.toString('utf8');
  else if (Array.isArray(raw)) text = Buffer.concat(raw as Buffer[]).toString('utf8');
  else if (raw instanceof ArrayBuffer) text = Buffer.from(raw).toString('utf8');
  else return bad('not text');
  if (Buffer.byteLength(text) > MAX_MESSAGE_BYTES) return bad('too large');
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return bad('not an object');
    data = parsed as Record<string, unknown>;
  } catch {
    return bad('not JSON');
  }

  switch (data.type) {
    case 'open': {
      const tab = optionalString(data.tab, 2000);
      const handoff = optionalString(data.handoff, 64);
      const session = optionalString(data.session, 128);
      if (tab === undefined || handoff === undefined || session === undefined) return bad('open fields');
      if (handoff && !ID_RE.test(handoff)) return bad('handoff id');
      let quality = DEFAULT_QUALITY;
      if (data.quality !== undefined) {
        if (!finite(data.quality)) return bad('quality');
        quality = Math.min(80, Math.max(20, Math.round(data.quality)));
      }
      return { ok: true, message: { type: 'open', tab, handoff, session, quality, side: data.side === true } };
    }
    case 'take':
      // soft (M17): the side view drives a tab the person opened themselves; Claude does not wait for it.
      return { ok: true, message: data.soft === true ? { type: 'take', soft: true } : { type: 'take' } };
    case 'cede':
    case 'done':
    case 'fail':
      return { ok: true, message: { type: data.type } };
    case 'click': {
      if (!inViewport(data.x, data.y, viewport)) return bad('click position');
      const button = data.button === undefined ? 'left' : data.button;
      if (button !== 'left' && button !== 'right' && button !== 'middle') return bad('button');
      const clickCount = data.clickCount === undefined ? 1 : data.clickCount;
      if (!Number.isInteger(clickCount) || (clickCount as number) < 1 || (clickCount as number) > 3) return bad('clickCount');
      return { ok: true, message: { type: 'click', x: data.x as number, y: data.y as number, button, clickCount: clickCount as number } };
    }
    case 'wheel': {
      if (!inViewport(data.x, data.y, viewport)) return bad('wheel position');
      if (!finite(data.dx) || !finite(data.dy) || Math.abs(data.dx) > MAX_WHEEL_DELTA || Math.abs(data.dy) > MAX_WHEEL_DELTA) return bad('wheel delta');
      return { ok: true, message: { type: 'wheel', x: data.x as number, y: data.y as number, dx: data.dx, dy: data.dy } };
    }
    case 'text':
    case 'paste': {
      const value = textValue(data.text);
      if (value === null) return bad('text');
      return { ok: true, message: { type: data.type, text: value } };
    }
    case 'key': {
      if (typeof data.key !== 'string' || data.key.length === 0 || data.key.length > MAX_KEY_CHARS) return bad('key');
      const single = [...data.key].length === 1;
      if (!single && !KEY_NAME_RE.test(data.key)) return bad('key name');
      const mods = data.mods === undefined ? 0 : data.mods;
      if (!Number.isInteger(mods) || (mods as number) < 0 || (mods as number) > 15) return bad('mods');
      return { ok: true, message: { type: 'key', key: data.key, mods: mods as number } };
    }
    case 'clip': {
      if (data.clip === null || (data.clip === undefined && data.x === undefined)) return { ok: true, message: { type: 'clip', clip: null } };
      const source = (data.clip && typeof data.clip === 'object' ? data.clip : data) as Record<string, unknown>;
      const { x, y, w, h } = source;
      if (!finite(x) || !finite(y) || !finite(w) || !finite(h)) return bad('clip');
      if (x < 0 || y < 0 || w < MIN_CLIP_SIZE || h < MIN_CLIP_SIZE) return bad('clip size');
      if (viewport && (x + w > viewport.width + 0.5 || y + h > viewport.height + 0.5)) return bad('clip outside');
      return { ok: true, message: { type: 'clip', clip: { x, y, w, h } } };
    }
    case 'move': {
      if (!inViewport(data.x, data.y, viewport)) return bad('move position');
      return { ok: true, message: { type: 'move', x: data.x as number, y: data.y as number } };
    }
    case 'resize': {
      if (!Number.isInteger(data.width) || !Number.isInteger(data.height)) return bad('resize');
      const width = data.width as number;
      const height = data.height as number;
      if (width < 360 || width > 1920 || height < 300 || height > 1600) return bad('resize size');
      return { ok: true, message: { type: 'resize', width, height } };
    }
    case 'fit': {
      if (!Number.isInteger(data.w) || !Number.isInteger(data.h)) return bad('fit');
      const w = data.w as number;
      const h = data.h as number;
      if (w < 64 || w > 8192 || h < 64 || h > 8192) return bad('fit size');
      return { ok: true, message: { type: 'fit', w, h } };
    }
    case 'switchTab': {
      if (typeof data.id !== 'string' || !ID_RE.test(data.id)) return bad('tab id');
      return { ok: true, message: { type: 'switchTab', id: data.id } };
    }
    default:
      return bad('unknown type');
  }
}

/** The 8-byte header in front of every JPEG (layout in the comment at the top). */
export function encodeFrame(frameNumber: number, jpeg: Buffer, clipGen: number | null): Buffer {
  const out = Buffer.allocUnsafe(FRAME_HEADER_BYTES + jpeg.length);
  out.writeUInt32BE(frameNumber >>> 0, 0);
  out[4] = clipGen === null ? 0 : 1;
  out[5] = clipGen === null ? 0 : clipGen & 0xff;
  out[6] = 0;
  out[7] = 0;
  jpeg.copy(out, FRAME_HEADER_BYTES);
  return out;
}

export function decodeFrameHeader(frame: Uint8Array): { frameNumber: number; clipped: boolean; clipGen: number } {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  return { frameNumber: view.getUint32(0, false), clipped: (frame[4] & 1) === 1, clipGen: frame[5] };
}

/**
 * A key chord in Playwright's `keyboard.press` form. Ctrl and Cmd both become the
 * target computer's own shortcut key ("ControlOrMeta" semantics): Cmd on a Mac,
 * Ctrl on Windows — so Ctrl+C from a Windows viewer copies on the Mac's browser
 * and Cmd+A from a Mac selects all on Windows. Shift and Alt are kept as sent.
 */
export function toPlaywrightChord(key: string, mods: number, targetPlatform: NodeJS.Platform): string {
  const parts: string[] = [];
  if (mods & (MOD_CTRL | MOD_META)) parts.push(targetPlatform === 'darwin' ? 'Meta' : 'Control');
  if (mods & MOD_ALT) parts.push('Alt');
  // '+' is Playwright's chord separator, so it goes as the key it lives on.
  if (mods & MOD_SHIFT || key === '+') parts.push('Shift');
  const name = key === ' ' ? 'Space' : key === '+' ? 'Equal' : key;
  parts.push(name.length === 1 && parts.length > 0 ? name.toLowerCase() : name);
  return parts.join('+');
}

/** What the server log may say about one viewer's input: kinds and counts only, never values. */
export function describeInputCounts(counts: Map<string, number>): string {
  return [...counts.entries()].map(([kind, count]) => `${kind}×${count}`).join(', ') || 'no input';
}
