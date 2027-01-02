import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyClaudeFastMode,
  resolveClaudeFastMode,
} from '@/modules/providers/list/claude/claude-runtime.provider.js';
import { buildWarmFingerprint, diffWarmFingerprint } from '@/shared/claude-warm-hold.js';

const catalog = {
  OPTIONS: [
    { value: 'opus', label: 'Opus', claudeFast: { default: false, chosen: true } },
    { value: 'sonnet', label: 'Sonnet', claudeFast: { default: false } },
    { value: 'haiku', label: 'Haiku' },
    { value: 'gateway/claude-opus-5-5', label: 'Gateway · Claude Opus 5.5' },
  ],
  DEFAULT: 'opus',
};

test('resolveClaudeFastMode prefers session choice, falls back to Settings choice, and ignores unsupported or gateway models', () => {
  assert.equal(resolveClaudeFastMode('opus', undefined, catalog), true);
  assert.equal(resolveClaudeFastMode('opus', false, catalog), false);
  assert.equal(resolveClaudeFastMode('sonnet', undefined, catalog), undefined);
  assert.equal(resolveClaudeFastMode('sonnet', true, catalog), true);
  assert.equal(resolveClaudeFastMode('haiku', true, catalog), undefined);
  assert.equal(resolveClaudeFastMode('gateway/claude-opus-5-5', true, catalog), undefined);
});

test('applyClaudeFastMode writes fastMode onto sdkOptions.settings without clobbering existing settings', () => {
  const sdkOptions: { settings?: Record<string, unknown> } = { settings: { ultracode: true } };
  applyClaudeFastMode(sdkOptions, undefined);
  assert.deepEqual(sdkOptions.settings, { ultracode: true });

  applyClaudeFastMode(sdkOptions, true);
  assert.deepEqual(sdkOptions.settings, { ultracode: true, fastMode: true });

  applyClaudeFastMode(sdkOptions, false);
  assert.deepEqual(sdkOptions.settings, { ultracode: true, fastMode: false });
});

test('warm fingerprint detects claudeFast mode changes', () => {
  const base = buildWarmFingerprint({ model: 'opus', effort: 'high', claudeFast: false, permissionMode: 'default', cwd: '/tmp' }, 1);
  const enabled = buildWarmFingerprint({ model: 'opus', effort: 'high', claudeFast: true, permissionMode: 'default', cwd: '/tmp' }, 1);
  assert.equal(diffWarmFingerprint(base, enabled), 'fast_mode_changed');
  assert.equal(diffWarmFingerprint(base, base), null);
});
