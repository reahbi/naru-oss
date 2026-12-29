import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notePane } from '@/modules/side-view/desktopBrowser';
import { applyEvent, getEntry, hasScreen, loadEntry, pickTab, resetSideViewStore, setOpen, shownTab, type SideEntry } from '@/modules/side-view/sideViewStore';

// naru (M17, docs/specs/side-view.md §5.1): open/closed per session, follow, and the auto-open on new screen work.

const A = 'A'.repeat(32);
const B = 'B'.repeat(32);

const entry = (patch: Partial<SideEntry>): SideEntry => ({
  loaded: true, open: false, width: null, tab: null, follow: true, tabs: [], focus: null, lastWorkAt: null, lastScene: null, ...patch,
});
const tab = (id: string, closed = false) => ({ id, browser: 'aside', owner: 'claude' as const, closed, lastActive: '2026-11-19T00:00:00Z' });

describe('side view store', () => {
  let server: Record<string, { view: unknown; tabs: unknown[] }>;
  let puts: Array<{ url: string; body: unknown }>;

  beforeEach(() => {
    resetSideViewStore();
    server = {};
    puts = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      const id = decodeURIComponent(String(url).split('/sessions/')[1].split('/')[0]);
      if (options?.method === 'PUT') {
        const body = JSON.parse(String(options.body));
        puts.push({ url: String(url), body });
        server[id] = { view: body, tabs: server[id]?.tabs ?? [] };
        return new Response(JSON.stringify(server[id]), { status: 200 });
      }
      return new Response(JSON.stringify(server[id] ?? { view: null, tabs: [] }), { status: 200 });
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows the focused tab while following, else the newest open one, else the picked one', () => {
    expect(shownTab(entry({ tabs: [tab(A), tab(B)] }))).toBe(A);
    expect(shownTab(entry({ tabs: [tab(A), tab(B)], focus: B }))).toBe(B);
    expect(shownTab(entry({ tabs: [tab(A, true), tab(B)] }))).toBe(B);
    expect(shownTab(entry({ tabs: [tab(A), tab(B)], follow: false, tab: B, focus: A }))).toBe(B);
    expect(shownTab(entry({}))).toBeNull();
    // The picked tab closed while others are open: back to the work that goes on.
    expect(shownTab(entry({ tabs: [tab(A), tab(B, true)], follow: false, tab: B }))).toBe(A);
    expect(shownTab(entry({ tabs: [tab(B, true)], follow: false, tab: B }))).toBe(B);
  });

  it('a session without tabs has no screen; one with a tab has', () => {
    expect(hasScreen(entry({}))).toBe(false);
    expect(hasScreen(entry({ tabs: [tab(A, true)] }))).toBe(true);
  });

  it('remembers open/closed per session across switching', async () => {
    server.s1 = { view: { open: true, width: 520, tab: null, follow: true }, tabs: [tab(A)] };
    server.s2 = { view: { open: false, width: null, tab: null, follow: true }, tabs: [tab(B)] };
    await loadEntry('s1');
    await loadEntry('s2');
    expect(getEntry('s1').open).toBe(true);
    expect(getEntry('s1').width).toBe(520);
    expect(getEntry('s2').open).toBe(false);
    setOpen('s1', false);
    await vi.waitFor(() => expect(puts.at(-1)?.body).toMatchObject({ open: false, width: 520 }));
    // Coming back to s1 later reads the saved state.
    resetSideViewStore();
    await loadEntry('s1');
    expect(getEntry('s1').open).toBe(false);
  });

  it('new screen work in a closed session opens its side view; later events in the same turn do not', async () => {
    server.s1 = { view: { open: false, width: null, tab: null, follow: true }, tabs: [tab(A)] };
    await loadEntry('s1');
    applyEvent({ kind: 'side_view', sessionId: 's1', reason: 'work', turnStart: true, focus: null, agent: false });
    expect(getEntry('s1').open).toBe(true);
    setOpen('s1', false);
    applyEvent({ kind: 'side_view', sessionId: 's1', reason: 'tabs', turnStart: false, focus: A, agent: false });
    expect(getEntry('s1').open).toBe(false);
    expect(getEntry('s1').focus).toBe(A);
  });

  it('picking a tab stops following and is saved', async () => {
    server.s1 = { view: null, tabs: [tab(A), tab(B)] };
    await loadEntry('s1');
    pickTab('s1', B);
    expect(getEntry('s1').follow).toBe(false);
    expect(shownTab(getEntry('s1'))).toBe(B);
    await vi.waitFor(() => expect(puts.at(-1)?.body).toMatchObject({ tab: B, follow: false }));
  });

  it('defers opening an Aside auto-open until live tabs load, and stays closed if tabs already closed', async () => {
    server.s1 = { view: { open: true, width: null, tab: null, follow: true }, tabs: [tab(A, false)] };
    applyEvent({ kind: 'side_view', sessionId: 's1', reason: 'tabs', turnStart: true, focus: A, agent: false, browser: 'aside' });
    // Before loadEntry resolves, the panel does not flash open with an empty tab list.
    expect(getEntry('s1').open).toBe(false);
    await vi.waitFor(() => expect(getEntry('s1').open).toBe(true));
    expect(getEntry('s1').tabs[0]?.id).toBe(A);

    // If the tab already closed before loadEntry returned, the panel stays closed.
    server.s2 = { view: { open: true, width: null, tab: null, follow: true }, tabs: [tab(B, true)] };
    applyEvent({ kind: 'side_view', sessionId: 's2', reason: 'tabs', turnStart: true, focus: B, agent: false, browser: 'aside' });
    await vi.waitFor(() => expect(getEntry('s2').loaded).toBe(true));
    expect(getEntry('s2').open).toBe(false);
  });

  it('closes on a server auto-close event unless the desktop browser pane holds user pages', async () => {
    const pane = (sessionId: string, urls: string[]) => ({
      sessionId,
      local: true,
      target: null,
      viewport: 'desktop' as const,
      activeId: urls.length ? 't1' : null,
      tabs: urls.map((url, index) => ({
        id: `t${index + 1}`,
        url,
        title: 'App',
        favicon: null,
        loading: false,
        error: null,
        zoom: 1,
        asleep: false,
        canGoBack: false,
        canGoForward: false,
      })),
    });

    server.s1 = { view: { open: true, width: null, tab: null, follow: true }, tabs: [tab(A, true)] };
    await loadEntry('s1');
    expect(getEntry('s1').open).toBe(true);
    notePane(pane('s1', []));
    server.s1 = { view: { open: false, width: null, tab: null, follow: true }, tabs: [tab(A, true)] };
    applyEvent({ kind: 'side_view', sessionId: 's1', reason: 'close', turnStart: false, focus: null, agent: false, browser: 'aside' });
    expect(getEntry('s1').open).toBe(false);

    // When the desktop browser pane has a real page open, keep the panel open.
    server.s2 = { view: { open: true, width: null, tab: null, follow: true }, tabs: [tab(B, true)] };
    await loadEntry('s2');
    notePane(pane('s2', ['http://localhost:5173']));
    applyEvent({ kind: 'side_view', sessionId: 's2', reason: 'close', turnStart: false, focus: null, agent: false, browser: 'aside' });
    expect(getEntry('s2').open).toBe(true);
    notePane(pane('s2', []));
  });
});
