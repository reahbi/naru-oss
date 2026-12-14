import assert from 'node:assert/strict';

import { test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import SchedulesSettingsTab from '@/modules/settings/tabs/naru/SchedulesSettingsTab';
import ScheduleForm from '@/modules/schedules/ScheduleForm';

/**
 * naru (2026-12-10, specs/everyday-flow.md §5.4.1): Settings › Schedules picks the 1st and 2nd model, and a
 * new schedule on the schedule screen can name its own. What is worth guarding: a pick reaches the server
 * as { provider, model } (models of every AI in one list), and the form sends the model only when one is picked.
 */

const savedSettings: unknown[] = [];
const created: Array<Record<string, unknown>> = [];

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

const catalogs: Record<string, unknown> = {
  claude: { OPTIONS: [{ value: 'opus[1m]', label: 'Opus (1M context)' }, { value: 'sonnet', label: 'Sonnet' }], DEFAULT: 'opus[1m]' },
  gemini: { OPTIONS: [{ value: 'gemini-4-neon', label: 'Gemini 4 Neon' }], DEFAULT: 'gemini-4-neon' },
};

vi.mock('@/shared/api', () => ({
  authenticatedFetch: async () => jsonResponse({ where: 'none', overrides: {} }),
  api: {
    providers: {
      models: async (provider: string) => jsonResponse({ success: true, data: { models: catalogs[provider] ?? { OPTIONS: [], DEFAULT: '' } } }),
    },
    projects: async () => jsonResponse([{ name: 'naru', displayName: 'naru', fullPath: '/work/naru' }]),
    scheduledMessages: {
      settings: async () => jsonResponse({ success: true, data: { primary: null, fallback: null } }),
      saveSettings: async (body: unknown) => {
        savedSettings.push(body);
        return jsonResponse({ success: true, data: body });
      },
      createInNewChat: async (body: Record<string, unknown>) => {
        created.push(body);
        return jsonResponse({ success: true, data: { id: 's1' } }, 201);
      },
    },
  },
}));

test('the 1st and 2nd model are picked from every AI\'s models and saved together', async () => {
  render(<SchedulesSettingsTab />);
  const primary = await screen.findByLabelText('1st model') as HTMLSelectElement;
  await waitFor(() => assert.equal(primary.disabled, false));
  await waitFor(() => assert.ok(screen.getAllByRole('option', { name: 'Gemini 4 Neon' }).length > 0));
  assert.equal(primary.value, '', 'nothing set: the conversation\'s own model');

  fireEvent.change(primary, { target: { value: 'gemini::gemini-4-neon' } });
  await waitFor(() => assert.deepEqual(savedSettings.at(-1), { primary: { provider: 'gemini', model: 'gemini-4-neon' }, fallback: null }));

  fireEvent.change(screen.getByLabelText('2nd model'), { target: { value: 'claude::sonnet' } });
  await waitFor(() => assert.deepEqual(savedSettings.at(-1), {
    primary: { provider: 'gemini', model: 'gemini-4-neon' },
    fallback: { provider: 'claude', model: 'sonnet' },
  }));

  fireEvent.change(primary, { target: { value: '' } });
  await waitFor(() => assert.deepEqual(savedSettings.at(-1), { primary: null, fallback: { provider: 'claude', model: 'sonnet' } }));
});

test('a new schedule sends the model picked on the form, and none when left on the default', async () => {
  const { unmount } = render(<ScheduleForm editing={null} onDone={() => {}} />);
  fireEvent.change(await screen.findByLabelText('What to do'), { target: { value: 'Read the news' } });
  await waitFor(() => assert.equal((screen.getByLabelText('Project') as HTMLSelectElement).value, '/work/naru'));
  fireEvent.click(screen.getByRole('button', { name: 'Create schedule' }));
  await waitFor(() => assert.equal(created.length, 1));
  assert.equal('modelChoice' in created[0], false, 'Settings › Schedules decides');
  unmount();

  render(<ScheduleForm editing={null} onDone={() => {}} />);
  fireEvent.change(await screen.findByLabelText('What to do'), { target: { value: 'Read the news' } });
  await waitFor(() => assert.ok(screen.getAllByRole('option', { name: 'Claude Sonnet' }).length > 0));
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'claude::sonnet' } });
  await waitFor(() => assert.equal((screen.getByLabelText('Project') as HTMLSelectElement).value, '/work/naru'));
  fireEvent.click(screen.getByRole('button', { name: 'Create schedule' }));
  await waitFor(() => assert.equal(created.length, 2));
  assert.deepEqual(created[1].modelChoice, { provider: 'claude', model: 'sonnet' });
});
