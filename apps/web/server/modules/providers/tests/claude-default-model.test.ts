import assert from 'node:assert/strict';
import test from 'node:test';

import { mapCliOptionsToSDK } from '@/modules/providers/list/claude/claude-runtime.provider.js';

// naru: the 'default' model must not be passed to the SDK, otherwise it overrides
// the model a project sets in its .claude/settings.json.
test('the default model is left to Claude Code settings', () => {
  assert.equal('model' in mapCliOptionsToSDK({ model: 'default' }), false);
  assert.equal('model' in mapCliOptionsToSDK({}), false);
});

test('an explicitly chosen model is still passed through', () => {
  assert.equal(mapCliOptionsToSDK({ model: 'opus' }).model, 'opus');
});
