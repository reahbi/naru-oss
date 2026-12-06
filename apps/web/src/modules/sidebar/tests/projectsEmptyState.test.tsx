import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { test, vi } from 'vitest';

import SidebarProjectsState from '@/modules/sidebar/SidebarProjectsState';

/**
 * naru: an install whose only registered project was archived shows an empty
 * project list. Stock CloudCLI told the user to run the Claude CLI in a folder,
 * which does nothing here — naru lists registered folders only — and said
 * nothing about the archive, so the project looked lost (seen on
 * DESKTOP-ABC1234: 8 known folders, 1 registered, that one archived).
 */

const LABELS: Record<string, string> = {
  'projects.noProjects': 'No projects found',
  'projects.addProjectHint': 'naru only lists folders you added. Use the folder icon above to add one.',
  'projects.archivedHint': 'Archived workspaces are not listed here.',
  'projects.openArchive': 'Open the archive',
  'projects.noMatchingProjects': 'No matching projects',
  'projects.tryDifferentSearch': 'Try adjusting your search term',
};

const t = ((key: string, fallback?: string) => LABELS[key] ?? fallback ?? key) as unknown as TFunction;

test('the empty list says how projects get here and offers the archive', () => {
  const onShowArchived = vi.fn();
  render(
    <SidebarProjectsState
      isLoading={false}
      loadingProgress={null}
      projectsCount={0}
      filteredProjectsCount={0}
      onShowArchived={onShowArchived}
      t={t}
    />,
  );

  screen.getByText(LABELS['projects.noProjects']);
  screen.getByText(LABELS['projects.addProjectHint']);
  screen.getByText(LABELS['projects.archivedHint']);
  assert.equal(screen.queryByText(/Claude CLI/), null);

  fireEvent.click(screen.getByRole('button', { name: LABELS['projects.openArchive'] }));
  assert.equal(onShowArchived.mock.calls.length, 1);
});

test('without a way to the archive the button is left out', () => {
  render(
    <SidebarProjectsState isLoading={false} loadingProgress={null} projectsCount={0} filteredProjectsCount={0} t={t} />,
  );

  screen.getByText(LABELS['projects.addProjectHint']);
  assert.equal(screen.queryByText(LABELS['projects.openArchive']), null);
});

test('a filter that matches nothing still says so, not that there are no projects', () => {
  render(
    <SidebarProjectsState
      isLoading={false}
      loadingProgress={null}
      projectsCount={4}
      filteredProjectsCount={0}
      onShowArchived={vi.fn()}
      t={t}
    />,
  );

  screen.getByText(LABELS['projects.noMatchingProjects']);
  assert.equal(screen.queryByText(LABELS['projects.openArchive']), null);
});
