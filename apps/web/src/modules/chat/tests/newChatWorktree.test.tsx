import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import { WorkspaceCommandsContext } from '@/shared/context/WorkspaceCommandsContext';
import {
  getStartInWorktree,
  getStartInWorktreeName,
  resetStartInWorktree,
  setStartInWorktree,
} from '@/shared/startInWorktree';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import { writeUserPreference } from '@/shared/userSettings';
import type { Project } from '@/shared/types';

/**
 * naru: the new-chat screen offers "work in a new worktree" as a button. Pressed,
 * it becomes a name box: the person may name the worktree or leave that to naru,
 * and is told beforehand which name the branch will get.
 */

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/modules/chat/modals/ModelLibraryPanel', () => ({ default: () => null }));
vi.mock('@/modules/chat/composer/ModelGroupList', () => ({ default: () => null }));

const { default: ProviderSelectionEmptyState } = await import('@/modules/chat/transcript/ProviderSelectionEmptyState');

const repo: Project = { projectId: 'repo', displayName: 'repo', fullPath: '/work/repo', isGitRoot: true };

const renderScreen = (project: Project = repo, provider: 'claude' | 'codex' | 'gemini' | 'cursor' = 'claude') => {
  const textarea = document.createElement('textarea');
  document.body.appendChild(textarea);
  const view = render(
    <WorkspaceCommandsContext.Provider value={{ projects: [project], selectedProject: project, startNewChat: () => {}, showChanges: () => {} }}>
      <ProviderSelectionEmptyState
        selectedSession={null}
        currentSessionId={null}
        selectedProject={project}
        provider={provider}
        setProvider={() => {}}
        textareaRef={{ current: textarea }}
        providerModels={{ claude: 'default', codex: 'gpt', cursor: 'auto', opencode: '', gemini: 'auto' }}
        setProviderModel={() => {}}
        providerModelCatalog={{}}
        providerModelActions={{} as never}
        providerModelsLoading={false}
        setInput={() => {}}
      />
    </WorkspaceCommandsContext.Provider>,
  );
  return { ...view, textarea };
};

afterEach(() => {
  resetStartInWorktree();
  writeUserPreference('uiPreferences', {});
  document.body.querySelectorAll('textarea').forEach((element) => element.remove());
});

test('the button turns into a name box, and nothing is chosen until it is pressed', () => {
  renderScreen();
  assert.equal(getStartInWorktree(), false);
  assert.equal(screen.queryByRole('textbox', { name: 'worktree.newLabel' }), null);

  fireEvent.click(screen.getByRole('button', { name: 'worktree.startNew' }));

  assert.equal(getStartInWorktree(), true);
  const name = screen.getByRole('textbox', { name: 'worktree.newLabel' });
  assert.equal(document.activeElement, name, 'the name box is ready to type in');
  assert.equal(screen.queryByRole('button', { name: 'worktree.startNew' }) === null, true);
});

test('the hint says which name the branch will get', () => {
  renderScreen();
  fireEvent.click(screen.getByRole('button', { name: 'worktree.startNew' }));
  const name = screen.getByRole('textbox', { name: 'worktree.newLabel' });
  const hint = () => document.querySelector('[data-naru="new-chat-worktree-hint"]')?.textContent ?? '';

  assert.ok(hint().includes('worktree.nameHintAuto'));

  fireEvent.change(name, { target: { value: 'menu-fix' } });
  assert.equal(getStartInWorktreeName(), 'menu-fix');
  assert.ok(hint().includes('worktree.nameHintBranch'));

  fireEvent.change(name, { target: { value: '메뉴 개선' } });
  assert.ok(hint().includes('worktree.nameHintDisplayOnly'));
});

test('Enter in the name box moves on to the request instead of sending anything', () => {
  const { textarea } = renderScreen();
  fireEvent.click(screen.getByRole('button', { name: 'worktree.startNew' }));
  const name = screen.getByRole('textbox', { name: 'worktree.newLabel' });
  fireEvent.change(name, { target: { value: 'menu-fix' } });

  fireEvent.keyDown(name, { key: 'Enter' });

  assert.equal(document.activeElement, textarea);
  assert.equal(getStartInWorktreeName(), 'menu-fix');
});

test('the x, or Escape, goes back to starting without a worktree and drops the name', () => {
  renderScreen();
  fireEvent.click(screen.getByRole('button', { name: 'worktree.startNew' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'worktree.newLabel' }), { target: { value: '메뉴 개선' } });

  fireEvent.click(screen.getByRole('button', { name: 'worktree.cancel' }));

  assert.equal(getStartInWorktree(), false);
  assert.equal(getStartInWorktreeName(), '');
  assert.ok(screen.getByRole('button', { name: 'worktree.startNew' }));

  fireEvent.click(screen.getByRole('button', { name: 'worktree.startNew' }));
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'worktree.newLabel' }), { key: 'Escape' });
  assert.equal(getStartInWorktree(), false);
});

test('no button where a worktree cannot be made: not a git checkout, already a worktree, or an AI without the merge procedure', () => {
  const plain = renderScreen({ ...repo, isGitRoot: false });
  assert.equal(screen.queryByRole('button', { name: 'worktree.startNew' }) === null, true);
  plain.unmount();

  const nested = renderScreen({ ...repo, worktreeOf: { projectId: 'other', branch: 'wt/1' } });
  assert.equal(screen.queryByRole('button', { name: 'worktree.startNew' }) === null, true);
  nested.unmount();

  const cursor = renderScreen(repo, 'cursor');
  assert.equal(screen.queryByRole('button', { name: 'worktree.startNew' }) === null, true);
  cursor.unmount();
});

test('Codex and Gemini get the button too: the merge procedure rides in naru\'s shared instructions', () => {
  for (const provider of ['codex', 'gemini'] as const) {
    const view = renderScreen(repo, provider);
    assert.equal(screen.queryByRole('button', { name: 'worktree.startNew' }) !== null, true, provider);
    view.unmount();
  }
});

test('when defaultStartInWorktree is enabled, the chip opens automatically without stealing focus from the composer', () => {
  writeUserPreference('uiPreferences', { defaultStartInWorktree: true });
  const textarea = document.createElement('textarea');
  document.body.appendChild(textarea);
  textarea.focus();

  const view = render(
    <UiPreferencesProvider>
      <WorkspaceCommandsContext.Provider value={{ projects: [repo], selectedProject: repo, startNewChat: () => {}, showChanges: () => {} }}>
        <ProviderSelectionEmptyState
          selectedSession={null}
          currentSessionId={null}
          selectedProject={repo}
          provider="gemini"
          setProvider={() => {}}
          textareaRef={{ current: textarea }}
          providerModels={{ claude: 'default', codex: 'gpt', cursor: 'auto', opencode: '', gemini: 'auto' }}
          setProviderModel={() => {}}
          providerModelCatalog={{}}
          providerModelActions={{} as never}
          providerModelsLoading={false}
          setInput={() => {}}
        />
      </WorkspaceCommandsContext.Provider>
    </UiPreferencesProvider>,
  );

  const name = screen.getByRole('textbox', { name: 'worktree.newLabel' });
  assert.notEqual(document.activeElement, name, 'default-on worktree must not steal focus from the message box');
  assert.equal(getStartInWorktree(true), true);

  // Dismissing the chip cancels only for this conversation; reset restores the saved default.
  fireEvent.click(screen.getByRole('button', { name: 'worktree.cancel' }));
  assert.equal(getStartInWorktree(true), false);
  assert.ok(screen.getByRole('button', { name: 'worktree.startNew' }));

  resetStartInWorktree();
  assert.equal(getStartInWorktree(true), true);
  view.unmount();
});
