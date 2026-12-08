import assert from 'node:assert/strict';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import ProjectCreationWizard from '@/modules/project-creation-wizard/ProjectCreationWizard';

type FetchCall = { url: string; method: string; body?: unknown };

const calls: FetchCall[] = [];

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('ProjectCreationWizard connects via device login, lists repos, creates git project and shows local git repos', async () => {
  let connected = false;

  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });

    if (url === '/api/github/status') {
      return jsonRes({
        ghInstalled: true,
        gitInstalled: true,
        connected,
        authSource: connected ? 'gh' : 'none',
        account: connected ? { login: 'octo', name: 'Octo', email: 'octo@example.com', avatarUrl: null } : null,
        gitIdentity: { name: 'Octo', email: 'octo@example.com' },
        defaultWorkspaceDir: '/Users/me/Documents',
        savedTokenCount: 0,
        installHint: 'brew install gh',
      });
    }
    if (url === '/api/github/auth/device/start' && method === 'POST') {
      return jsonRes({
        supported: true,
        loginId: 'login-1',
        method: 'gh',
        userCode: 'ABCD-1234',
        verificationUri: 'https://github.com/login/device',
        expiresIn: 900,
      });
    }
    if (url.startsWith('/api/github/auth/device/status')) {
      connected = true;
      return jsonRes({
        status: 'completed',
        userCode: 'ABCD-1234',
        verificationUri: 'https://github.com/login/device',
        account: { login: 'octo', name: 'Octo', email: 'octo@example.com', avatarUrl: null },
        error: null,
      });
    }
    if (url.startsWith('/api/github/repos')) {
      return jsonRes({
        connected: true,
        authSource: 'gh',
        defaultWorkspaceDir: '/Users/me/Documents',
        repos: [
          {
            fullName: 'octo/demo-app',
            name: 'demo-app',
            owner: 'octo',
            private: true,
            description: 'Demo repository',
            cloneUrl: 'https://github.com/octo/demo-app.git',
            htmlUrl: 'https://github.com/octo/demo-app',
            defaultBranch: 'main',
            updatedAt: '2026-12-07T00:00:00Z',
            localProject: null,
            localFolder: null,
          },
        ],
      });
    }
    if (url === '/api/github/local-repos') {
      return jsonRes({
        defaultWorkspaceDir: '/Users/me/Documents',
        repos: [
          {
            path: '/Users/me/Documents/existing-git',
            name: 'existing-git',
            remoteUrl: 'https://github.com/octo/existing-git.git',
            remoteName: 'octo/existing-git',
            branch: 'main',
          },
        ],
      });
    }
    if (url === '/api/projects/discovered') {
      return jsonRes({ projects: [] });
    }
    if (url === '/api/github/create-project' && method === 'POST') {
      return jsonRes({
        success: true,
        project: { projectId: 'p-new', path: '/Users/me/Documents/brand-new', displayName: 'brand-new' },
        git: { initialized: true, remoteUrl: 'https://github.com/octo/brand-new.git', htmlUrl: 'https://github.com/octo/brand-new', pushed: true },
        warnings: [],
      });
    }
    return jsonRes({});
  }));

  const onClose = vi.fn();
  const onProjectCreated = vi.fn();
  render(<ProjectCreationWizard onClose={onClose} onProjectCreated={onProjectCreated} />);

  // 1) Starts on GitHub tab, shows device connect card
  const connectBtn = await screen.findByRole('button', { name: /projectWizard\.githubConnect\.connectButton/i });
  fireEvent.click(connectBtn);

  // Device code appears
  await screen.findByText('ABCD-1234');

  // 2) Switch to Existing tab and verify local Git repo shows up
  fireEvent.click(screen.getByRole('tab', { name: /projectWizard\.modes\.existing/i }));
  await screen.findByText('existing-git');

  // 3) Switch to Create tab and create a new Git project
  fireEvent.click(screen.getByRole('tab', { name: /projectWizard\.modes\.create/i }));
  const nameInput = screen.getByPlaceholderText(/projectWizard\.createTab\.namePlaceholder/i);
  fireEvent.change(nameInput, { target: { value: 'brand-new' } });

  const createBtn = screen.getByRole('button', { name: /projectWizard\.createTab\.submitButton/i });
  fireEvent.click(createBtn);

  await waitFor(() => assert.equal(onProjectCreated.mock.calls.length, 1));
  const createCall = calls.find((c) => c.url === '/api/github/create-project' && c.method === 'POST');
  assert.ok(createCall, 'expected POST /api/github/create-project');
  assert.equal((createCall.body as { name: string }).name, 'brand-new');
  assert.equal((createCall.body as { gitInit: boolean }).gitInit, true);
  assert.equal(onClose.mock.calls.length, 1);
});
