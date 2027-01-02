import assert from 'node:assert/strict';
import test from 'node:test';

import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import { CODEX_PREDEFINED_MODELS } from '@/modules/providers/list/codex/codex-models.provider.js';
import { CURSOR_PREDEFINED_MODELS } from '@/modules/providers/list/cursor/cursor-models.provider.js';
import { GEMINI_PREDEFINED_MODELS } from '@/modules/providers/list/gemini/gemini-models.provider.js';
import { OPENCODE_PREDEFINED_MODELS } from '@/modules/providers/list/opencode/opencode-models.provider.js';
import {
  EDITION_DEFAULT_PERMISSION_MODE,
  providerCapabilitiesService,
  resolveDefaultPermissionMode,
} from '@/modules/providers/services/provider-capabilities.service.js';
import type { LLMProvider, ProviderModelsDefinition } from '@/shared/types.js';

/**
 * The full curated catalogs, before OpenCode narrows its list to the upstream
 * providers a machine has connected.
 */
const CURATED_CATALOGS: Record<LLMProvider, ProviderModelsDefinition> = {
  claude: CLAUDE_PREDEFINED_MODELS,
  codex: CODEX_PREDEFINED_MODELS,
  cursor: CURSOR_PREDEFINED_MODELS,
  opencode: OPENCODE_PREDEFINED_MODELS,
  gemini: GEMINI_PREDEFINED_MODELS,
};

test('capability effort levels cover every level a curated model declares', () => {
  // Custom models may declare only these levels, so a level added to a curated
  // model has to be added here too, or users could not give it to their own.
  for (const [provider, catalog] of Object.entries(CURATED_CATALOGS) as Array<[LLMProvider, ProviderModelsDefinition]>) {
    const { effortLevels, supportsEffort } = providerCapabilitiesService.getProviderCapabilities(provider);

    assert.equal(supportsEffort, effortLevels.length > 0, `${provider}: supportsEffort disagrees with effortLevels`);
    assert.equal(new Set(effortLevels).size, effortLevels.length, `${provider}: effortLevels lists a level twice`);

    const declaredLevels = new Set(
      catalog.OPTIONS.flatMap((option) => option.effort?.values.map((level) => level.value) ?? []),
    );
    const missingLevels = [...declaredLevels].filter((level) => !effortLevels.includes(level));
    assert.deepEqual(missingLevels, [], `${provider}: effortLevels misses curated levels`);
  }
});

test('claude: new chats start in edition default permission mode and every mode stays selectable', () => {
  const claude = providerCapabilitiesService.getProviderCapabilities('claude');
  assert.equal(claude.defaultPermissionMode, EDITION_DEFAULT_PERMISSION_MODE);
  assert.ok(claude.permissionModes.includes(claude.defaultPermissionMode));
  assert.ok(claude.permissionModes.includes('default'));
});

test('gemini: new chats start in edition default permission mode and expose 1M token usage and effort support', () => {
  const gemini = providerCapabilitiesService.getProviderCapabilities('gemini');
  assert.equal(gemini.defaultPermissionMode, EDITION_DEFAULT_PERMISSION_MODE);
  assert.ok(gemini.permissionModes.includes('default'));
  assert.ok(gemini.permissionModes.includes('auto'));
  assert.ok(gemini.permissionModes.includes('acceptEdits'));
  assert.ok(gemini.permissionModes.includes('plan'));
  assert.equal(gemini.supportsTokenUsage, true);
  assert.equal(gemini.supportsEffort, true);
  assert.deepEqual(gemini.effortLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
});

test('codex: new chats start in edition default permission mode, every mode stays selectable', () => {
  const codex = providerCapabilitiesService.getProviderCapabilities('codex');
  assert.equal(codex.defaultPermissionMode, EDITION_DEFAULT_PERMISSION_MODE);
  // codex-parity G6 + Codex 0.180+: auto = auto_review, plan = Codex's own plan mode in a read-only sandbox.
  assert.deepEqual(codex.permissionModes, ['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan']);
});

test('resolveDefaultPermissionMode honors NARU_DEFAULT_PERMISSION_MODE and falls back safely', () => {
  assert.equal(resolveDefaultPermissionMode({}), EDITION_DEFAULT_PERMISSION_MODE);
  assert.equal(resolveDefaultPermissionMode({ NARU_DEFAULT_PERMISSION_MODE: 'default' }), 'default');
  assert.equal(resolveDefaultPermissionMode({ NARU_DEFAULT_PERMISSION_MODE: 'acceptEdits' }), 'acceptEdits');
  assert.equal(resolveDefaultPermissionMode({ NARU_DEFAULT_PERMISSION_MODE: 'bypassPermissions' }), 'bypassPermissions');
  assert.equal(resolveDefaultPermissionMode({ NARU_DEFAULT_PERMISSION_MODE: 'invalidMode' }), EDITION_DEFAULT_PERMISSION_MODE);
});
