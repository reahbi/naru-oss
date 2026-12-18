import assert from 'node:assert/strict';
import test from 'node:test';

import { mapPermissionModeToCodexOptions } from '@/modules/providers/list/codex/codex-runtime.provider.js';
import { acpModeFor } from '@/modules/providers/list/gemini/gemini-runtime.provider.js';

// codex-parity G2 · G23: plan mode (and the quick-ask side chat that runs in it)
// must not write, whatever the "skip permissions" switch says.

test('Codex plan mode is a read-only sandbox that never stops to ask', () => {
  assert.deepEqual(mapPermissionModeToCodexOptions('plan'), { sandboxMode: 'read-only', approvalPolicy: 'never' });
});

test('Codex keeps its other modes', () => {
  assert.equal(mapPermissionModeToCodexOptions('bypassPermissions').sandboxMode, 'danger-full-access');
  assert.equal(mapPermissionModeToCodexOptions('acceptEdits').sandboxMode, 'workspace-write');
  assert.equal(mapPermissionModeToCodexOptions('default').approvalPolicy, 'on-request');
});

test('agy plan mode stays plan even when bypassing', () => {
  assert.equal(acpModeFor('plan', true), 'plan');
  assert.equal(acpModeFor('plan', false), 'plan');
  assert.equal(acpModeFor('default', true), 'auto');
  assert.equal(acpModeFor('bypassPermissions', false), 'auto');
  assert.equal(acpModeFor('acceptEdits', false), 'accept-edits');
});
