import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '@/modules/i18n/config';
import SideViewPanel from '@/modules/side-view/SideViewPanel';
import {
  clampSideWidth,
  computeSideRatio,
  readSideRatio,
  resolveSideWidth,
  sideWidthBounds,
  splitPercents,
  writeSideRatio,
} from '@/modules/side-view/sideViewResize';
import { resetSideViewStore, type SideEntry } from '@/modules/side-view/sideViewStore';
import type { BrowserPaneBridge, PaneState } from '@/modules/side-view/desktopBrowser';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

const baseEntry = (patch: Partial<SideEntry> = {}): SideEntry => ({
  loaded: true,
  open: true,
  width: null,
  tab: null,
  follow: true,
  tabs: [],
  focus: null,
  lastWorkAt: null,
  lastScene: null,
  ...patch,
});

describe('sideViewResize helpers', () => {
  it('keeps comfortable drag range even on narrow laptop windows (720px workspace)', () => {
    const wide = sideWidthBounds(1400);
    expect(wide).toEqual({ min: 280, max: 1140 });

    const laptop = sideWidthBounds(900);
    expect(laptop).toEqual({ min: 280, max: 640 });

    // Previously 720px locked min === max === 380 (0px drag room).
    const narrow = sideWidthBounds(720);
    expect(narrow.max - narrow.min).toBeGreaterThanOrEqual(200);
    expect(narrow.min).toBeLessThanOrEqual(280);
    expect(narrow.max).toBeGreaterThanOrEqual(480);

    const tight = sideWidthBounds(560);
    expect(tight.max - tight.min).toBeGreaterThanOrEqual(100);
  });

  it('preserves saved ratio when workspace resizes', () => {
    const ratio = computeSideRatio(600, 1000);
    expect(ratio).toBe(0.6);

    const onBigMonitor = resolveSideWidth({
      sharedWidth: 1600,
      dragWidth: null,
      wide: false,
      savedRatio: ratio,
      savedWidth: 600,
    });
    expect(onBigMonitor).toBe(960);

    const onLaptop = resolveSideWidth({
      sharedWidth: 900,
      dragWidth: null,
      wide: false,
      savedRatio: ratio,
      savedWidth: 600,
    });
    expect(onLaptop).toBe(540);
  });

  it('stores and reads per-session ratios safely', () => {
    const storage = memoryStorage();
    expect(readSideRatio('s1', storage)).toBeNull();
    writeSideRatio('s1', 0.625, storage);
    expect(readSideRatio('s1', storage)).toBe(0.625);
    writeSideRatio('s1', 0.99, storage);
    expect(readSideRatio('s1', storage)).toBe(0.85);
    writeSideRatio('s1', null, storage);
    expect(readSideRatio('s1', storage)).toBeNull();
  });

  it('computes split percentages summing to 100', () => {
    expect(splitPercents(450, 1000)).toEqual({ chat: 55, side: 45 });
    expect(clampSideWidth(100, 1000)).toBe(280);
  });
});

describe('SideViewPanel drag-to-resize', () => {
  let origRaf: typeof window.requestAnimationFrame;
  let origCancelRaf: typeof window.cancelAnimationFrame;
  let origResizeObserver: typeof globalThis.ResizeObserver;
  let origDesktop: unknown;

  beforeEach(async () => {
    await i18n.changeLanguage('ko');
    resetSideViewStore();
    localStorage.clear();
    origRaf = window.requestAnimationFrame;
    origCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb) => {
      cb(0);
      return 1;
    };
    window.cancelAnimationFrame = () => undefined;
    origResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    origDesktop = (window as unknown as Record<string, unknown>).naruDesktop;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ready: true, enabled: true, installed: true, chromeFound: true, installing: false }), { status: 200 })));
  });

  afterEach(() => {
    window.requestAnimationFrame = origRaf;
    window.cancelAnimationFrame = origCancelRaf;
    globalThis.ResizeObserver = origResizeObserver;
    (window as unknown as Record<string, unknown>).naruDesktop = origDesktop;
    vi.unstubAllGlobals();
  });

  it('drags left to grow, drags right to shrink, shows ratio badge, and pauses Electron WebContentsView while dragging', async () => {
    const setRect = vi.fn();
    const paneState: PaneState = {
      sessionId: 'sess-drag',
      local: true,
      target: null,
      viewport: 'desktop',
      activeId: 'tab-1',
      tabs: [{
        id: 'tab-1',
        url: 'http://localhost:5173/',
        title: 'My App',
        favicon: null,
        loading: false,
        error: null,
        zoom: 0,
        asleep: false,
        canGoBack: false,
        canGoForward: false,
      }],
    };
    const bridge: BrowserPaneBridge = {
      version: 3,
      attach: vi.fn(async () => paneState),
      detach: vi.fn(async () => undefined),
      setRect,
      open: vi.fn(async () => 'tab-1'),
      nav: vi.fn(async () => undefined),
      select: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      zoom: vi.fn(async () => undefined),
      viewport: vi.fn(async () => undefined),
      devtools: vi.fn(async () => undefined),
      focus: vi.fn(async () => undefined),
      capture: vi.fn(async () => null),
      onState: vi.fn(() => () => undefined),
      onCommand: vi.fn(() => () => undefined),
    };
    (window as unknown as Record<string, unknown>).naruDesktop = { browserPane: bridge };

    const { container } = render(
      <div data-testid="workspace" style={{ width: '1000px' }}>
        <div data-testid="chat" />
        <SideViewPanel
          sessionId="sess-drag"
          entry={baseEntry()}
          computerId={null}
          computerName={null}
        />
      </div>,
    );

    const workspace = screen.getByTestId('workspace');
    Object.defineProperty(workspace, 'clientWidth', { configurable: true, value: 1000 });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });

    const stage = container.querySelector('[data-naru="side-view-real-stage"]') as HTMLElement;
    expect(stage).toBeTruthy();
    stage.getBoundingClientRect = () => ({ left: 550, top: 80, right: 1000, bottom: 700, width: 450, height: 620, x: 550, y: 80, toJSON: () => ({}) });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });

    const aside = container.querySelector('[data-naru="side-view"]') as HTMLElement;
    const handle = container.querySelector('[data-naru="side-view-resize"]') as HTMLElement;
    expect(aside.style.width).toBe('450px');
    expect(handle).toBeTruthy();

    setRect.mockClear();

    // Start dragging at x = 550
    act(() => {
      fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 550 }));
    });

    // Electron native view is hidden immediately on drag start so it cannot steal pointer events.
    expect(setRect).toHaveBeenCalledWith('sess-drag', null);
    expect(container.querySelector('[data-naru="side-view-resize-shield"]')).toBeTruthy();
    expect(container.querySelector('[data-naru="side-view-resize-ratio"]')?.textContent).toContain('45%');

    // Drag left by 150px → side browser grows to 600px (60%)
    act(() => {
      fireEvent(window, new MouseEvent('pointermove', { bubbles: true, clientX: 400 }));
    });
    expect(aside.style.width).toBe('600px');
    expect(container.querySelector('[data-naru="side-view-resize-ratio"]')?.textContent).toContain('60%');

    // Drag right by 250px from start → side browser shrinks to 300px (30%)
    act(() => {
      fireEvent(window, new MouseEvent('pointermove', { bubbles: true, clientX: 700 }));
    });
    expect(aside.style.width).toBe('300px');
    expect(container.querySelector('[data-naru="side-view-resize-ratio"]')?.textContent).toContain('30%');

    // Release pointer → ratio saved (0.3), shield gone, native view restored with rect
    setRect.mockClear();
    act(() => {
      fireEvent(window, new MouseEvent('pointerup', { bubbles: true, clientX: 700 }));
    });
    expect(container.querySelector('[data-naru="side-view-resize-shield"]')).toBeNull();
    expect(readSideRatio('sess-drag')).toBe(0.3);
    expect(setRect).toHaveBeenCalledWith('sess-drag', expect.objectContaining({ width: 450, height: 620 }));

    // Double-click resets to balanced 50:50
    act(() => {
      fireEvent.doubleClick(handle);
    });
    expect(aside.style.width).toBe('500px');
    expect(readSideRatio('sess-drag')).toBe(0.5);

    // Keyboard ArrowLeft grows by 24px, ArrowRight shrinks by 24px
    act(() => {
      fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    });
    expect(aside.style.width).toBe('524px');
    act(() => {
      fireEvent.keyDown(handle, { key: 'ArrowRight' });
    });
    expect(aside.style.width).toBe('500px');
  });
});
