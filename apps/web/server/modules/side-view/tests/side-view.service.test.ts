import assert from 'node:assert/strict';
import test from 'node:test';

import { chromeCallWorksPage, createAutoCloseController, createSideViewHooks } from '@/modules/side-view/side-view.service.js';

// naru (M17, side-view.md §5.1): naru Chrome is the user's test browser — looking at,
// creating an empty session, or closing a page never opens the side view; opening or working one does.

test('only naru Chrome calls that open or work a page open the side view', () => {
  for (const name of ['navigate', 'click', 'type', 'fill_form', 'press_key', 'select_option', 'upload_file']) {
    assert.equal(chromeCallWorksPage(`mcp__naru__browser_${name}`, {}), true, name);
  }
  for (const name of ['create_session', 'list_sessions', 'snapshot', 'take_screenshot', 'wait_for', 'close_session', 'inspect']) {
    assert.equal(chromeCallWorksPage(`mcp__naru__browser_${name}`, {}), false, name);
  }
  assert.equal(chromeCallWorksPage('mcp__naru__browser_tabs', { action: 'new', url: 'http://localhost:5173' }), true);
  assert.equal(chromeCallWorksPage('mcp__naru__browser_tabs', { action: 'list' }), false);
  assert.equal(chromeCallWorksPage('mcp__naru__browser_tabs', { action: 'close' }), false);
  assert.equal(chromeCallWorksPage('mcp__naru__browser_highlight', { selector: '#save', label: '여기' }), true);
  assert.equal(chromeCallWorksPage('mcp__naru__browser_highlight', { clear: true }), false);
  assert.equal(chromeCallWorksPage('mcp__aside__repl', {}), false);
});

test('createSideViewHooks exposes newTurn() and turnEnd() for held Claude processes', () => {
  const hooks = createSideViewHooks(() => 'session-1');
  assert.equal(typeof hooks.newTurn, 'function');
  assert.equal(typeof hooks.turnEnd, 'function');
  assert.doesNotThrow(() => hooks.newTurn());
  assert.doesNotThrow(() => hooks.turnEnd());
});

test('auto-close closes an Aside auto-opened panel once its tabs close, and respects manual/held/chrome state', async () => {
  let view: { open: number; width: number | null; tab: string | null; follow: number } | null = { open: 1, width: 500, tab: null, follow: 1 };
  let tabs: Array<{ browser: string; closed_at: string | null }> = [{ browser: 'aside', closed_at: null }];
  let held = false;
  let activeWork = false;
  const closedEvents: string[] = [];

  const controller = createAutoCloseController({
    getView: () => view,
    saveView: (_sid, next) => {
      view = { open: next.open ? 1 : 0, width: next.width, tab: next.tab, follow: next.follow ? 1 : 0 };
    },
    listTabs: () => tabs,
    isHeld: () => held,
    hasActiveWork: () => activeWork,
    refreshClosedTabs: async () => undefined,
    broadcastClose: (sid) => { closedEvents.push(sid); },
    graceMs: 25,
    turnEndGraceMs: 15,
    pollMs: 15,
  });

  // 1. Live Aside tab stays open.
  controller.markAutoOpened('s1');
  controller.evaluate('s1');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(view?.open, 1);
  assert.deepEqual(closedEvents, []);

  // 2. While held or active work runs, even with no open tab, it does not close.
  tabs = [{ browser: 'aside', closed_at: '2026-12-28T06:04:20Z' }];
  held = true;
  controller.evaluate('s1');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(view?.open, 1);
  held = false;
  activeWork = true;
  controller.evaluate('s1');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(view?.open, 1);

  // 3. Once active work ends and Aside tab is closed, it auto-closes after grace period.
  activeWork = false;
  controller.onTurnEnd('s1');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(view?.open, 0);
  assert.deepEqual(closedEvents, ['s1']);
  assert.equal(controller.isAutoOpened('s1'), false);

  // 4. A panel that was NOT auto-opened (manual open) is never auto-closed.
  view = { open: 1, width: 500, tab: null, follow: 1 };
  controller.evaluate('s1', { immediate: true });
  assert.equal(view?.open, 1);

  // 5. An open naru Chrome tab prevents auto-close and clears auto-opened tracking.
  tabs = [{ browser: 'aside', closed_at: '2026-12-28T06:04:20Z' }, { browser: 'chrome', closed_at: null }];
  controller.markAutoOpened('s1');
  controller.evaluate('s1', { immediate: true });
  assert.equal(view?.open, 1);
  assert.equal(controller.isAutoOpened('s1'), false);

  controller.stop();
});
