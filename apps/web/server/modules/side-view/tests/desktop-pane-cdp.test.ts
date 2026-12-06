import assert from 'node:assert/strict';
import test from 'node:test';

// @ts-expect-error — the desktop app's plain JS module (no types)
import { PaneCdpLink } from '../../../../electron/naru/browser-pane-cdp.js';

// The desktop app lends its browser pane to Playwright. Opening a tab announces it from two
// places at once (panes.open() → tabsChanged(), and Target.createTarget itself); Playwright must
// still hear about the tab once.

function fakeTab(id: string, delayMs = 20) {
  const contents = {
    isDestroyed: () => false,
    getTitle: () => '',
    getURL: () => 'about:blank',
    debugger: {
      attached: false,
      isAttached() { return this.attached; },
      attach() { this.attached = true; },
      detach() { this.attached = false; },
      sendCommand: async (method: string) => {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: `TARGET-${id}` } };
        return {};
      },
      on() {},
      off() {},
    },
  };
  return { id, view: { webContents: contents } };
}

function makeLink() {
  const pane = { sessionId: 's1', hostId: 'h1', tabs: [] as any[], activeId: null as string | null };
  let link: any;
  let next = 0;
  const panes = {
    push: () => {},
    activeTab: () => pane.tabs.find((tab) => tab.id === pane.activeId) ?? null,
    open: () => {
      const tab = fakeTab(`t${++next}`);
      pane.tabs.push(tab);
      pane.activeId = tab.id;
      link.tabsChanged();
      return tab.id;
    },
  };
  link = new PaneCdpLink({ pane, panes, target: async () => null, computerName: () => 'test' });
  const events: any[] = [];
  link.emit = (data: any) => events.push(data);
  link.send = () => {};
  return { link, pane, events };
}

const announced = (events: any[]) => events.filter((event) => event.method === 'Target.attachedToTarget');

test('a new tab is announced once though two callers attach it at the same moment', async () => {
  const { link, events } = makeLink();
  try {
    await link.browserCommand('Target.setAutoAttach', { autoAttach: true });
    await new Promise((resolve) => setImmediate(resolve));
    const result = await link.browserCommand('Target.createTarget', { url: 'about:blank' });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(result.targetId, 'TARGET-t1');
    assert.equal(announced(events).length, 1);
  } finally {
    link.stop();
  }
});

test('an announcement begun before a new Playwright connection is dropped', async () => {
  const { link, pane, events } = makeLink();
  try {
    link.autoAttach = true;
    pane.tabs.push(fakeTab('t9', 30));
    const pending = link.attachTab(pane.tabs[0]);
    link.reset();
    assert.equal(await pending, null);
    assert.equal(announced(events).length, 0);
    const again = await link.attachTab(pane.tabs[0]);
    assert.equal(again.targetId, 'TARGET-t9');
    assert.equal(announced(events).length, 1);
  } finally {
    link.stop();
  }
});
