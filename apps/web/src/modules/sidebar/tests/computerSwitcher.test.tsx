import assert from 'node:assert/strict';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { afterEach, test, vi } from 'vitest';

import type { DesktopComputersState } from '@/shared/desktopComputers';
import ComputerSwitcher from '@/modules/sidebar/ComputerSwitcher';
import WebSocketContext from '@/shared/context/WebSocketContext';

const t = ((key: string, options?: { defaultValue?: string; name?: string }) =>
  (options?.defaultValue ?? key).replace('{{name}}', options?.name ?? '')) as unknown as TFunction;

const STATE: DesktopComputersState = {
  hosts: [
    { id: 'local', name: 'Home PC', seal: '집' },
    { id: 'hub', name: 'Mac hub', seal: '맥', caption: 'Mac 허브', hub: true },
    { id: 'office', name: 'Office', seal: '오' },
  ],
  activeHostId: 'hub',
  status: { hub: { online: true }, office: { online: true } },
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete window.naruDesktop;
  window.__naruComputerSwitcher = 0;
});

function installBridge() {
  const calls: string[] = [];
  let push: ((state: DesktopComputersState) => void) | null = null;
  window.naruDesktop = {
    computers: {
      version: 1,
      getState: async () => STATE,
      onState: (callback) => { push = callback; return () => { push = null; }; },
      select: async (id) => { calls.push(`select:${id}`); },
      menu: async (id) => { calls.push(`menu:${id}`); },
      add: async () => { calls.push('add'); },
    },
  };
  return { calls, push: (state: DesktopComputersState) => push?.(state) };
}

test('outside the desktop app there is no computer button and the rail flag stays down', () => {
  const { container } = render(<ComputerSwitcher t={t} />);
  assert.equal(container.innerHTML, '');
  assert.notEqual(window.__naruComputerSwitcher, 1);
});

test('in the desktop app: the open computer, the list, switching, the right-click menu and add', async () => {
  const bridge = installBridge();
  render(<ComputerSwitcher t={t} />);
  await act(async () => { await Promise.resolve(); });
  // While the button is on screen the app is told to hide its own rail.
  assert.equal(window.__naruComputerSwitcher, 1);

  const trigger = screen.getByRole('button', { expanded: false });
  assert.ok(trigger.textContent?.includes('맥'));
  assert.ok(trigger.textContent?.includes('Mac 허브'));
  fireEvent.click(trigger);

  const rows = [...document.querySelectorAll('[data-naru-computer]')];
  assert.deepEqual(rows.map((row) => row.getAttribute('data-naru-computer')), ['local', 'hub', 'office']);
  assert.ok(rows[0].textContent?.includes('Off'));
  assert.ok(rows[2].textContent?.includes('On'));

  fireEvent.click(rows[2]);
  assert.deepEqual(bridge.calls, ['select:office']);

  fireEvent.click(trigger);
  fireEvent.contextMenu(document.querySelector('[data-naru-computer="local"]') as Element);
  assert.deepEqual(bridge.calls, ['select:office', 'menu:local']);

  // "Add a computer" opens the two-way window in the page (not the app's old panel).
  fireEvent.click(trigger);
  fireEvent.click(document.querySelector('[data-naru="computer-add"]') as Element);
  assert.deepEqual(bridge.calls, ['select:office', 'menu:local']);
  assert.ok(document.querySelector('[data-naru="add-computer-dialog"]'));
  fireEvent.keyDown(document, { key: 'Escape' });
  assert.equal(document.querySelector('[data-naru="add-computer-dialog"]'), null);

  // The app pushes a new state when the computer changes.
  await act(async () => { bridge.push({ ...STATE, activeHostId: 'office' }); });
  assert.ok(screen.getByRole('button', { expanded: false }).textContent?.includes('오'));
});

test('the flag goes down when the button leaves the screen', async () => {
  installBridge();
  const view = render(<ComputerSwitcher t={t} />);
  await act(async () => { await Promise.resolve(); });
  assert.equal(window.__naruComputerSwitcher, 1);
  view.unmount();
  assert.equal(window.__naruComputerSwitcher, 0);
});

test('the computer the hub just added (Settings, the AI) goes into the app list without a reload', async () => {
  const added: string[] = [];
  const bridge = installBridge();
  (window.naruDesktop!.computers as { version: number }).version = 2;
  window.naruDesktop!.computers!.addAddress = async (address) => { added.push(address); return { ok: true }; };
  let listener: ((event: unknown) => void) | null = null;
  const socket = { subscribe: (callback: (event: unknown) => void) => { listener = callback; return () => { listener = null; }; } };
  render(
    <WebSocketContext.Provider value={socket as never}>
      <ComputerSwitcher t={t} />
    </WebSocketContext.Provider>,
  );
  await act(async () => { await Promise.resolve(); });
  assert.ok(listener, 'listens to the hub');
  // Other events do nothing.
  await act(async () => { listener!({ kind: 'session_upserted' }); await new Promise((r) => setTimeout(r, 10)); });
  assert.deepEqual(added, []);
  // A removal names nothing to add.
  await act(async () => { listener!({ kind: 'hub_computers_changed', added: [] }); await new Promise((r) => setTimeout(r, 10)); });
  assert.deepEqual(added, []);
  await act(async () => {
    listener!({ kind: 'hub_computers_changed', added: [
      { id: 'office', name: 'Office', origin: 'https://office.tail1.ts.net' },
      { id: 'studio', name: 'Studio', origin: 'https://studio.tail1.ts.net' },
    ] });
    await new Promise((r) => setTimeout(r, 10));
  });
  // Only the one the app does not list yet; the open computer stays.
  assert.deepEqual(added, ['https://studio.tail1.ts.net']);
  assert.deepEqual(bridge.calls, []);
});
