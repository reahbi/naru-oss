import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';

import { createWorktreesRouter } from '@/modules/worktrees/worktrees.routes.js';
import type {
  CreateWorktreeInput,
  WorktreeServices,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

function createFakeServices(overrides: Partial<WorktreeServices> = {}): WorktreeServices {
  const unused = async (): Promise<never> => {
    throw new Error('Unexpected Worktrees service call');
  };

  return {
    resolveProjectPath: () => {
      throw new Error('Unexpected project resolution');
    },
    list: unused,
    create: unused,
    createAndOpen: unused,
    open: unused,
    merge: unused,
    remove: unused,
    start: unused,
    status: unused,
    forkSession: unused,
    ...overrides,
  };
}

async function withWorktreesServer(
  services: WorktreeServices,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use('/api/worktrees', createWorktreesRouter(services));
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.code });
      return;
    }

    res.status(500).json({ error: 'INTERNAL_ERROR' });
  });

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test('create route parses input and invokes the create-and-open application service', async () => {
  const createInputs: CreateWorktreeInput[] = [];
  const services = createFakeServices({
    resolveProjectPath: (projectId) => {
      assert.equal(projectId, 'project-1');
      return '/workspace/repo';
    },
    createAndOpen: async (input) => {
      createInputs.push(input);
      return {
        worktreePath: '/workspace/repo-worktrees/feature-login',
        branch: input.branch,
        createdBranch: true,
        project: {
          projectId: 'worktree-project-1',
          path: '/workspace/repo-worktrees/feature-login',
          fullPath: '/workspace/repo-worktrees/feature-login',
          displayName: 'repo worktree',
          isStarred: false,
          sessions: [],
          sessionMeta: { hasMore: false, total: 0 },
        },
      };
    },
  });

  await withWorktreesServer(services, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/worktrees/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project: ' project-1 ',
        branch: ' feature/login ',
        baseBranch: 'main',
      }),
    });
    const payload = await response.json() as {
      success: boolean;
      data: { project: { projectId: string } };
    };

    assert.equal(response.status, 200);
    assert.equal(payload.success, true);
    assert.equal(payload.data.project.projectId, 'worktree-project-1');
  });

  assert.deepEqual(createInputs, [{
    projectPath: '/workspace/repo',
    branch: 'feature/login',
    baseBranch: 'main',
  }]);
});

test('create route rejects missing branch before calling a mutation service', async () => {
  let createCalled = false;
  const services = createFakeServices({
    resolveProjectPath: () => '/workspace/repo',
    createAndOpen: async () => {
      createCalled = true;
      throw new Error('create should not run for invalid input');
    },
  });

  await withWorktreesServer(services, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/worktrees/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: 'project-1' }),
    });
    const payload = await response.json() as { error: string };

    assert.equal(response.status, 400);
    assert.equal(payload.error, 'INVALID_REQUEST_BODY');
  });

  assert.equal(createCalled, false);
});

test('merge and remove routes do not coerce string booleans to true', async () => {
  const mergeInputs: Array<{ squash?: boolean; removeAfterMerge?: boolean }> = [];
  const removeInputs: Array<{ force?: boolean; deleteBranch?: boolean }> = [];
  const services = createFakeServices({
    resolveProjectPath: () => '/workspace/repo',
    merge: async (input) => {
      mergeInputs.push(input);
      return {
        mergedBranch: 'feature/login',
        targetBranch: 'main',
        squash: false,
        removedWorktree: null,
        cleanupError: null,
      };
    },
    remove: async (input) => {
      removeInputs.push(input);
      return {
        removedPath: input.worktreePath,
        branch: 'feature/login',
        branchDeleted: false,
        archivedProjectId: null,
        archivalError: null,
      };
    },
  });

  await withWorktreesServer(services, async (baseUrl) => {
    const body = {
      project: 'project-1',
      worktreePath: '/workspace/repo-worktrees/feature-login',
      squash: 'false',
      removeAfterMerge: 'false',
      force: 'false',
      deleteBranch: 'false',
    };
    const mergeResponse = await fetch(`${baseUrl}/api/worktrees/merge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const removeResponse = await fetch(`${baseUrl}/api/worktrees/remove`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(mergeResponse.status, 200);
    assert.equal(removeResponse.status, 200);
  });

  assert.equal(mergeInputs[0].squash, false);
  assert.equal(mergeInputs[0].removeAfterMerge, false);
  assert.equal(removeInputs[0].force, false);
  assert.equal(removeInputs[0].deleteBranch, false);
});

test('start route hands the project and the request text to the start service', async () => {
  const inputs: Array<{ projectPath: string; label?: string | null; name?: string | null }> = [];
  const services = createFakeServices({
    resolveProjectPath: () => '/workspace/repo',
    start: async (input) => {
      inputs.push(input);
      return {
        worktreePath: '/workspace/repo-worktrees/wt-1',
        branch: 'wt/1',
        createdBranch: true,
        project: {
          projectId: 'worktree-project',
          path: '/workspace/repo-worktrees/wt-1',
          fullPath: '/workspace/repo-worktrees/wt-1',
          displayName: 'repo · 메뉴 개선',
          isStarred: false,
          sessions: [],
          sessionMeta: { hasMore: false, total: 0 },
        },
      };
    },
  });

  await withWorktreesServer(services, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/worktrees/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: 'project-1', label: '메뉴 개선' }),
    });
    const payload = await response.json() as { data: { project: { projectId: string } } };

    assert.equal(response.status, 200);
    assert.equal(payload.data.project.projectId, 'worktree-project');

    // A name the person typed travels with it.
    await fetch(`${baseUrl}/api/worktrees/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: 'project-1', label: '메뉴 개선', name: 'menu-fix' }),
    });
  });
  assert.deepEqual(inputs, [
    { projectPath: '/workspace/repo', label: '메뉴 개선', name: null },
    { projectPath: '/workspace/repo', label: '메뉴 개선', name: 'menu-fix' },
  ]);
});

test('status route answers for the project it is asked about', async () => {
  const services = createFakeServices({
    resolveProjectPath: (projectId) => `/workspace/${projectId}`,
    status: async ({ projectPath }) => ({
      linked: true,
      worktreePath: projectPath,
      branch: 'wt/1',
      baseBranch: 'main',
      mainPath: '/workspace/repo',
      ahead: 1,
      behind: 0,
      uncommittedCount: 0,
      changedFileCount: 3,
      merged: false,
    }),
  });

  await withWorktreesServer(services, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/worktrees/status?project=wt-project`);
    const payload = await response.json() as { data: { worktreePath: string; changedFileCount: number } };

    assert.equal(response.status, 200);
    assert.equal(payload.data.worktreePath, '/workspace/wt-project');
    assert.equal(payload.data.changedFileCount, 3);
  });
});

test('fork-session route needs a session id', async () => {
  const forked: string[] = [];
  const services = createFakeServices({
    forkSession: async ({ sessionId }) => {
      forked.push(sessionId);
      throw new AppError('no transcript yet', { code: 'FORK_SOURCE_NOT_READY', statusCode: 409 });
    },
  });

  await withWorktreesServer(services, async (baseUrl) => {
    const missing = await fetch(`${baseUrl}/api/worktrees/fork-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(missing.status, 400);

    const refused = await fetch(`${baseUrl}/api/worktrees/fork-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-1' }),
    });
    assert.equal(refused.status, 409);
  });
  assert.deepEqual(forked, ['session-1']);
});

// naru (2026-11-19): a worktree Claude made keeps the name the sidebar showed for it.
test('open route passes the display name on, and leaves it out when none is given', async () => {
  const opened: Array<{ worktreePath: string; displayName?: string | null }> = [];
  const services = createFakeServices({
    resolveProjectPath: () => '/workspace/repo',
    open: async ({ worktreePath, displayName }) => {
      opened.push({ worktreePath, displayName });
      return {
        projectId: 'wt-project',
        path: worktreePath,
        fullPath: worktreePath,
        displayName: displayName ?? 'repo · codex/x',
        isStarred: false,
        sessions: [],
        sessionMeta: { hasMore: false, total: 0 },
      };
    },
  });

  await withWorktreesServer(services, async (baseUrl) => {
    const named = await fetch(`${baseUrl}/api/worktrees/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: 'project-1', worktreePath: '/workspace/repo-x', displayName: 'repo · x' }),
    });
    const payload = await named.json() as { data: { project: { displayName: string } } };
    assert.equal(named.status, 200);
    assert.equal(payload.data.project.displayName, 'repo · x');

    const plain = await fetch(`${baseUrl}/api/worktrees/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: 'project-1', worktreePath: '/workspace/repo-y', displayName: 42 }),
    });
    assert.equal(plain.status, 200);
  });

  assert.deepEqual(opened, [
    { worktreePath: '/workspace/repo-x', displayName: 'repo · x' },
    { worktreePath: '/workspace/repo-y', displayName: null },
  ]);
});
