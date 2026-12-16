import assert from 'node:assert/strict';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { takePendingQuickAsk } from '@/modules/command-palette';
import AddComputerDialog, { connectChatProject, INSTALL_LINE } from '@/modules/sidebar/AddComputerDialog';
import { SidebarCommandsContext } from '@/modules/sidebar/sidebarCommands';
import type { Project } from '@/shared/types';

const project = (projectId: string, extra: Partial<Project> = {}): Project => ({
  projectId,
  name: projectId,
  displayName: projectId,
  fullPath: `/home/me/${projectId}`,
  path: `/home/me/${projectId}`,
  sessions: [],
  ...extra,
} as unknown as Project);

const at = (iso: string) => [{ id: 's', lastActivity: iso }] as unknown as Project['sessions'];

beforeEach(async () => {
  await i18n.changeLanguage('ko');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('ask naru talks in a project on this computer, never another computer', () => {
  const remote = project('remote', { computerId: 'win-1', sessions: at('2026-12-01T10:00:00Z') });
  const old = project('old', { sessions: at('2026-11-01T10:00:00Z') });
  const recent = project('recent', { sessions: at('2026-11-30T10:00:00Z') });
  const chosen = project('chosen');

  // The project chosen for quick asks first.
  assert.equal(connectChatProject([remote, old, chosen, recent], null, 'chosen')?.projectId, 'chosen');
  // Then the open project, when it is on this computer.
  assert.equal(connectChatProject([remote, old, recent], old, null)?.projectId, 'old');
  assert.equal(connectChatProject([remote, old, recent], remote, null)?.projectId, 'recent');
  // A remote project is never picked, even as the configured quick-ask one.
  assert.equal(connectChatProject([remote, old], null, 'remote')?.projectId, 'old');
  assert.equal(connectChatProject([remote], remote, null), null);
  assert.equal(connectChatProject([], null, null), null);
});

test('two ways: ask naru without a folder says so; do it yourself shows the steps and adds', async () => {
  const posts: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.includes('/api/device-connect/status')) {
      return Response.json({ nextStep: 'ready', tailscale: { installed: true, backendState: 'Running', detail: null }, dnsName: 'mac.tail1.ts.net', loginName: 'me@example.com', httpsEnabled: true, serving: true, serveRootElsewhere: null, funnel: false, envFile: { tsHost: 'mac.tail1.ts.net', ownerLogins: ['me@example.com'] }, hasAccount: true, canRestart: true, address: 'https://mac.tail1.ts.net', problems: [] });
    }
    if (url.includes('/api/device-connect/discover')) {
      return Response.json({ unavailable: null, checked: 2, computers: [{ id: 'win-1', name: 'Windows', origin: 'https://win.tail1.ts.net', hostName: 'win', platform: 'win32', added: false }], unfinished: [] });
    }
    if (url.includes('/api/hub/computers') && init?.method === 'POST') {
      posts.push(String(init.body));
      return Response.json({ computer: { id: 'win-1', name: 'Windows', origin: 'https://win.tail1.ts.net' } }, { status: 201 });
    }
    return Response.json({});
  });

  render(<AddComputerDialog open onOpenChange={() => {}} />);
  assert.ok(screen.getByText('컴퓨터 추가'));
  assert.ok(screen.getByText(/인터넷에는 열리지 않고/));

  fireEvent.click(document.querySelector('[data-naru="add-computer-ai"]') as Element);
  assert.ok(screen.getByText('대화할 폴더가 아직 없어요. 직접 하기로 해 주세요.'));

  fireEvent.click(document.querySelector('[data-naru="add-computer-self"]') as Element);
  assert.equal(document.querySelector('[data-naru="add-computer-ai-panel"]'), null);
  assert.ok(screen.getByText(i18n.t('sidebar:addComputer.installLine')));
  assert.ok(INSTALL_LINE.includes('INSTALL.md'));
  await waitFor(() => assert.equal(document.querySelector('[data-naru="device-connect"]')?.getAttribute('data-step'), 'ready'));

  fireEvent.click(document.querySelector('[data-naru="hub-discover"]') as Element);
  await waitFor(() => assert.ok(document.querySelector('[data-naru="hub-discovered"] button')));
  const addButton = document.querySelector('[data-naru="hub-discovered"] button') as Element;
  await act(async () => { fireEvent.click(addButton); });
  await waitFor(() => assert.ok(document.querySelector('[data-naru="add-computer-added"]')));
  assert.match(document.querySelector('[data-naru="add-computer-added"]')!.textContent ?? '', /Windows 컴퓨터를 추가했어요/);
  assert.deepEqual(posts.map((body) => JSON.parse(body).address), ['https://win.tail1.ts.net']);
});

test('ask naru starts a new chat on this computer that says "connect my other computer"', () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}));
  const started: string[] = [];
  let open = true;
  const remote = project('remote', { computerId: 'win-1' });
  const home = project('home');
  render(
    <SidebarCommandsContext.Provider value={{ projects: [remote, home], selectedProject: remote, onNewSession: (p) => started.push(p.projectId) }}>
      <AddComputerDialog open onOpenChange={(next) => { open = next; }} />
    </SidebarCommandsContext.Provider>,
  );
  fireEvent.click(document.querySelector('[data-naru="add-computer-ai"]') as Element);
  assert.ok(screen.getByText('home에서 새 대화로 시작해요'));
  fireEvent.click(document.querySelector('[data-naru="add-computer-ask"]') as Element);
  assert.deepEqual(started, ['home']);
  assert.equal(open, false);
  // The new chat picks the text up and sends it.
  assert.equal(takePendingQuickAsk('home'), '다른 컴퓨터랑 연결해 줘');
});
