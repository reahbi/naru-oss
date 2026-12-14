import assert from 'node:assert/strict';
import test from 'node:test';

import { isLocalhostUrl, MEMO_SCRIPT } from '../browser-pane-memo.js';

test('T3a: isLocalhostUrl restricts React fiber lookup strictly to loopback hosts', () => {
  assert.equal(isLocalhostUrl('http://localhost:3001/app'), true);
  assert.equal(isLocalhostUrl('http://127.0.0.1:5173/'), true);
  assert.equal(isLocalhostUrl('http://[::1]:8080/test'), true);
  assert.equal(isLocalhostUrl('https://github.com/reahbi/naru'), false);
  assert.equal(isLocalhostUrl('https://localhost.evil.com/'), false);
  assert.equal(isLocalhostUrl('about:blank'), false);
});

test('T3a: MEMO_SCRIPT includes keyboard DOM nav, grab mode, multi-select, and restorePins', () => {
  assert.match(MEMO_SCRIPT, /composedParent/);
  assert.match(MEMO_SCRIPT, /navDescentHistory/);
  assert.match(MEMO_SCRIPT, /ArrowUp/);
  assert.match(MEMO_SCRIPT, /restorePins/);
  assert.match(MEMO_SCRIPT, /__modeChange/);
});
