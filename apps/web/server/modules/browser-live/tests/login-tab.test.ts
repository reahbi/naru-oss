import assert from 'node:assert/strict';
import test from 'node:test';
import { loginTab, preserveLoginTab, savedLoginTab } from '../login-tab.js';

const parent = { id: 'A'.repeat(32), url: 'https://example.com/start', active: true, title: 'Parent' };
const popup = { id: 'B'.repeat(32), url: 'https://verify.example.com/auth', active: false, title: 'Popup' };
const tabs = [parent, popup];

test('login tab matching rejects a missing middle, duplicate URL, and short ambiguous hint', () => {
  const id = '1234567890ABCDEF1234567890ABCDEF';
  const list = [{ ...popup, id }, ...tabs];
  assert.equal(loginTab(list, id.slice(0, 23) + id.slice(27)), null);
  assert.equal(loginTab(list, popup.url), null);
  assert.equal(loginTab(list, 'verify'), null);
  assert.equal(loginTab(list, id.toLowerCase())?.id, id);
  assert.equal(loginTab(tabs, popup.url)?.id, popup.id);
  assert.equal(savedLoginTab(tabs, 'GONE ' + popup.url), null);
  assert.equal(savedLoginTab(tabs, null), null);
  assert.equal(savedLoginTab(tabs, popup.id + ' ' + parent.url)?.id, popup.id);
});

test('borrowed tabs are handed over in opener-first order with separate disposable connections', async () => {
  const kept: string[] = [];
  let closed = 0;
  const factory = () => ({
    async repl(code: string) {
      const lines: string[] = [];
      const run = new Function('console', 'getTabByTargetId', 'listBrowserTabs', 'handOff', 'window', 'document',
        'return (async () => {' + code + '})()');
      await run({ log: (s: string) => lines.push(s) },
        (id: string) => ({ targetId: id, evaluate: (fn: () => unknown) => fn() }),
        () => tabs.map(t => ({ ...t, targetId: t.id })), (t: { targetId: string }) => kept.push(t.targetId),
        { opener: { closed: false } }, { referrer: parent.url });
      return { text: lines.join('\n'), isError: false };
    },
    stop() { closed++; },
  });
  await assert.rejects(preserveLoginTab(popup, null, [], factory), /openerTab/);
  assert.deepEqual(kept, []);
  await preserveLoginTab(popup, null, [parent.id], factory);
  assert.deepEqual(kept, [parent.id, popup.id]);
  assert.equal(closed, 3);
});
