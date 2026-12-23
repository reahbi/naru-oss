import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';
import type { KeyboardEvent } from 'react';

import '@/modules/i18n';
import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import { readPermissionModeDefault, writePermissionModeDefault } from '@/shared/composerDefaults';
import { writeUserPreference } from '@/shared/userSettings';
import type { PermissionMode, Project, ProjectSession } from '@/shared/types';

const PROJECT: Project = { projectId: 'project-1', displayName: 'Project One', fullPath: '/tmp/project-one' };
const SESSION: ProjectSession = { id: 'session-1' };

const createTabEvent = (overrides: Partial<KeyboardEvent<HTMLTextAreaElement>> = {}) => {
  let defaultPrevented = false;
  return {
    event: {
      key: 'Tab',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      preventDefault: () => {
        defaultPrevented = true;
      },
      ...overrides,
    } as unknown as KeyboardEvent<HTMLTextAreaElement>,
    wasPrevented: () => defaultPrevented,
  };
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

test('bare Tab does not cycle permission mode, while Shift+Tab does', () => {
  let cycled = 0;
  const view = renderHook(() =>
    useChatComposerState({
      selectedProject: PROJECT,
      selectedSession: SESSION,
      currentSessionId: SESSION.id,
      provider: 'gemini',
      permissionMode: 'bypassPermissions',
      cyclePermissionMode: () => { cycled += 1; },
      resolvePermissionModeForProvider: () => 'bypassPermissions' as PermissionMode,
      currentProviderModel: 'gemini-4-neon',
      currentProviderEffort: 'high',
      isLoading: false,
      canAbortSession: false,
      tokenBudget: null,
      sendMessage: () => undefined,
      scrollToBottom: () => undefined,
      addMessage: () => undefined,
      setIsUserScrolledUp: () => undefined,
      setPendingPermissionRequests: () => undefined,
    }),
  );

  const bareTab = createTabEvent({ shiftKey: false });
  act(() => {
    view.result.current.handleKeyDown(bareTab.event);
  });
  assert.equal(cycled, 0);
  assert.equal(bareTab.wasPrevented(), false);

  const shiftTab = createTabEvent({ shiftKey: true });
  act(() => {
    view.result.current.handleKeyDown(shiftTab.event);
  });
  assert.equal(cycled, 1);
  assert.equal(shiftTab.wasPrevented(), true);
});

test('plan mode is never persisted as a provider default and already-saved plan defaults are ignored', () => {
  writePermissionModeDefault('gemini', 'bypassPermissions');
  assert.equal(readPermissionModeDefault('gemini'), 'bypassPermissions');

  writePermissionModeDefault('gemini', 'plan');
  assert.equal(readPermissionModeDefault('gemini'), 'bypassPermissions');

  // Even if an older client or synced preference already stored 'plan',
  // reading the provider default ignores it instead of forcing plan mode.
  writeUserPreference('permissionModeDefaults', { gemini: 'plan', claude: 'acceptEdits' });
  assert.equal(readPermissionModeDefault('gemini'), null);
  assert.equal(readPermissionModeDefault('claude'), 'acceptEdits');
});
