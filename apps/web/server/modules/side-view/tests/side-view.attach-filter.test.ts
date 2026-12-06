import assert from 'node:assert/strict';
import test from 'node:test';

import { createAttachFilter } from '@/modules/side-view/side-view.pane-link.js';
import { isPanePlaywrightFault } from '@/modules/browser-use/browser-use.service.js';

// A desktop app announcing one tab twice made Playwright throw "Duplicate target" and end the
// naru server (fresh install, desktop app, first browser call of a new conversation).

const attached = (targetId: string, sessionId = `pane-${targetId}`, parent?: string) => ({
  method: 'Target.attachedToTarget',
  ...(parent ? { sessionId: parent } : {}),
  params: { sessionId, targetInfo: { targetId, type: 'page' }, waitingForDebugger: false },
});

test('a target reaches Playwright once until it is detached', () => {
  const filter = createAttachFilter();
  assert.equal(filter.pass(attached('T1')), true);
  assert.equal(filter.pass(attached('T1')), false);
  assert.equal(filter.pass(attached('T2')), true);
  assert.equal(filter.pass({ method: 'Target.detachedFromTarget', params: { sessionId: 'pane-T1', targetId: 'T1' } }), true);
  assert.equal(filter.pass(attached('T1')), true);
});

test('child targets are counted under their parent session, other messages always pass', () => {
  const filter = createAttachFilter();
  assert.equal(filter.pass(attached('F1', 'child-1', 'pane-T1')), true);
  assert.equal(filter.pass(attached('F1', 'child-1', 'pane-T1')), false);
  assert.equal(filter.pass(attached('F1', 'child-2', 'pane-T2')), true);
  assert.equal(filter.pass({ id: 3, result: {} }), true);
  assert.equal(filter.pass({ method: 'Page.loadEventFired', sessionId: 'pane-T1', params: {} }), true);
});

test('a new Playwright connection is told about every tab again', () => {
  const filter = createAttachFilter();
  assert.equal(filter.pass(attached('T1')), true);
  filter.reset();
  assert.equal(filter.pass(attached('T1')), true);
});

test('only Playwright\'s duplicate-target check counts as a pane fault', () => {
  const fault = new Error('Duplicate target 002704CB4B513F290476D342AACA42E2');
  fault.stack = `Error: ${fault.message}\n    at assert (/x/node_modules/playwright-core/lib/coreBundle.js:927:11)`;
  assert.equal(isPanePlaywrightFault(fault), true);
  const ours = new Error('Duplicate target 1');
  ours.stack = 'Error: Duplicate target 1\n    at foo (/x/server/index.ts:1:1)';
  assert.equal(isPanePlaywrightFault(ours), false);
  const other = new Error('boom');
  other.stack = 'Error: boom\n    at x (/x/node_modules/playwright-core/lib/coreBundle.js:1:1)';
  assert.equal(isPanePlaywrightFault(other), false);
  assert.equal(isPanePlaywrightFault(null), false);
});
