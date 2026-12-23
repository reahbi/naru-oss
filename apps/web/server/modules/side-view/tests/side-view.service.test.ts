import assert from 'node:assert/strict';
import test from 'node:test';

import { chromeCallWorksPage, createSideViewHooks } from '@/modules/side-view/side-view.service.js';

// naru (M17, side-view.md §5.1): naru Chrome is the user's test browser — looking at or
// closing a page never opens the side view; opening or working one does.

test('only naru Chrome calls that open or work a page open the side view', () => {
  for (const name of ['create_session', 'navigate', 'click', 'type', 'fill_form', 'press_key', 'select_option', 'upload_file']) {
    assert.equal(chromeCallWorksPage(`mcp__naru__browser_${name}`, {}), true, name);
  }
  for (const name of ['list_sessions', 'snapshot', 'take_screenshot', 'wait_for', 'close_session', 'inspect']) {
    assert.equal(chromeCallWorksPage(`mcp__naru__browser_${name}`, {}), false, name);
  }
  assert.equal(chromeCallWorksPage('mcp__naru__browser_tabs', { action: 'new', url: 'http://localhost:5173' }), true);
  assert.equal(chromeCallWorksPage('mcp__naru__browser_tabs', { action: 'list' }), false);
  assert.equal(chromeCallWorksPage('mcp__naru__browser_tabs', { action: 'close' }), false);
  assert.equal(chromeCallWorksPage('mcp__naru__browser_highlight', { selector: '#save', label: '여기' }), true);
  assert.equal(chromeCallWorksPage('mcp__naru__browser_highlight', { clear: true }), false);
  assert.equal(chromeCallWorksPage('mcp__aside__repl', {}), false);
});

test('createSideViewHooks exposes newTurn() for held Claude processes', () => {
  const hooks = createSideViewHooks(() => 'session-1');
  assert.equal(typeof hooks.newTurn, 'function');
  assert.doesNotThrow(() => hooks.newTurn());
});
