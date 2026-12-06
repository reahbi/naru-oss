import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import ScheduleForm from '@/modules/schedules/ScheduleForm';
import { api } from '@/shared/api';
import { WorkspaceCommandsContext } from '@/shared/context/WorkspaceCommandsContext';
import type { Project } from '@/shared/types';

const projects = [
  { projectId: 'a', displayName: 'first', fullPath: '/first' },
  { projectId: 'b', displayName: 'open-one', fullPath: '/open' },
] as Project[];

const ok = (data: unknown) => ({ ok: true, json: async () => data }) as unknown as Response;

beforeEach(async () => {
  await i18n.changeLanguage('ko');
  vi.spyOn(api, 'projects').mockResolvedValue(ok(projects));
});

afterEach(() => {
  vi.restoreAllMocks();
});

const form = () => (
  <WorkspaceCommandsContext.Provider value={{ projects, selectedProject: projects[1], startNewChat: () => undefined, showChanges: () => undefined }}>
    <ScheduleForm editing={null} onDone={() => undefined} />
  </WorkspaceCommandsContext.Provider>
);

test('a new schedule starts on the project that is open, not the first in the list', async () => {
  render(form());
  await waitFor(() => assert.equal((screen.getByLabelText('프로젝트') as HTMLSelectElement).value, '/open'));
});

test('the chosen repeat is the highlighted one, and 매주 adds its day', () => {
  render(form());
  const weekly = screen.getByRole('radio', { name: '매주' });
  fireEvent.click(weekly);
  assert.equal(weekly.getAttribute('aria-checked'), 'true');
  assert.equal(screen.getByRole('radio', { name: '평일' }).getAttribute('aria-checked'), 'false');
  assert.ok(screen.getByLabelText('요일'));
});
