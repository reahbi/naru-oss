import assert from 'node:assert/strict';

import { test } from 'vitest';

import type { Project } from '@/shared/types';
import { mergeProjectSelectionMetadata } from '@/modules/project-workspace/utils/projectSelectionMetadata';

const selectedProject: Project = {
  projectId: 'project-1',
  displayName: 'Project One',
  fullPath: '/workspace/project-one',
  path: '/workspace/project-one',
  isStarred: false,
  sessions: [{ id: 'session-1', summary: 'Original session' }],
  sessionMeta: { total: 1, hasMore: false },
  taskmaster: { hasTaskmaster: true, status: 'ready' },
};

test('keeps selected-project identity when only sidebar sessions change', () => {
  const sidebarProject: Project = {
    ...selectedProject,
    sessions: [{ id: 'session-2', summary: 'New sidebar session' }],
    sessionMeta: { total: 2, hasMore: false },
  };
  const result = mergeProjectSelectionMetadata(selectedProject, sidebarProject);

  assert.equal(result, selectedProject);
});

test('updates workspace metadata without replacing selected-project sessions', () => {
  const result = mergeProjectSelectionMetadata(selectedProject, {
    ...selectedProject,
    displayName: 'Renamed Project',
    isStarred: true,
  });

  assert.notEqual(result, selectedProject);
  assert.equal(result.displayName, 'Renamed Project');
  assert.equal(result.isStarred, true);
  assert.equal(result.sessions, selectedProject.sessions);
  assert.equal(result.sessionMeta, selectedProject.sessionMeta);
});

test('keeps taskmaster metadata when a realtime project snapshot omits it', () => {
  const result = mergeProjectSelectionMetadata(selectedProject, {
    projectId: selectedProject.projectId,
    displayName: selectedProject.displayName,
    fullPath: selectedProject.fullPath,
    path: selectedProject.path,
    isStarred: selectedProject.isStarred,
  });

  assert.equal(result, selectedProject);
  assert.equal(result.taskmaster, selectedProject.taskmaster);
});

// naru: a selection made before the list arrived (e.g. opened from /session/<id>)
// picks up the owning computer and the kanban auto-complete switch from the list.
test('naru fields from the refreshed list reach the selected project', () => {
  const current = { projectId: 'p1', displayName: 'naru-scratch', fullPath: '/w', path: '/w' } as Project;
  const merged = mergeProjectSelectionMetadata(current, { ...current, computerId: 'win-1', computerName: 'DESKTOP', autoCompleteCards: true });
  assert.equal(merged.computerId, 'win-1');
  assert.equal(merged.computerName, 'DESKTOP');
  assert.equal(merged.autoCompleteCards, true);
  assert.equal(mergeProjectSelectionMetadata(merged, { ...merged }), merged, 'nothing changed: same object');
});

test('learns whose worktree the selected project is when a later list says so', () => {
  // The project first arrived over the websocket, which does not say.
  const result = mergeProjectSelectionMetadata(selectedProject, {
    ...selectedProject,
    isGitRoot: true,
    worktreeOf: { projectId: 'repository', branch: 'wt/1' },
  });

  assert.notEqual(result, selectedProject);
  assert.deepEqual(result.worktreeOf, { projectId: 'repository', branch: 'wt/1' });
  assert.equal(result.isGitRoot, true);
  assert.equal(result.sessions, selectedProject.sessions);
});

test('keeps the worktree link when a realtime snapshot omits it, and drops it when a list says null', () => {
  const worktree: Project = { ...selectedProject, isGitRoot: true, worktreeOf: { projectId: 'repository', branch: 'wt/1' } };
  const snapshot = {
    projectId: worktree.projectId,
    displayName: worktree.displayName,
    fullPath: worktree.fullPath,
    path: worktree.path,
    isStarred: worktree.isStarred,
  };

  assert.equal(mergeProjectSelectionMetadata(worktree, snapshot), worktree);
  assert.equal(mergeProjectSelectionMetadata(worktree, { ...snapshot, worktreeOf: null }).worktreeOf, null);
});
