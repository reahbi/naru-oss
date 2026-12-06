import assert from 'node:assert/strict';

import { test } from 'vitest';

import { showsLoadingScreen } from '@/modules/project-workspace/workspaceLoading';

// naru (startup-speed S3): a conversation opened by its address shows as soon as
// its own lookup picked the project, not after the whole sidebar list arrived.
test('the loading screen covers the main area only while nothing is selected', () => {
  assert.equal(showsLoadingScreen(true, null), true);
  assert.equal(showsLoadingScreen(true, { projectId: 'p1' }), false);
  assert.equal(showsLoadingScreen(false, null), false);
  assert.equal(showsLoadingScreen(false, { projectId: 'p1' }), false);
});
