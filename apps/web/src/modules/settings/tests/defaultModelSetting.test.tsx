import assert from 'node:assert/strict';

import { test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import DefaultModelSection from '@/modules/settings/tabs/naru/DefaultModelSection';
import { notifyProviderModelsChanged, PROVIDER_DEFAULT_MODEL_CHANGED_EVENT } from '@/shared/constants';

/**
 * naru: Settings > Work owns the model a new session starts on.
 *
 * What is worth guarding: the row has to show the default the server reports
 * (not a browser value, which is what made "is this the gateway or the Claude
 * subscription?" unanswerable), a pick has to reach the server, and the open
 * chat has to be told — it reads the same default through the catalog.
 */

const saved: { provider: string; model: string }[] = [];
let codexCatalog: { OPTIONS: { value: string; label: string }[]; DEFAULT: string } = { OPTIONS: [], DEFAULT: '' };

const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { 'Content-Type': 'application/json' },
});

const claudeCatalog = (chosen: string) => ({
  success: true,
  data: {
    models: {
      OPTIONS: [
        { value: 'default', label: 'Default (recommended)' },
        { value: 'gateway/claude-opus-5-5', label: 'Gateway · Claude Opus 5.5' },
      ],
      DEFAULT: chosen,
    },
  },
});

vi.mock('@/shared/api', () => ({
  // The "this computer only" badge asks the server which settings differ here.
  authenticatedFetch: async () => jsonResponse({ success: true, data: {} }),
  api: {
    providers: {
      // Answers with what was last saved, as the server does: a pick tells every
      // open copy of the section to read the default again.
      models: async (provider: string) => jsonResponse(
        provider === 'claude'
          ? claudeCatalog(saved.at(-1)?.model ?? 'default')
          : provider === 'codex'
            ? { success: true, data: { models: codexCatalog } }
            : { success: true, data: { models: { OPTIONS: [], DEFAULT: '' } } },
      ),
      setDefaultModel: async (provider: string, model: string) => {
        saved.push({ provider, model });
        return jsonResponse(claudeCatalog(model));
      },
    },
  },
}));

test('Settings records the model new sessions start on and tells the open chat', async () => {
  const told: Event[] = [];
  window.addEventListener(PROVIDER_DEFAULT_MODEL_CHANGED_EVENT, (event) => told.push(event));

  render(<DefaultModelSection />);

  const claudeRow = await screen.findByLabelText('Claude default model');
  await waitFor(() => assert.equal((claudeRow as HTMLSelectElement).value, 'default'));
  // A provider with nothing to offer cannot be set to a model that does not exist.
  assert.equal((screen.getByLabelText('Cursor default model') as HTMLSelectElement).disabled, true);

  fireEvent.change(claudeRow, { target: { value: 'gateway/claude-opus-5-5' } });

  await waitFor(() => assert.deepEqual(saved, [{ provider: 'claude', model: 'gateway/claude-opus-5-5' }]));
  await waitFor(() => assert.equal((claudeRow as HTMLSelectElement).value, 'gateway/claude-opus-5-5'));
  // The chosen model is named in full, so the row answers "gateway or Claude?".
  assert.ok(screen.getByText('gateway/claude-opus-5-5'));
  assert.equal(told.length, 1);
});

test('The top card shows the AI new chats start on with only that AI\'s model; an AI tab shows only its own', async () => {
  cleanup();
  const { unmount } = render(<DefaultModelSection mode="newChat" />);
  assert.ok(await screen.findByLabelText('AI new chats start on'));
  assert.ok(await screen.findByLabelText('Claude default model'));
  // Other AIs' models stay in their own tabs, so the top card never changes with the tab.
  assert.equal(screen.queryByLabelText('Codex default model'), null);
  unmount();

  render(<DefaultModelSection providers={['codex']} />);
  assert.ok(await screen.findByLabelText('Codex default model'));
  // The AI new chats start on is chosen once, above the tabs.
  assert.equal(screen.queryByLabelText('AI new chats start on'), null);
  assert.equal(screen.queryByLabelText('Claude default model'), null);
});

test('reloads the model catalog immediately when provider models change after login', async () => {
  cleanup();
  codexCatalog = {
    OPTIONS: [{ value: 'gpt-6-luna', label: 'GPT-6 Luna' }],
    DEFAULT: 'gpt-6-luna',
  };
  render(<DefaultModelSection providers={['codex']} />);
  const codexRow = await screen.findByLabelText('Codex default model');
  await waitFor(() => assert.equal((codexRow as HTMLSelectElement).value, 'gpt-6-luna'));

  codexCatalog = {
    OPTIONS: [
      { value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
      { value: 'gpt-6-luna', label: 'GPT-6 Luna' },
    ],
    DEFAULT: 'gpt-6.3-astra',
  };
  notifyProviderModelsChanged('codex');

  await waitFor(() => assert.equal((codexRow as HTMLSelectElement).value, 'gpt-6.3-astra'));
  assert.ok(screen.getByText('GPT-6.3 Astra'));
});
