import crypto from 'node:crypto';

import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { AsideError } from './aside-mcp.client.js';
import { BrowserLiveError, TabGoneError, type BrowserAdapter, type BrowserTab, type FrameStream, type TabMeta } from './aside.adapter.js';
import { ControlLock, type ControlState, type TakeContext } from './control-lock.js';
import { describeInputCounts, encodeFrame, type ClientInput, type ClipRect, type Viewport } from './browser-live.protocol.js';
import { LatestFrameSender, type FrameSink } from './latest-frame-sender.js';
import { canFitFrames, fitJpeg, type FitSize } from './frame-fit.js';

/**
 * naru (M13, docs/specs/browser-login.md §6.2, §6.5): live tabs and their viewers.
 *
 * One `LiveTab` per (browser, tab) that someone is watching. It captures only
 * while it has viewers (principle 6): up to 8 frames a second for 5 seconds after
 * the last input, then 1 a second, and a frame identical to the one a viewer last
 * got is not sent again. Each viewer has its own latest-1 sender, its own zoom
 * (`clip`) and frame numbering. Input from the control holder is batched into one
 * Aside call; anyone else's is dropped.
 *
 * naru Chrome pushes frames itself (adapter `stream`, CDP screencast): then the
 * whole-page viewers get those frames, and only a viewer that zoomed in is polled.
 */

export const MAX_VIEWERS_PER_TAB = 3;
export const FAST_INTERVAL_MS = 125;
export const SLOW_INTERVAL_MS = 1000;
export const FAST_WINDOW_MS = 5000;
/**
 * (M17) While the picture keeps changing or the viewer's Claude turn runs: Claude works
 * on the page without our input, and one frame a second showed it late and in jumps.
 */
export const ACTIVE_INTERVAL_MS = 250;
export const ACTIVE_WINDOW_MS = 3000;
/** Frames shrunk to a viewer's size are captured and re-encoded at this quality (fewer bytes than before even so). */
export const FIT_QUALITY = 70;
const META_EVERY_MS = 1000;
const ERROR_RETRY_MS = 3000;

export type ViewerEvents = {
  json(message: Record<string, unknown>): void;
  /** Called when this viewer's connection should end (tab gone and nothing else to show is not one of them). */
  close?(code: number, reason: string): void;
};

export type LiveDeps = {
  /** The session's Claude turn is running. */
  isAgentBusy(sessionId: string | null): boolean;
  /** The handoff this viewer opened is still waiting for the person. */
  isHandoffWaiting(handoffId: string | null): boolean;
  onTake?(viewer: Viewer): void;
  onRelease?(viewer: Viewer): void;
  now?(): number;
  /** Shrinks a whole-page frame to a viewer's size (default: frame-fit.ts). */
  fitFrame?(jpeg: Buffer, fit: FitSize, quality: number): Promise<Buffer>;
  /** False when frames cannot be shrunk here (default: frame-fit.ts). */
  canFit?(): boolean;
};

export class Viewer {
  readonly id = crypto.randomUUID().slice(0, 8);
  tab: LiveTab | null = null;
  clip: ClipRect | null = null;
  clipGen = 0;
  frameNumber = 0;
  lastSent: Buffer | null = null;
  lastSentKey: string | null = null;
  /** (M17) The size this viewer shows the page at, in device pixels: whole frames are shrunk to it. */
  fit: FitSize | null = null;
  /** The person took the tab with [내가 조작하기] (not a soft take): Claude's next browser call waits. */
  pausesClaude = false;
  readonly counts = new Map<string, number>();
  readonly sender: LatestFrameSender;
  framesSkipped = 0;

  constructor(
    sink: FrameSink,
    readonly events: ViewerEvents,
    readonly sessionId: string | null,
    readonly handoffId: string | null,
    readonly quality: number,
    /** Opened by the session's side view on one of its own tabs (M17). */
    readonly side = false,
  ) {
    this.sender = new LatestFrameSender(sink);
  }

  get clipKey(): string {
    return this.clip ? `c${Math.round(this.clip.x)}_${Math.round(this.clip.y)}_${Math.round(this.clip.w)}_${Math.round(this.clip.h)}` : 'full';
  }

  count(kind: string): void {
    this.counts.set(kind, (this.counts.get(kind) ?? 0) + 1);
  }

  summary(): string {
    return `${describeInputCounts(this.counts)}; frames ${this.sender.sent} (${Math.round(this.sender.bytes / 1024)} KB, ${this.sender.dropped} dropped, ${this.framesSkipped} unchanged)`;
  }
}

export class LiveTab {
  readonly viewers = new Set<Viewer>();
  readonly lock = new ControlLock();
  meta: TabMeta | null = null;
  private lastMetaAt = 0;
  private lastInputAt = 0;
  private lastChangeAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private capturing = false;
  private closed = false;
  private readonly inputs: Array<{ viewer: Viewer; event: ClientInput }> = [];
  private draining = false;
  private pendingSoon = false;
  private lastControl = '';
  private stream: FrameStream | null = null;
  private streamStarting = false;
  private streamRetry: NodeJS.Timeout | null = null;
  private lastStreamFrame: Buffer | null = null;
  private controlTimer: NodeJS.Timeout | null = null;
  private hoverPending: { viewer: Viewer; x: number; y: number } | null = null;
  private hovering = false;
  captures = 0;
  captureMs = 0;
  streamFrames = 0;

  constructor(readonly key: string, readonly tabId: string, private readonly adapter: BrowserAdapter, private readonly deps: LiveDeps, private readonly onEmpty: (tab: LiveTab) => void) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** The browser pushes its own frames (naru Chrome). */
  private get streaming(): boolean {
    return typeof this.adapter.stream === 'function';
  }

  /** Busy/handoff for the viewer: the session busy check, unless its handoff is waiting. */
  takeContext(viewer: Viewer): TakeContext {
    return { agentBusy: this.deps.isAgentBusy(viewer.sessionId), handoffWaiting: this.deps.isHandoffWaiting(viewer.handoffId), pausesAgent: viewer.side };
  }

  /** `extra`: a viewer about to join, so its `ready` already shows its session's state. */
  controlState(extra?: Viewer): ControlState {
    const watching = extra ? [...this.viewers, extra] : [...this.viewers];
    const anyBusy = watching.some((viewer) => this.deps.isAgentBusy(viewer.sessionId));
    return this.lock.state(anyBusy);
  }

  /** Reads the page's address, title and size before the first viewer is told about it. */
  async prime(quality: number): Promise<TabMeta | null> {
    if (this.meta) return this.meta;
    const result = await this.adapter.capture(this.tabId, [], quality, true);
    if (result.meta) {
      this.meta = result.meta;
      this.lastMetaAt = this.now();
    }
    return this.meta;
  }

  /** A login card needs a fresh, usable picture before it can announce ready or take control. */
  async firstPicture(quality: number): Promise<Buffer> {
    const result = await this.adapter.capture(this.tabId, [{ key: 'full', clip: null }], quality, true);
    const image = result.images.get('full');
    const size = result.meta?.viewport;
    if (!size || size.width <= 0 || size.height <= 0 || !image || image.length < 4
        || image.readUInt16BE(0) !== 0xffd8 || image.readUInt16BE(image.length - 2) !== 0xffd9) {
      throw new BrowserLiveError('no_picture', 'No complete browser frame');
    }
    this.meta = result.meta;
    this.lastMetaAt = this.now();
    return image;
  }

  join(viewer: Viewer, first?: Buffer): boolean {
    if (this.closed || this.viewers.size >= MAX_VIEWERS_PER_TAB) return false;
    this.viewers.add(viewer);
    viewer.tab = this;
    viewer.lastSent = null;
    if (first) this.sendFrame(viewer, first);
    if (this.streaming) {
      if (!first && this.lastStreamFrame && !viewer.clip) this.sendFrame(viewer, this.lastStreamFrame);
      this.startStream();
      if (!this.controlTimer) {
        // No ticks drive checkControl while a still page sends no frames.
        this.controlTimer = setInterval(() => this.checkControl(), 1000);
        this.controlTimer.unref?.();
      }
    }
    this.schedule(0);
    return true;
  }

  private startStream(): void {
    const stream = this.adapter.stream;
    if (!stream || this.stream || this.streamStarting || this.closed || this.viewers.size === 0) return;
    this.streamStarting = true;
    const quality = Math.min(...[...this.viewers].map((viewer) => viewer.quality));
    stream.call(this.adapter, this.tabId, quality, {
      onFrame: (jpeg) => this.onStreamFrame(jpeg),
      onMeta: (meta) => this.updateMeta(meta),
      onEnd: (error) => {
        this.stream = null;
        if (this.closed) return;
        this.reportError(error);
        this.retryStream(error);
      },
    }).then((handle) => {
      this.streamStarting = false;
      if (this.closed || this.viewers.size === 0) {
        handle.stop();
        return;
      }
      this.stream = handle;
    }, (error: unknown) => {
      this.streamStarting = false;
      if (this.closed) return;
      this.reportError(error);
      this.retryStream(error);
    });
  }

  private retryStream(error: unknown): void {
    if (error instanceof TabGoneError || this.closed || this.streamRetry) return;
    this.streamRetry = setTimeout(() => {
      this.streamRetry = null;
      this.startStream();
    }, ERROR_RETRY_MS);
  }

  private onStreamFrame(jpeg: Buffer): void {
    if (this.closed) return;
    this.lastStreamFrame = jpeg;
    this.streamFrames += 1;
    for (const viewer of this.viewers) {
      if (!viewer.clip) this.sendFrame(viewer, jpeg);
    }
  }

  /** (M17) The viewer's shown size changed: later whole frames fit it, starting with one right away. */
  setFit(viewer: Viewer, fit: FitSize | null): void {
    if (viewer.fit?.w === fit?.w && viewer.fit?.h === fit?.h) return;
    viewer.fit = fit;
    viewer.lastSent = null;
    this.schedule(0, true);
  }

  /** Sends a frame unless this viewer already has exactly this picture. */
  private sendFrame(viewer: Viewer, image: Buffer, shown: Buffer = image): void {
    if (this.unchanged(viewer, image)) return;
    viewer.frameNumber += 1;
    viewer.lastSent = image;
    viewer.lastSentKey = viewer.clipKey;
    this.lastChangeAt = this.now();
    viewer.sender.push(encodeFrame(viewer.frameNumber, shown, viewer.clip ? viewer.clipGen : null));
  }

  private unchanged(viewer: Viewer, image: Buffer): boolean {
    if (viewer.lastSent && viewer.lastSentKey === viewer.clipKey && viewer.lastSent.equals(image)) {
      viewer.framesSkipped += 1;
      return true;
    }
    return false;
  }

  private canFit(): boolean {
    return (this.deps.canFit ?? canFitFrames)();
  }

  /** A polled frame: whole frames shrunk to the viewer's size first (one shrink per size per capture). */
  private async deliver(viewer: Viewer, image: Buffer, fitted: Map<string, Promise<Buffer>>): Promise<void> {
    if (this.unchanged(viewer, image)) return;
    let shown = image;
    if (viewer.fit && !viewer.clip && this.canFit()) {
      const key = `${viewer.fit.w}x${viewer.fit.h}`;
      let pending = fitted.get(key);
      if (!pending) {
        pending = (this.deps.fitFrame ?? fitJpeg)(image, viewer.fit, FIT_QUALITY).catch(() => image);
        fitted.set(key, pending);
      }
      shown = await pending;
    }
    if (!this.viewers.has(viewer) || this.closed) return;
    this.sendFrame(viewer, image, shown);
  }

  leave(viewer: Viewer): void {
    if (!this.viewers.delete(viewer)) return;
    viewer.tab = null;
    viewer.sender.clear();
    if (this.lock.release(viewer.id)) {
      this.deps.onRelease?.(viewer);
      this.broadcastControl(true);
    }
    if (this.viewers.size === 0) this.stop();
  }

  take(viewer: Viewer, soft = false): { ok: true } | { ok: false; code: 'agent_busy' } {
    const result = this.lock.take(viewer.id, this.takeContext(viewer));
    if (!result.ok) return result;
    viewer.pausesClaude = !soft;
    if (result.previous) {
      const previous = [...this.viewers].find((other) => other.id === result.previous);
      if (previous) this.deps.onRelease?.(previous);
    }
    this.deps.onTake?.(viewer);
    this.broadcastControl(true);
    return { ok: true };
  }

  cede(viewer: Viewer): void {
    if (this.lock.cede(viewer.id)) {
      this.deps.onRelease?.(viewer);
      this.broadcastControl(true);
    }
  }

  /** Queues input from a viewer; false (and nothing happens) when it does not hold the tab. */
  input(viewer: Viewer, event: ClientInput): boolean {
    if (!this.lock.canInput(viewer.id, this.takeContext(viewer))) return false;
    viewer.count(event.type);
    this.inputs.push({ viewer, event });
    this.lastInputAt = this.now();
    void this.drainInputs();
    return true;
  }

  /**
   * (M17) The holder's pointer: move it there (hover effects show in the next frame) and
   * tell that viewer the page's cursor. Only the latest position waits; older ones are dropped.
   */
  hover(viewer: Viewer, x: number, y: number): boolean {
    if (!this.lock.canInput(viewer.id, this.takeContext(viewer))) return false;
    if (!this.adapter.hover) return true;
    this.hoverPending = { viewer, x, y };
    void this.drainHover();
    return true;
  }

  private async drainHover(): Promise<void> {
    if (this.hovering) return;
    this.hovering = true;
    try {
      while (this.hoverPending && !this.closed) {
        const { viewer, x, y } = this.hoverPending;
        this.hoverPending = null;
        try {
          const cursor = await this.adapter.hover!(this.tabId, x, y);
          viewer.events.json({ type: 'cursor', cursor });
          this.lastInputAt = this.now();
          this.stream?.poke();
          this.schedule(0, true);
        } catch {
          /* a missed hover is harmless */
        }
      }
    } finally {
      this.hovering = false;
    }
  }

  /** (M17) Lays the page out at the side view's size (naru Chrome tabs the person opened). */
  async resize(width: number, height: number): Promise<void> {
    if (!this.adapter.resize) return;
    await this.adapter.resize(this.tabId, width, height);
    this.lastInputAt = this.now();
    this.schedule(0, true);
  }

  setClip(viewer: Viewer, clip: ClipRect | null): number {
    if (clip && this.adapter.supportsClip === false) clip = null;
    viewer.clip = clip;
    viewer.clipGen = clip ? ((viewer.clipGen % 255) + 1) : 0;
    viewer.lastSent = null;
    if (!clip && this.streaming && this.lastStreamFrame) this.sendFrame(viewer, this.lastStreamFrame);
    this.schedule(0);
    return viewer.clipGen;
  }

  private async drainInputs(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.inputs.length > 0 && !this.closed) {
        const batch = this.inputs.splice(0, 50).map((item) => item.event);
        try {
          await this.adapter.input(this.tabId, batch);
        } catch (error) {
          this.reportError(error);
        }
        this.lastInputAt = this.now();
        // Show the result right away rather than at the next tick.
        this.stream?.poke();
        this.schedule(0, true);
      }
    } finally {
      this.draining = false;
    }
  }

  /** How long until the next capture (public for tests). */
  interval(): number {
    const now = this.now();
    if (now - this.lastInputAt < FAST_WINDOW_MS) return FAST_INTERVAL_MS;
    if (now - this.lastChangeAt < ACTIVE_WINDOW_MS) return ACTIVE_INTERVAL_MS;
    if ([...this.viewers].some((viewer) => this.deps.isAgentBusy(viewer.sessionId))) return ACTIVE_INTERVAL_MS;
    return SLOW_INTERVAL_MS;
  }

  /** Plans the next capture; `sooner` replaces a later one already planned. */
  schedule(delayMs: number, sooner = false): void {
    if (this.closed || this.viewers.size === 0) return;
    // A pushing browser is polled only for zoomed-in viewers.
    if (this.streaming && ![...this.viewers].some((viewer) => viewer.clip)) return;
    if (this.capturing) {
      if (sooner || delayMs === 0) this.pendingSoon = true;
      return;
    }
    if (this.timer) {
      if (!sooner && delayMs !== 0) return;
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, Math.max(0, delayMs));
  }

  private async tick(): Promise<void> {
    if (this.closed || this.viewers.size === 0) return;
    this.capturing = true;
    this.pendingSoon = false;
    const started = this.now();
    let retryIn: number | null = null;
    try {
      const shots = new Map<string, ClipRect | null>();
      for (const viewer of this.viewers) {
        if (!this.streaming || viewer.clip) shots.set(viewer.clipKey, viewer.clip);
      }
      // Viewers that all get shrunk frames: capture sharper, since the shrink re-encodes anyway.
      const whole = [...this.viewers].filter((viewer) => !viewer.clip);
      const asked = Math.min(...[...this.viewers].map((viewer) => viewer.quality));
      const quality = whole.length > 0 && whole.every((viewer) => viewer.fit) && this.canFit() ? Math.max(asked, FIT_QUALITY) : asked;
      const withMeta = !this.streaming && (!this.meta || started - this.lastMetaAt >= META_EVERY_MS);
      const result = await this.adapter.capture(this.tabId, [...shots].map(([key, clip]) => ({ key, clip })), quality, withMeta);
      this.captures += 1;
      this.captureMs += this.now() - started;
      if (result.meta) {
        this.lastMetaAt = started;
        this.updateMeta(result.meta);
      }
      const fitted = new Map<string, Promise<Buffer>>();
      const deliveries: Array<Promise<void>> = [];
      for (const viewer of this.viewers) {
        if (this.streaming && !viewer.clip) continue;
        const image = result.images.get(viewer.clipKey);
        if (image) deliveries.push(this.deliver(viewer, image, fitted));
      }
      await Promise.all(deliveries);
      this.checkControl();
    } catch (error) {
      this.reportError(error);
      retryIn = ERROR_RETRY_MS;
    } finally {
      this.capturing = false;
    }
    if (this.closed || this.viewers.size === 0) return;
    const elapsed = this.now() - started;
    this.schedule(retryIn ?? (this.pendingSoon ? 0 : Math.max(0, this.interval() - elapsed)));
  }

  private updateMeta(meta: TabMeta): void {
    const before = this.meta;
    this.meta = meta;
    if (!before || before.url !== meta.url || before.title !== meta.title || before.dpr !== meta.dpr
      || before.viewport?.width !== meta.viewport?.width || before.viewport?.height !== meta.viewport?.height) {
      this.broadcast({ type: 'tab', id: this.tabId, url: meta.url, title: meta.title, viewport: meta.viewport, dpr: meta.dpr });
    }
  }

  /**
   * Claude started working while a person held the tab without a waiting
   * handoff: the person goes back to watching (principle 5). Also announces
   * agent ↔ none changes.
   */
  private checkControl(): void {
    const holderId = this.lock.holder;
    if (holderId) {
      const holder = [...this.viewers].find((viewer) => viewer.id === holderId);
      if (holder && !this.lock.canInput(holder.id, this.takeContext(holder))) {
        this.lock.release(holder.id);
        this.deps.onRelease?.(holder);
      }
    }
    this.broadcastControl(false);
  }

  broadcastControl(force: boolean): void {
    const state = this.controlState();
    const signature = `${state.holder}:${state.by ?? ''}`;
    if (!force && signature === this.lastControl) return;
    this.lastControl = signature;
    this.broadcast({ type: 'control', ...state });
  }

  broadcast(message: Record<string, unknown>): void {
    for (const viewer of this.viewers) viewer.events.json(message);
  }

  private reportError(error: unknown): void {
    const code = liveErrorCode(error, this.adapter.browser);
    console.warn('[browser-live] browser call failed', { browser: this.adapter.browser, code });
    this.broadcast({ type: 'error', code, message: errorText(code) });
  }

  stop(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.controlTimer) clearInterval(this.controlTimer);
    this.controlTimer = null;
    if (this.streamRetry) clearTimeout(this.streamRetry);
    this.streamRetry = null;
    this.stream?.stop();
    this.stream = null;
    this.lastStreamFrame = null;
    this.inputs.length = 0;
    this.onEmpty(this);
  }
}

/** The code a viewer is shown for a failure (`<browser>_failed` when nothing more specific is known). */
export function liveErrorCode(error: unknown, browser: 'aside' | 'chrome'): string {
  if (error instanceof TabGoneError) return 'tab_gone';
  if (error instanceof AsideError || error instanceof BrowserLiveError) return error.code;
  return `${browser}_failed`;
}

let machineLabel = 'this computer';
export function setLiveMachineName(name: string): void {
  machineLabel = name;
}

/** Localized messages for the live viewer screens (spec §7). */
export function errorText(code: string, lang = resolveOwnerLanguage()): string {
  switch (code) {
    case 'aside_missing':
    case 'aside_off':
    case 'aside_timeout':
    case 'chrome_off':
    case 'chrome_disabled':
      return tr(lang, `browserLive.${code}`, { machine: machineLabel });
    case 'login_tab_gone':
    case 'no_picture':
    case 'tab_gone':
    case 'agent_busy':
    case 'too_many_viewers':
    case 'not_holder':
    case 'no_handoff':
    case 'handoff_closed':
    case 'browser_unsupported':
    case 'chrome_failed':
    case 'bad_message':
      return tr(lang, `browserLive.${code}`);
    default:
      return tr(lang, 'browserLive.default');
  }
}

/** All live tabs of one adapter (one per browser on this computer). */
export class LiveTabs {
  private readonly tabs = new Map<string, LiveTab>();

  constructor(readonly adapter: BrowserAdapter, private readonly deps: LiveDeps) {}

  get size(): number {
    return this.tabs.size;
  }

  get(tabId: string): LiveTab {
    const key = `${this.adapter.browser}:${tabId}`;
    let tab = this.tabs.get(key);
    if (!tab) {
      tab = new LiveTab(key, tabId, this.adapter, this.deps, (empty) => {
        if (this.tabs.get(empty.key) === empty) this.tabs.delete(empty.key);
      });
      this.tabs.set(key, tab);
    }
    return tab;
  }

  /** Every viewer of every tab (a handoff changed: tell the ones that opened it). */
  viewers(): Viewer[] {
    return [...this.tabs.values()].flatMap((tab) => [...tab.viewers]);
  }

  async listTabs(): Promise<BrowserTab[]> {
    return this.adapter.listTabs();
  }

  close(): void {
    for (const tab of this.tabs.values()) tab.stop();
    this.tabs.clear();
    this.adapter.close();
  }
}

/**
 * Picks the tab to show: an exact targetId, else the first tab whose URL contains
 * the hint (Claude may name it by URL), else the active tab, else the first one.
 */
/**
 * The tab a viewer opens. A hint is a tab id, part of a URL, or (a login request)
 * "<tab id> <page URL>". With no hint: the active tab. A hint that matches nothing
 * gives null — never some other tab: the active one can be any private page
 * (2026-11-14 a closed request tab opened the user's Cloudflare dashboard instead).
 */
export function chooseTab(tabs: BrowserTab[], hint: string | null): BrowserTab | null {
  if (tabs.length === 0) return null;
  const parts = (hint ?? '').split(/\s+/).filter(Boolean);
  if (parts.length === 0) return tabs.find((tab) => tab.active) ?? tabs[0];
  for (const part of parts) {
    const exact = tabs.find((tab) => tab.id === part || `tab:${tab.id}` === part);
    if (exact) return exact;
  }
  for (const part of parts) {
    const lower = part.toLowerCase();
    const byUrl = tabs.find((tab) => tab.url.toLowerCase() === lower) ?? tabs.find((tab) => tab.url.toLowerCase().includes(lower));
    if (byUrl) return byUrl;
  }
  return null;
}

export type ReadyMessage = {
  type: 'ready';
  viewport: Viewport | null;
  dpr: number;
  tabs: BrowserTab[];
  tab: { id: string; url: string; title: string };
  control: ControlState;
  you: string;
};
