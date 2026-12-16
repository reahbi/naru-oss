import { describe, expect, it } from 'vitest';

import { BUSY_MS, DWELL_MS, sourceOnAsideWork, sourceOnOpen, sourceOnPaneWork, steadyTab } from '@/modules/side-view/steadyView';

// naru (M17, docs/specs/side-view.md §16): the side view does not jump while the AI works in several tabs.

const base = { shown: 'A', wanted: 'B', follow: true, shownOpen: true, seenBefore: false, switchedAt: 0, shownWorkedAt: 0, now: 100_000 };

describe('steadyTab', () => {
  it('follows a new tab once the last move is a moment ago', () => {
    expect(steadyTab(base)).toEqual({ tab: 'B', againIn: null });
    expect(steadyTab({ ...base, switchedAt: base.now - 1_000 })).toEqual({ tab: 'A', againIn: DWELL_MS - 1_000 });
  });

  it('stays with a tab still being worked while another, already seen, is worked too', () => {
    expect(steadyTab({ ...base, seenBefore: true, shownWorkedAt: base.now - 500 })).toEqual({ tab: 'A', againIn: BUSY_MS - 500 });
    expect(steadyTab({ ...base, seenBefore: true, shownWorkedAt: base.now - BUSY_MS })).toEqual({ tab: 'B', againIn: null });
  });

  it('moves at once when the shown tab closed, was picked by hand, or nothing is shown yet', () => {
    const busy = { ...base, switchedAt: base.now, shownWorkedAt: base.now, seenBefore: true };
    expect(steadyTab({ ...busy, shownOpen: false }).tab).toBe('B');
    expect(steadyTab({ ...busy, follow: false }).tab).toBe('B');
    expect(steadyTab({ ...busy, shown: null }).tab).toBe('B');
  });
});

describe('browser or Aside work in the desktop app', () => {
  it('opens on the Aside work, unless the person chose the browser and has a page there', () => {
    expect(sourceOnOpen({ desktop: true, hand: null, pages: 0, streamedWork: true })).toBe('stream');
    expect(sourceOnOpen({ desktop: true, hand: 'real', pages: 1, streamedWork: true })).toBe('real');
    expect(sourceOnOpen({ desktop: true, hand: 'real', pages: 0, streamedWork: true })).toBe('stream');
    expect(sourceOnOpen({ desktop: true, hand: null, pages: 0, streamedWork: false })).toBe('real');
    expect(sourceOnOpen({ desktop: false, hand: 'real', pages: 1, streamedWork: false })).toBe('stream');
  });

  it('never pushes away a page the person is looking at', () => {
    expect(sourceOnAsideWork({ current: 'real', hand: null, pages: 1 })).toBe('real');
    expect(sourceOnAsideWork({ current: 'real', hand: 'real', pages: 0 })).toBe('real');
    expect(sourceOnAsideWork({ current: 'real', hand: null, pages: 0 })).toBe('stream');
    expect(sourceOnPaneWork({ hand: 'stream', streamedWork: true })).toBe('stream');
    expect(sourceOnPaneWork({ hand: 'stream', streamedWork: false })).toBe('real');
  });
});
