import assert from 'node:assert/strict';
import test from 'node:test';

import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { createProviderRuntimeService } from '@/modules/providers/services/provider-runtime.service.js';
import type { IProvider, IProviderRuntime } from '@/shared/interfaces.js';
import type { LLMProvider } from '@/shared/types.js';

function createRuntime(overrides: Partial<IProviderRuntime> = {}): IProviderRuntime {
  return {
    async run() {
      return undefined;
    },
    abort() {
      return false;
    },
    ...overrides,
  };
}

function createProvider(id: LLMProvider, runtime: IProviderRuntime): IProvider {
  return {
    id,
    runtime,
    auth: {
      async getStatus() {
        return {
          provider: id,
          installed: true,
          authenticated: true,
          method: 'test',
          details: {},
        };
      },
    },
    sessions: {
      normalizeMessage(raw: unknown, sessionId: string | null) {
        return [{ kind: 'assistant', content: String(raw), sessionId, provider: id }];
      },
      async fetchHistory() {
        return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
      },
    },
  } as unknown as IProvider;
}

function createService(providers: IProvider[], chosenEfforts: Record<string, string> = {}) {
  const providerMap = new Map(providers.map((provider) => [provider.id, provider]));
  return createProviderRuntimeService({
    listProviders: () => providers,
    resolveProvider(providerName) {
      const provider = providerMap.get(providerName as LLMProvider);
      if (!provider) {
        throw new Error(`Missing provider: ${providerName}`);
      }
      return provider;
    },
    resolveProviderSessionId: (sessionId) => sessionId ? `native-${sessionId}` : null,
    async resolveResumeModel(_provider, _sessionId, requestedModel) {
      return requestedModel?.trim() || undefined;
    },
    async getProviderModels() {
      return {
        OPTIONS: [],
        DEFAULT: 'default-model',
      };
    },
    async resolveTurnEffort(_provider, model, requested) {
      const asked = typeof requested === 'string' ? requested.trim() : '';
      if (asked && asked !== 'default') return asked;
      return model ? chosenEfforts[model] : undefined;
    },
  });
}

test('providerRegistry owns one runtime for every registered provider', () => {
  const providers = providerRegistry.listProviders();

  assert.deepEqual(providers.map((provider) => provider.id), [
    'claude',
    'codex',
    'cursor',
    'opencode',
    'gemini',
  ]);
  assert.equal(providers.every((provider) => typeof provider.runtime.run === 'function'), true);
  assert.equal(providers.every((provider) => typeof provider.runtime.abort === 'function'), true);
});

test('dispatches runs and aborts through the runtime owned by providerRegistry', async () => {
  const calls: unknown[][] = [];
  const runtime = createRuntime({
    async run(command, options, writer, context) {
      calls.push(['run', command, options, writer]);
      assert.equal(context.resolveProviderSessionId('session-1'), 'native-session-1');
      assert.equal(await context.resolveResumeModel('session-1', 'sonnet'), 'sonnet');
      assert.deepEqual(await context.getProviderModels(), { OPTIONS: [], DEFAULT: 'default-model' });
      assert.equal(context.normalizeMessage('hello', 'session-1')[0]?.provider, 'claude');
      assert.equal(await context.isProviderInstalled(), true);
      return 'complete';
    },
    async abort(sessionId) {
      calls.push(['abort', sessionId]);
      return true;
    },
  });
  const service = createService([createProvider('claude', runtime)]);
  const writer = { send() {} };

  assert.equal(service.hasRuntime('claude'), true);
  assert.equal(service.hasRuntime('unknown'), false);
  assert.equal(await service.getRunner('claude')('hello', { model: 'sonnet' }, writer), 'complete');
  assert.equal(await service.abort('claude', 'session-1'), true);
  assert.deepEqual(calls, [
    ['run', 'hello', { model: 'sonnet' }, writer],
    ['abort', 'session-1'],
  ]);
});

test('a turn on Default effort runs at the level chosen in Settings for its model', async () => {
  const seen: unknown[] = [];
  const runtime = createRuntime({
    async run(_command, options) {
      seen.push(options.effort);
      return 'complete';
    },
  });
  const service = createService([createProvider('claude', runtime)], { 'default-model': 'xhigh', sonnet: 'low' });
  const writer = { send() {} };
  const run = service.getRunner('claude');

  // No model named: the catalog default's chosen level.
  await run('a', { effort: 'default' }, writer);
  // A named model uses its own chosen level; no effort at all counts as Default.
  await run('b', { model: 'sonnet' }, writer);
  // A level picked in the chat wins.
  await run('c', { model: 'sonnet', effort: 'max' }, writer);
  // A model with nothing chosen stays on the maker's default.
  await run('d', { model: 'haiku', effort: 'default' }, writer);

  assert.deepEqual(seen, ['xhigh', 'low', 'max', 'default']);
});

test('routes permission decisions through provider-owned runtime capabilities', () => {
  const decisions: unknown[][] = [];
  const claudeRuntime = createRuntime({
    permissions: {
      resolve(requestId, decision) {
        decisions.push([requestId, decision]);
      },
      listPending(sessionId) {
        return [{ requestId: 'request-1', sessionId }];
      },
    },
  });
  const service = createService([
    createProvider('claude', claudeRuntime),
    createProvider('cursor', createRuntime()),
  ]);
  const decision = { allow: true, message: 'approved' };

  service.resolveToolApproval('request-1', decision);

  assert.deepEqual(decisions, [['request-1', decision]]);
  assert.deepEqual(service.getPendingApprovalsForSession('session-1'), [
    { requestId: 'request-1', sessionId: 'session-1' },
  ]);
});

// codex-parity G4: "내 차례", the secretary and the morning brief count every AI's waiting card.
test('conversations waiting on the user come from every AI, once each', () => {
  const gate = (ids: string[]) => ({ resolve() {}, listPending: () => [], listSessions: () => ids });
  const service = createService([
    createProvider('claude', createRuntime({ permissions: gate(['c1', 'shared']) } as never)),
    createProvider('codex', createRuntime({ permissions: gate(['x1', 'shared']) } as never)),
    createProvider('gemini', createRuntime({ permissions: gate(['g1']) } as never)),
    createProvider('cursor', createRuntime()),
  ]);
  assert.deepEqual(service.listSessionsAwaitingApproval().sort(), ['c1', 'g1', 'shared', 'x1']);
});
