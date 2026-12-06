import assert from 'node:assert/strict';

import { test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import DefaultModelSection from '@/modules/settings/tabs/naru/DefaultModelSection';
import { PROVIDER_DEFAULT_MODEL_CHANGED_EVENT } from '@/shared/constants';

/**
 * naru: Settings > Work owns the model a new session starts on.
 *
 * What is worth guarding: the row has to show the default the server reports
 * (not a browser value, which is what made "is this Kiro or the Claude
 * subscription?" unanswerable), a pick has to reach the server, and the open
 * chat has to be told — it reads the same default through the catalog.
 */

const saved: { provider: string; model: string }[] = [];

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
        { value: 'kiro-claude/claude-opus-5-5', label: 'Kiro · Claude Opus 5.5' },
      ],
      DEFAULT: chosen,
    },
  },
});

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      models: async (provider: string) => jsonResponse(
        provider === 'claude'
          ? claudeCatalog('default')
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

  fireEvent.change(claudeRow, { target: { value: 'kiro-claude/claude-opus-5-5' } });

  await waitFor(() => assert.deepEqual(saved, [{ provider: 'claude', model: 'kiro-claude/claude-opus-5-5' }]));
  await waitFor(() => assert.equal((claudeRow as HTMLSelectElement).value, 'kiro-claude/claude-opus-5-5'));
  // The chosen model is named in full, so the row answers "Kiro or Claude?".
  assert.ok(screen.getByText('kiro-claude/claude-opus-5-5'));
  assert.equal(told.length, 1);
});
