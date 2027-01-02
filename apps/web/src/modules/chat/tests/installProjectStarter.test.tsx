import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import { WorkspaceCommandsContext } from '@/shared/context/WorkspaceCommandsContext';
import type { Project } from '@/shared/types';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/modules/chat/modals/ModelLibraryPanel', () => ({ default: () => null }));
vi.mock('@/modules/chat/composer/ModelGroupList', () => ({ default: () => null }));

const { default: ProviderSelectionEmptyState } = await import('@/modules/chat/transcript/ProviderSelectionEmptyState');

const renderScreen = (project: Project, setInput = vi.fn()) => {
  const textarea = document.createElement('textarea');
  document.body.appendChild(textarea);
  const view = render(
    <WorkspaceCommandsContext.Provider value={{ projects: [project], selectedProject: project, startNewChat: () => {}, showChanges: () => {} }}>
      <ProviderSelectionEmptyState
        selectedSession={null}
        currentSessionId={null}
        selectedProject={project}
        provider="claude"
        setProvider={() => {}}
        textareaRef={{ current: textarea }}
        providerModels={{ claude: 'default', codex: 'gpt', cursor: 'auto', opencode: '', gemini: 'auto' }}
        setProviderModel={() => {}}
        providerModelCatalog={{}}
        providerModelActions={{} as never}
        providerModelsLoading={false}
        setInput={setInput}
      />
    </WorkspaceCommandsContext.Provider>,
  );
  return { ...view, textarea, setInput };
};

afterEach(() => {
  document.body.querySelectorAll('textarea').forEach((element) => element.remove());
});

test('shows starter prompts on the auto-seeded naru project before the first chat and fills composer on click', () => {
  const setInput = vi.fn();
  const project: Project = {
    projectId: 'naru-1',
    displayName: 'naru',
    fullPath: '/Users/alice/naru',
    isInstallProject: true,
    sessions: [],
    sessionMeta: { hasMore: false, total: 0 },
  };
  const { container } = renderScreen(project, setInput);

  const starter = container.querySelector('[data-naru="install-project-starter"]');
  assert.ok(starter, 'starter strip is visible on fresh seeded naru project');

  const exploreButton = container.querySelector('[data-naru="install-project-starter-explore"]');
  assert.ok(exploreButton);
  fireEvent.click(exploreButton);
  assert.equal(setInput.mock.calls.length, 1);
  assert.equal(setInput.mock.calls[0][0], 'providerSelection.installProjectStarter.prompts.explore');
});

test('hides starter prompts once a conversation exists or on non-install projects', () => {
  const withSession: Project = {
    projectId: 'naru-1',
    displayName: 'naru',
    fullPath: '/Users/alice/naru',
    isInstallProject: true,
    sessions: [{ id: 's1', summary: 'hello' }],
    sessionMeta: { hasMore: false, total: 1 },
  };
  const first = renderScreen(withSession);
  assert.equal(first.container.querySelector('[data-naru="install-project-starter"]'), null);
  first.unmount();

  const regularProject: Project = {
    projectId: 'proj-2',
    displayName: 'my-app',
    fullPath: '/Users/alice/my-app',
    sessions: [],
    sessionMeta: { hasMore: false, total: 0 },
  };
  const second = renderScreen(regularProject);
  assert.equal(second.container.querySelector('[data-naru="install-project-starter"]'), null);
});
