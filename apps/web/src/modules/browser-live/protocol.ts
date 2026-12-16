import { getStoredAuthToken } from '@/shared/authToken';
import { LOCAL_COMPUTER_ID } from '@/shared/naruComputer';

/**
 * naru (M13, docs/specs/browser-login.md §6.5, §6.6): the desktop side of the
 * `/browser-live` protocol (server/modules/browser-live/browser-live.protocol.ts
 * documents every message). Pure helpers so the viewer's input rules are tested.
 */

export type Viewport = { width: number; height: number };
export type ClipRect = { x: number; y: number; w: number; h: number };
export type LiveTabInfo = { id: string; title: string; url: string; active?: boolean };
export type ControlState = { holder: 'user' | 'agent' | 'none'; by: string | null };
export type HandoffStatus = 'waiting' | 'user' | 'done' | 'failed' | 'expired' | 'cancelled';
/** Which browser of that computer: Aside, or naru's own Chrome. */
export type LiveBrowser = 'aside' | 'chrome';

export const browserName = (browser: string | null | undefined) => (browser === 'chrome' ? 'Chrome' : 'Aside');

export type ServerMessage =
  | { type: 'ready'; viewport: Viewport | null; dpr: number; tabs: LiveTabInfo[]; tab: LiveTabInfo; control: ControlState; you: string; handoff: { id: string; status: HandoffStatus; site: string; whyText: string } | null; machine: string; browser: string; fit?: boolean }
  | { type: 'tab'; id: string; url: string; title: string; viewport: Viewport | null; dpr: number }
  /** (M17 §16) The session's tabs changed while its side view is open. */
  | { type: 'tabs'; tabs: LiveTabInfo[] }
  | { type: 'control'; holder: ControlState['holder']; by: string | null }
  | { type: 'clip'; clip: ClipRect | null; gen: number }
  | { type: 'handoff'; id: string; status: HandoffStatus }
  | { type: 'cursor'; cursor: string }
  | { type: 'error'; code: string; message: string };

export const MOD_ALT = 1;
export const MOD_CTRL = 2;
export const MOD_META = 4;
export const MOD_SHIFT = 8;
export const FRAME_HEADER_BYTES = 8;
export const WHEEL_COALESCE_MS = 40;
export const MAX_WHEEL = 5000;

/** `/browser-live` on this computer, or `/c/<id>/browser-live` through the hub. Only the browser goes in the query. */
export function browserLiveUrl(computerId: string | null | undefined, location: Pick<Location, 'protocol' | 'host'> = window.location, browser: LiveBrowser = 'aside'): string | null {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const prefix = computerId && computerId !== LOCAL_COMPUTER_ID ? `/c/${encodeURIComponent(computerId)}` : '';
  const base = `${protocol}//${location.host}${prefix}/browser-live?browser=${browser === 'chrome' ? 'chrome' : 'aside'}`;
  const token = getStoredAuthToken();
  if (!token) return null;
  return `${base}&token=${encodeURIComponent(token)}`;
}

/** Splits a binary frame into its 8-byte header and the JPEG behind it. */
export function parseFrame(data: ArrayBuffer): { frameNumber: number; clipped: boolean; clipGen: number; jpeg: ArrayBuffer } | null {
  if (data.byteLength <= FRAME_HEADER_BYTES) return null;
  const view = new DataView(data);
  const bytes = new Uint8Array(data, 0, FRAME_HEADER_BYTES);
  return { frameNumber: view.getUint32(0, false), clipped: (bytes[4] & 1) === 1, clipGen: bytes[5], jpeg: data.slice(FRAME_HEADER_BYTES) };
}

/**
 * A point on the shown image → CSS pixels of the page (Steel's mapping), plus the
 * clip's origin when the image is a zoomed region. Clamped inside the page.
 * The page's own size (the clip, else the viewport) sets the scale, because a frame
 * fitted to this viewer (`fit`) has fewer pixels than viewport × dpr. Without either,
 * image pixels ÷ dpr as before.
 */
export function mapToPage(input: {
  offsetX: number;
  offsetY: number;
  shownWidth: number;
  shownHeight: number;
  naturalWidth: number;
  naturalHeight: number;
  dpr: number;
  clip: ClipRect | null;
  viewport: Viewport | null;
}): { x: number; y: number } {
  const dpr = input.dpr > 0 ? input.dpr : 1;
  const area = input.clip ? { width: input.clip.w, height: input.clip.h } : input.viewport;
  const scaleX = input.shownWidth > 0 ? (area ? area.width : input.naturalWidth / dpr) / input.shownWidth : 1 / dpr;
  const scaleY = input.shownHeight > 0 ? (area ? area.height : input.naturalHeight / dpr) / input.shownHeight : 1 / dpr;
  const originX = input.clip?.x ?? 0;
  const originY = input.clip?.y ?? 0;
  let x = originX + input.offsetX * scaleX;
  let y = originY + input.offsetY * scaleY;
  const maxX = input.viewport ? input.viewport.width - 1 : x;
  const maxY = input.viewport ? input.viewport.height - 1 : y;
  x = Math.min(Math.max(0, x), Math.max(0, maxX));
  y = Math.min(Math.max(0, y), Math.max(0, maxY));
  return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
}

/** Wheel deltas in pixels whatever unit the device reported (line ≈ 16 px, page = the page height). */
export function wheelPixels(event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode'>, pageHeight: number): { dx: number; dy: number } {
  const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? Math.max(1, pageHeight) : 1;
  return { dx: event.deltaX * factor, dy: event.deltaY * factor };
}

const clampWheel = (value: number) => Math.max(-MAX_WHEEL, Math.min(MAX_WHEEL, Math.round(value)));

/** Adds wheel events up for 40 ms and sends one `wheel` (#1572's coalescing). */
export class WheelCoalescer {
  private dx = 0;
  private dy = 0;
  private point: { x: number; y: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly send: (message: { type: 'wheel'; x: number; y: number; dx: number; dy: number }) => void,
    private readonly schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = setTimeout,
  ) {}

  add(point: { x: number; y: number }, delta: { dx: number; dy: number }): void {
    this.point = point;
    this.dx += delta.dx;
    this.dy += delta.dy;
    if (!this.timer) this.timer = this.schedule(() => this.flush(), WHEEL_COALESCE_MS);
  }

  flush(): void {
    this.timer = null;
    if (!this.point || (this.dx === 0 && this.dy === 0)) return;
    this.send({ type: 'wheel', x: this.point.x, y: this.point.y, dx: clampWheel(this.dx), dy: clampWheel(this.dy) });
    this.dx = 0;
    this.dy = 0;
  }
}

export function modsOf(event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>): number {
  return (event.altKey ? MOD_ALT : 0) | (event.ctrlKey ? MOD_CTRL : 0) | (event.metaKey ? MOD_META : 0) | (event.shiftKey ? MOD_SHIFT : 0);
}

const NAMED_KEYS = new Set([
  'Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
]);

export type KeyDecision =
  | { kind: 'key'; message: { type: 'key'; key: string; mods: number } }
  /** Ctrl/Cmd+V: let the browser fire `paste` on the hidden input; its text goes as `paste`. */
  | { kind: 'paste' }
  /** A character: the hidden input receives it and `input` / `compositionend` sends it as `text`. */
  | { kind: 'text' }
  | { kind: 'ignore' };

/**
 * What a keydown in the hidden input becomes. Never anything while an IME is
 * composing (Korean): the keydown is `Process` / keyCode 229 and the finished
 * syllable arrives on `compositionend` instead.
 */
export function decideKey(event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'isComposing' | 'keyCode'>): KeyDecision {
  if (event.isComposing || event.key === 'Process' || event.keyCode === 229) return { kind: 'ignore' };
  if (event.key === 'Unidentified' || event.key === 'Dead') return { kind: 'ignore' };
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'OS', 'Fn', 'HangulMode', 'HanjaMode', 'Hangul', 'Hanja'].includes(event.key)) return { kind: 'ignore' };
  const shortcut = event.ctrlKey || event.metaKey;
  if (shortcut && !event.altKey && event.key.toLowerCase() === 'v') return { kind: 'paste' };
  const mods = modsOf(event);
  if (NAMED_KEYS.has(event.key)) return { kind: 'key', message: { type: 'key', key: event.key, mods } };
  if ([...event.key].length === 1) {
    // A plain, Shift-ed or Option-ed character types itself (the input event has the
    // real character); with Ctrl/Cmd it is a shortcut for the page.
    if (shortcut) return { kind: 'key', message: { type: 'key', key: event.key, mods } };
    return { kind: 'text' };
  }
  return { kind: 'ignore' };
}

/** Which control line to show (spec §7); the viewer translates the key. */
export function controlLabel(control: ControlState | null, you: string | null): { key: 'mine' | 'watching' | 'agent' | 'other'; text: string; mine: boolean } {
  if (!control || control.holder === 'none') return { key: 'watching', text: 'Viewing only', mine: false };
  if (control.holder === 'agent') return { key: 'agent', text: 'Viewing only — Claude is working', mine: false };
  if (control.by && control.by === you) return { key: 'mine', text: 'You are in control', mine: true };
  return { key: 'other', text: 'Open on another device — viewing only here', mine: false };
}
