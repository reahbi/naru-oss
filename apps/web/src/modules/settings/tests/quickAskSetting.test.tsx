import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import type { AgentSettingsProject } from '@/shared/types';
import { readQuickAskProjectId, writeQuickAskProjectId } from '@/shared/quickAskTarget';
import ShortcutsSettingsTab from '@/modules/settings/tabs/naru/ShortcutsSettingsTab';

const projects = [
  { projectId: 's', name: 'notes', displayName: 'notes', fullPath: '/Users/me/Documents/notes' },
  { projectId: 'n', name: 'naru', displayName: 'naru', fullPath: '/Users/me/naru' },
  { projectId: 'r', name: 'macro', displayName: 'macro', fullPath: 'C:\\macro', computerId: 'office', computerName: 'Office PC' },
] as unknown as AgentSettingsProject[];

beforeEach(async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 200 }));
  await i18n.changeLanguage('ko');
});

afterEach(() => {
  writeQuickAskProjectId(null);
  vi.restoreAllMocks();
});

test('Settings > Shortcuts: quick ask sends to the open project by default and the choice is saved', async () => {
  render(<ShortcutsSettingsTab projects={projects} />);
  const select = await screen.findByLabelText('보낼 프로젝트') as HTMLSelectElement;
  assert.equal(select.value, '');
  assert.deepEqual(Array.from(select.options).map((option) => option.textContent), ['지금 열린 프로젝트 (기본)', 'notes', 'naru', 'macro · Office PC']);

  fireEvent.change(select, { target: { value: 'r' } });
  assert.equal(readQuickAskProjectId(), 'r');
  assert.equal(select.value, 'r');

  fireEvent.change(select, { target: { value: '' } });
  assert.equal(readQuickAskProjectId(), null);
});
