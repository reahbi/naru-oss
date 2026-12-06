import { browserUseService } from '@/modules/browser-use/index.js';

import { BrowserLiveError, CURSOR_AT, TabGoneError, type BrowserAdapter, type BrowserTab, type CaptureResult, type FrameStream, type Shot, type StreamHandlers, type TabMeta } from './aside.adapter.js';
import { toPlaywrightChord, type ClientInput } from './browser-live.protocol.js';

/**
 * naru (M13, docs/specs/browser-login.md §6.2, §6.3): the naru Chrome side of the
 * live view — same adapter shape as Aside's, but the picture is pushed by CDP
 * `Page.startScreencast` rather than polled:
 *  - every frame is acked the moment it arrives, sent or dropped (a frame left
 *    un-acked stops Chrome's screencast — Skyvern's finding);
 *  - the first picture is a screenshot, since a page that does not change sends
 *    no screencast frame;
 *  - after input, no frame within 150 ms restarts the screencast, which makes
 *    Chrome send the current picture (Steel's trick for a page that did not repaint);
 *  - frames are CSS-pixel sized (maxWidth/Height = the viewport), so `dpr` is 1;
 *  - the CDP session is detached when the stream stops or fails.
 * Input is Playwright on the page, under the lock the agent's own actions use.
 * Ideas from steel-dev/steel-browser (Apache-2.0) and Skyvern (AGPL-3.0); no code
 * was copied.
 */

export const RESTART_AFTER_MS = 150;
// The page-side cursor reader as a function (Playwright serializes it back to its source for the page).
// eslint-disable-next-line no-new-func
const cursorAt = new Function(`return (${CURSOR_AT})`)() as (point: [number, number]) => string;
const VIEWPORT_FIX_EVERY_MS = 2000;

export type NaruChromeAccess = Pick<typeof browserUseService,
  'isEnabled' | 'isChromeRunning' | 'chromeTabs' | 'chromePage' | 'withChromeTab' | 'holdChrome'>;

function mapError(error: unknown): Error {
  if (error instanceof TabGoneError || error instanceof BrowserLiveError) return error;
  const text = String((error as Error)?.message ?? error);
  if (/tab_gone|has been closed|Target closed|Target page|detached|No target/i.test(text)) return new TabGoneError();
  return new BrowserLiveError('chrome_failed', 'naru Chrome could not do that on the tab');
}

export async function readChromeMeta(page: any): Promise<TabMeta> {
  const viewport = page.viewportSize?.() ?? await page.evaluate('({ width: innerWidth, height: innerHeight })').catch(() => null);
  return {
    url: page.url(),
    title: await page.title().catch(() => ''),
    viewport: viewport ? { width: viewport.width, height: viewport.height } : null,
    // Frames and zoomed shots are taken at CSS size (see the class comment).
    dpr: 1,
  };
}

/**
 * The size Chrome actually painted at differs from the page's viewport. Happens
 * after the window was restored from minimized (measured on the hub Mac): Chrome
 * paints only the window's own area until the emulated viewport is set again.
 */
export function frameMismatch(metadata: { deviceWidth?: number; deviceHeight?: number } | undefined, viewport: { width: number; height: number } | null): boolean {
  if (!metadata || !viewport || !metadata.deviceWidth || !metadata.deviceHeight) return false;
  return Math.abs(metadata.deviceWidth - viewport.width) > 2 || Math.abs(metadata.deviceHeight - viewport.height) > 2;
}

async function runInput(page: any, events: ClientInput[], platform: NodeJS.Platform): Promise<void> {
  for (const event of events) {
    switch (event.type) {
      case 'click':
        await page.mouse.click(event.x, event.y, { button: event.button, clickCount: event.clickCount });
        break;
      case 'wheel':
        await page.mouse.move(event.x, event.y);
        await page.mouse.wheel(event.dx, event.dy);
        break;
      case 'text':
        // One keydown per character: OTP boxes that move on keydown keep working (#1571).
        await page.keyboard.type(event.text);
        break;
      case 'paste':
        await page.keyboard.insertText(event.text);
        break;
      case 'key':
        // Ctrl/Cmd become this computer's own shortcut key (Meta on a Mac); Shift and Alt stay.
        await page.keyboard.press(toPlaywrightChord(event.key, event.mods, platform));
        break;
      default:
        break;
    }
  }
}

export class ChromeAdapter implements BrowserAdapter {
  readonly browser = 'chrome' as const;
  private readonly streams = new Set<FrameStream & { resized?: (id: string) => void }>();

  constructor(private readonly chrome: NaruChromeAccess = browserUseService, private readonly platform: NodeJS.Platform = process.platform) {}

  private ensureReady(): void {
    if (!this.chrome.isEnabled()) throw new BrowserLiveError('chrome_disabled', 'naru Chrome is switched off in settings');
    if (!this.chrome.isChromeRunning()) throw new BrowserLiveError('chrome_off', 'naru Chrome is not running');
  }

  private page(tabId: string): any {
    const page = this.chrome.chromePage(tabId);
    if (!page) throw new TabGoneError();
    return page;
  }

  async listTabs(): Promise<BrowserTab[]> {
    this.ensureReady();
    return this.chrome.chromeTabs();
  }

  async capture(tabId: string, shots: Shot[], quality: number, withMeta: boolean): Promise<CaptureResult> {
    this.ensureReady();
    const page = this.page(tabId);
    try {
      const meta = withMeta ? await readChromeMeta(page) : null;
      const images = new Map<string, Buffer>();
      for (const shot of shots) {
        const clip = shot.clip ? { x: shot.clip.x, y: shot.clip.y, width: shot.clip.w, height: shot.clip.h } : undefined;
        images.set(shot.key, await page.screenshot({ type: 'jpeg', quality: Math.round(quality), scale: 'css', ...(clip ? { clip } : {}) }));
      }
      return { meta, images };
    } catch (error) {
      throw mapError(error);
    }
  }

  async input(tabId: string, events: ClientInput[]): Promise<void> {
    if (events.length === 0) return;
    this.ensureReady();
    try {
      await this.chrome.withChromeTab(tabId, (page) => runInput(page, events, this.platform));
    } catch (error) {
      throw mapError(error);
    }
  }

  async hover(tabId: string, x: number, y: number): Promise<string> {
    this.ensureReady();
    try {
      return await this.chrome.withChromeTab(tabId, async (page) => {
        await page.mouse.move(x, y);
        // CURSOR_AT is page-side source text; Playwright sends a function's own source to the page.
        return String(await page.evaluate(cursorAt, [x, y]).catch(() => 'default'));
      });
    } catch (error) {
      throw mapError(error);
    }
  }

  async resize(tabId: string, width: number, height: number): Promise<void> {
    this.ensureReady();
    try {
      await this.chrome.withChromeTab(tabId, (page) => page.setViewportSize({ width, height }));
      // A running screencast keeps its old size limits: restart it at the new size.
      for (const stream of this.streams) stream.resized?.(tabId);
    } catch (error) {
      throw mapError(error);
    }
  }

  async stream(tabId: string, quality: number, handlers: StreamHandlers): Promise<FrameStream> {
    this.ensureReady();
    const page = this.page(tabId);
    const release = this.chrome.holdChrome();
    let cdp: any = null;
    let stopped = false;
    let lastFrameAt = 0;
    let frameCount = 0;
    let lastFixAt = 0;
    let restarting = false;
    let pokeTimer: NodeJS.Timeout | null = null;

    const params = () => {
      const viewport = page.viewportSize?.();
      return { format: 'jpeg', quality: Math.round(quality), maxWidth: viewport?.width ?? 1440, maxHeight: viewport?.height ?? 900, everyNthFrame: 1 };
    };

    const onFrame = (frame: { data: string; sessionId: number; metadata?: { deviceWidth?: number; deviceHeight?: number } }) => {
      // Ack first, always: an un-acked frame stops the screencast.
      cdp?.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => undefined);
      if (stopped) return;
      lastFrameAt = Date.now();
      frameCount += 1;
      const viewport = page.viewportSize?.() ?? null;
      if (frameMismatch(frame.metadata, viewport)) {
        if (lastFrameAt - lastFixAt > VIEWPORT_FIX_EVERY_MS) {
          lastFixAt = lastFrameAt;
          void (async () => {
            await page.setViewportSize({ width: viewport.width, height: viewport.height + 1 });
            await page.setViewportSize({ width: viewport.width, height: viewport.height });
          })().catch(() => undefined);
        }
        return;
      }
      handlers.onFrame(Buffer.from(frame.data, 'base64'));
    };
    const sendMeta = () => {
      if (stopped) return;
      void readChromeMeta(page).then((meta) => {
        if (!stopped) handlers.onMeta(meta);
      }, () => undefined);
    };
    const onNavigated = (frame: any) => {
      if (frame === page.mainFrame()) sendMeta();
    };
    const onClosed = () => end(new TabGoneError());

    const handle: FrameStream & { resized?: (id: string) => void } = {
      resized: (id: string) => {
        if (id !== tabId || stopped) return;
        sendMeta();
        void restart();
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        if (pokeTimer) clearTimeout(pokeTimer);
        page.off?.('framenavigated', onNavigated);
        page.off?.('load', sendMeta);
        page.off?.('close', onClosed);
        this.streams.delete(handle);
        if (cdp) {
          const session = cdp;
          void session.send('Page.stopScreencast').catch(() => undefined).finally(() => session.detach().catch(() => undefined));
        }
        release();
      },
      poke: () => {
        if (stopped) return;
        const framesBefore = frameCount;
        if (pokeTimer) clearTimeout(pokeTimer);
        pokeTimer = setTimeout(() => {
          pokeTimer = null;
          if (!stopped && frameCount === framesBefore) void restart();
        }, RESTART_AFTER_MS);
      },
    };
    const end = (error: unknown) => {
      if (stopped) return;
      handle.stop();
      handlers.onEnd(error);
    };
    const restart = async () => {
      if (restarting || stopped || !cdp) return;
      restarting = true;
      try {
        await cdp.send('Page.stopScreencast');
        await cdp.send('Page.startScreencast', params());
      } catch (error) {
        end(mapError(error));
      } finally {
        restarting = false;
      }
    };

    try {
      cdp = await page.context().newCDPSession(page);
      cdp.on('Page.screencastFrame', onFrame);
      page.on('framenavigated', onNavigated);
      page.on('load', sendMeta);
      page.on('close', onClosed);
      this.streams.add(handle);
      const first = await page.screenshot({ type: 'jpeg', quality: Math.round(quality), scale: 'css' });
      if (!stopped) handlers.onFrame(first);
      await cdp.send('Page.startScreencast', params());
    } catch (error) {
      handle.stop();
      throw mapError(error);
    }
    return handle;
  }

  close(): void {
    for (const stream of [...this.streams]) stream.stop();
  }
}
