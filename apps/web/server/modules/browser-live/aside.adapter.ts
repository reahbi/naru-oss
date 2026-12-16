import crypto from 'node:crypto';

import { AsideDropbox, IN_PARTS, PART_CHARS, partCode, payloadHelper, POSTED, PRINTED } from './aside-payload.js';
import { AsideError, AsideMcpClient, LIVE_CALL_TIMEOUT_MS } from './aside-mcp.client.js';
import { toPlaywrightChord, type ClientInput, type ClipRect, type Viewport } from './browser-live.protocol.js';

/**
 * naru (M13, docs/specs/browser-login.md §6.2): the Aside side of the live view.
 * Aside has no CDP, so the picture is a run of screenshots taken through the
 * public `repl` tool, and input is Playwright `mouse` / `keyboard` calls on the
 * attached tab. Each capture or input batch is one REPL call; the tab is looked
 * up (or attached again) on every call, so a REPL that Aside dropped after 30
 * idle minutes costs nothing but a re-attach.
 *
 * Tabs are never closed here: the tabs are the user's (or Claude's) — `closeTab`
 * on them is not ours to call.
 */

export type BrowserTab = { id: string; title: string; url: string; active: boolean };
export type TabMeta = { url: string; title: string; viewport: Viewport | null; dpr: number };
export type Shot = { key: string; clip: ClipRect | null };
export type CaptureResult = { meta: TabMeta | null; images: Map<string, Buffer> };

/** A running push stream of whole-page frames (naru Chrome's screencast). */
export type FrameStream = {
  stop(): void;
  /** Input just went to the page: make sure a fresh frame follows even if the page did not repaint. */
  poke(): void;
};

export type StreamHandlers = {
  onFrame(jpeg: Buffer): void;
  onMeta(meta: TabMeta): void;
  /** The stream stopped by itself (tab closed, browser gone). */
  onEnd(error: unknown): void;
};

export interface BrowserAdapter {
  readonly browser: 'aside' | 'chrome';
  /**
   * False when the browser cannot capture a region in place. Aside's `page.screenshot({clip})`
   * keeps the size but ignores x/y (measured 2026-11-14 on the phone: (432,74) and (0,0) gave the
   * same bytes), so a zoomed region would not match where taps land. Such a tab answers every
   * `clip` request with `{clip:null}` and keeps sending whole frames.
   */
  readonly supportsClip?: boolean;
  listTabs(): Promise<BrowserTab[]>;
  capture(tabId: string, shots: Shot[], quality: number, withMeta: boolean): Promise<CaptureResult>;
  input(tabId: string, events: ClientInput[]): Promise<void>;
  /**
   * Optional: opens `url` in a new tab and returns it. Used when a login request's tab
   * has closed (an Aside tab Claude opened closes with Claude's REPL): the same page in a
   * new tab shares the browser's cookies, so logging in there serves the task too.
   */
  openTab?(url: string): Promise<BrowserTab>;
  /** Optional (M17): move the pointer there (hover effects) and return the page's cursor at that point. */
  hover?(tabId: string, x: number, y: number): Promise<string>;
  /** Optional (M17): lay the page out at this size (naru Chrome tabs the person opened in the side view). */
  resize?(tabId: string, width: number, height: number): Promise<void>;
  /**
   * Optional: frames pushed by the browser instead of polled. A live tab with a
   * stream polls `capture` only for viewers that asked for a zoomed region.
   */
  stream?(tabId: string, quality: number, handlers: StreamHandlers): Promise<FrameStream>;
  close(): void;
}

export class TabGoneError extends Error {
  readonly code = 'tab_gone';
  constructor() {
    super('The tab is no longer open');
  }
}

/** A failure the viewer is told about by code (errorText in browser-live.service.ts). */
export class BrowserLiveError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'BrowserLiveError';
  }
}

/**
 * (M17) The cursor a page shows at a point: the element's own CSS cursor, or — where
 * that is `auto` — what a browser shows by default (pointer on links and buttons, a
 * text caret in fields and selectable text). Runs in the page.
 */
export const CURSOR_AT = `([x, y]) => {
  let el = document.elementFromPoint(x, y);
  if (!el) return 'default';
  const own = getComputedStyle(el).cursor;
  if (own && own !== 'auto') return own;
  for (let node = el; node; node = node.parentElement) {
    if (node.matches && node.matches('a[href], button, [role=button], summary, label, select, input[type=checkbox], input[type=radio], input[type=submit], input[type=button]')) return 'pointer';
    if (node.matches && node.matches('input, textarea, [contenteditable=""], [contenteditable="true"]')) return 'text';
  }
  return 'default';
}`;

const META_PREFIX = 'NARU_META:';
const ERROR_PREFIX = 'NARU_ERR:';
const OK_LINE = 'NARU_OK';

/** The shared head of every call: find the tab in this REPL or attach it. JSON literals keep the values inert. */
function withTab(tabId: string, body: string): string {
  return `await (async () => {
  try {
    const naruTabId = ${JSON.stringify(tabId)};
    let p = getTabByTargetId(naruTabId);
    if (!p) p = await attachBrowserTab(naruTabId);
    if (!p) { console.log(${JSON.stringify(ERROR_PREFIX)} + 'tab_gone'); return; }
${body}
  } catch (error) {
    const text = String((error && error.message) || error);
    console.log(${JSON.stringify(ERROR_PREFIX)} + (/target|closed|not found|no tab|detached/i.test(text) ? 'tab_gone' : 'failed'));
  }
})()`;
}

/** Splits REPL output into marker lines; Aside may add its own lines around ours. */
export function readMarkers(text: string): { meta: string | null; shots: Map<string, string>; posted: Map<string, number>; parts: Map<string, number>; error: string | null; ok: boolean } {
  const shots = new Map<string, string>();
  const posted = new Map<string, number>();
  const parts = new Map<string, number>();
  let meta: string | null = null;
  let error: string | null = null;
  let ok = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith(META_PREFIX)) meta = line.slice(META_PREFIX.length);
    else if (line.startsWith(PRINTED)) {
      const rest = line.slice(PRINTED.length);
      const colon = rest.indexOf(':');
      if (colon > 0) shots.set(rest.slice(0, colon), rest.slice(colon + 1));
    } else if (line.startsWith(POSTED) || line.startsWith(IN_PARTS)) {
      const [key, size] = line.slice(line.indexOf(':') + 1).split(':');
      (line.startsWith(POSTED) ? posted : parts).set(key, Number(size));
    } else if (line.startsWith(ERROR_PREFIX)) error = line.slice(ERROR_PREFIX.length);
    else if (line === OK_LINE) ok = true;
  }
  return { meta, shots, posted, parts, error, ok };
}

function readMeta(raw: string | null): TabMeta | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { url?: unknown; title?: unknown; w?: unknown; h?: unknown; dpr?: unknown };
    const width = Number(value.w);
    const height = Number(value.h);
    return {
      url: typeof value.url === 'string' ? value.url : '',
      title: typeof value.title === 'string' ? value.title : '',
      viewport: width > 0 && height > 0 ? { width, height } : null,
      dpr: Number(value.dpr) > 0 ? Number(value.dpr) : 1,
    };
  } catch {
    return null;
  }
}

function failure(code: string | null): Error {
  if (code === 'tab_gone') return new TabGoneError();
  return new AsideError('aside_failed', 'Aside could not do that on the tab');
}

export class AsideAdapter implements BrowserAdapter {
  readonly supportsClip = false;
  readonly browser = 'aside' as const;

  private readonly box = new AsideDropbox();
  /** Posting failed once on this connection: pieces from then on, without waiting for it each time. */
  private postFails = false;

  constructor(private readonly client: AsideMcpClient = new AsideMcpClient(), private readonly platform: NodeJS.Platform = process.platform) {}

  /**
   * Runs REPL code that hands payloads over with `naruSend(key, buffer)`; the payloads come back whole
   * or the call fails (a cut picture must never be shown as the page).
   */
  private async replWithPayloads(build: (helper: string, id: string) => string, title: string): Promise<{ markers: ReturnType<typeof readMarkers>; isError: boolean; payloads: Map<string, Buffer> }> {
    const id = crypto.randomUUID().slice(0, 8);
    const box = this.postFails ? null : await this.box.url();
    const result = await this.client.repl(build(payloadHelper(box), id), title, LIVE_CALL_TIMEOUT_MS);
    const markers = readMarkers(result.text);
    const payloads = new Map<string, Buffer>();
    for (const [key, base64] of markers.shots) payloads.set(key, Buffer.from(base64, 'base64'));
    for (const [key, size] of markers.posted) {
      const data = this.box.take(key);
      if (!data || data.length !== size) throw new AsideError('aside_failed', 'The picture from Aside did not arrive whole');
      payloads.set(key, data);
    }
    for (const [key, total] of markers.parts) {
      if (box && !this.postFails) {
        this.postFails = true;
        console.warn('[browser-live] Aside could not post a picture here; taking them in pieces');
      }
      let text = '';
      for (let from = 0; from < total; from += PART_CHARS) {
        const part = await this.client.repl(partCode(key, from, total), title, LIVE_CALL_TIMEOUT_MS);
        text += readMarkers(part.text).shots.get(key) ?? '';
      }
      if (text.length !== total) throw new AsideError('aside_failed', 'The picture from Aside did not arrive whole');
      payloads.set(key, Buffer.from(text, 'base64'));
    }
    return { markers, isError: result.isError, payloads };
  }

  async openTab(url: string): Promise<BrowserTab> {
    const result = await this.client.repl(`await (async () => {
  try {
    const opened = await openTab(${JSON.stringify(url)});
    const list = await listBrowserTabs();
    const hit = list.find((tab) => tab.url === opened.url()) || list.find((tab) => tab.active);
    console.log('NARU_OPENED:' + JSON.stringify(hit ? { id: hit.targetId, title: hit.title || '', url: hit.url || '', active: Boolean(hit.active) } : null));
  } catch (error) {
    console.log(${JSON.stringify(ERROR_PREFIX)} + 'failed');
  }
})()`, 'naru: reopen tab', LIVE_CALL_TIMEOUT_MS);
    const line = result.text.split('\n').map((part) => part.trim()).find((part) => part.startsWith('NARU_OPENED:'));
    const tab = line ? (JSON.parse(line.slice('NARU_OPENED:'.length)) as BrowserTab | null) : null;
    if (!tab?.id) throw new AsideError('aside_failed', 'Aside could not open the page again');
    return tab;
  }

  async hover(tabId: string, x: number, y: number): Promise<string> {
    const code = withTab(tabId, `
    await p.mouse.move(${Number(x)}, ${Number(y)});
    const c = await p.evaluate(${CURSOR_AT}, [${Number(x)}, ${Number(y)}]).catch(() => 'default');
    console.log('NARU_CURSOR:' + c);`);
    const result = await this.client.repl(code, 'naru: live hover', LIVE_CALL_TIMEOUT_MS);
    const markers = readMarkers(result.text);
    if (markers.error) throw failure(markers.error);
    const line = result.text.split('\n').map((part) => part.trim()).find((part) => part.startsWith('NARU_CURSOR:'));
    return line ? line.slice('NARU_CURSOR:'.length) : 'default';
  }

  async listTabs(): Promise<BrowserTab[]> {
    // Many tabs with long addresses pass Aside's output limit too.
    const { payloads } = await this.replWithPayloads((helper, id) => `await (async () => {
  ${helper}
  const list = await listBrowserTabs();
  await naruSend('tabs-${id}', Buffer.from(JSON.stringify(list.map((tab) => ({ id: tab.targetId, title: tab.title || '', url: tab.url || '', active: Boolean(tab.active) })))));
})()`, 'naru: list tabs');
    const listed = [...payloads.values()][0];
    if (!listed) throw new AsideError('aside_off', 'Aside did not list its tabs');
    try {
      const tabs = JSON.parse(listed.toString('utf8')) as BrowserTab[];
      return tabs.filter((tab) => typeof tab.id === 'string' && tab.id);
    } catch {
      throw new AsideError('aside_failed', 'Aside tab list unreadable');
    }
  }

  async capture(tabId: string, shots: Shot[], quality: number, withMeta: boolean): Promise<CaptureResult> {
    const plan = shots.map((shot) => ({
      key: shot.key,
      clip: shot.clip ? { x: shot.clip.x, y: shot.clip.y, width: shot.clip.w, height: shot.clip.h } : null,
    }));
    const body = (helper: string, id: string) => `
    ${helper}
    if (${withMeta ? 'true' : 'false'}) {
      const m = await p.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, title: document.title, url: location.href })).catch(() => null);
      console.log(${JSON.stringify(META_PREFIX)} + JSON.stringify(m || { url: p.url(), title: '' }));
    }
    for (const s of ${JSON.stringify(plan)}) {
      const b = await p.screenshot(s.clip ? { type: 'jpeg', quality: ${Math.round(quality)}, clip: s.clip } : { type: 'jpeg', quality: ${Math.round(quality)} });
      await naruSend(s.key + '-${id}', b);
    }`;
    const { markers, isError, payloads } = await this.replWithPayloads((helper, id) => withTab(tabId, body(helper, id)), 'naru: live view');
    if (markers.error) throw failure(markers.error);
    if (isError && payloads.size === 0) throw failure(null);
    // `<shot key>-<call id>` → the shot key.
    const images = new Map<string, Buffer>();
    for (const [key, data] of payloads) images.set(key.slice(0, key.lastIndexOf('-')), data);
    return { meta: readMeta(markers.meta), images };
  }

  async input(tabId: string, events: ClientInput[]): Promise<void> {
    if (events.length === 0) return;
    const plan = events.map((event) => (event.type === 'key'
      ? { type: 'key', chord: toPlaywrightChord(event.key, event.mods, this.platform) }
      : event));
    const body = `
    for (const ev of ${JSON.stringify(plan)}) {
      if (ev.type === 'click') {
        await p.mouse.click(ev.x, ev.y, { button: ev.button, clickCount: ev.clickCount });
        // When the Aside window is not in front, a click can land on a field without leaving the
        // caret there, and the text sent next is lost (seen 2026-11-14). Focus the field by hand.
        await p.evaluate(([x, y]) => {
          const el = document.elementFromPoint(x, y);
          const field = el && el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
          if (field && document.activeElement !== field && typeof field.focus === 'function') field.focus();
        }, [ev.x, ev.y]).catch(() => {});
      }
      else if (ev.type === 'wheel') { await p.mouse.move(ev.x, ev.y); await p.mouse.wheel(ev.dx, ev.dy); }
      else if (ev.type === 'text') await p.keyboard.type(ev.text);
      else if (ev.type === 'paste') { if (typeof p.keyboard.insertText === 'function') await p.keyboard.insertText(ev.text); else await p.keyboard.type(ev.text); }
      else if (ev.type === 'key') await p.keyboard.press(ev.chord);
    }
    console.log(${JSON.stringify(OK_LINE)});`;
    const result = await this.client.repl(withTab(tabId, body), 'naru: live input', LIVE_CALL_TIMEOUT_MS);
    const markers = readMarkers(result.text);
    if (markers.error) throw failure(markers.error);
    if (!markers.ok) throw failure(null);
  }

  close(): void {
    this.box.close();
    this.client.stop();
  }
}
