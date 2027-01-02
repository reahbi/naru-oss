import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import type { CodexSpeed } from '@shared/codexSpeed';
import ComposerModelMenu from '@/modules/chat/composer/ComposerModelMenu';
import { useChatProviderState } from '@/modules/chat/hooks/useChatProviderState';
import { PROVIDER_MODELS_CHANGED_EVENT } from '@/shared/constants';
import type { ProjectSession } from '@/shared/types';

const model = 'gpt-6.2-sol';
const options = (values: CodexSpeed[]) => [{
  value: model, label: 'GPT-6.2 Sol', codexSpeed: { values, default: 'priority' as const },
}];
let available: CodexSpeed[] = ['default', 'priority', 'ultrafast'];
const ok = (data: unknown) => Promise.resolve({ ok: true, json: async () => ({ success: true, data }) });
const save = vi.fn((_provider, _id, model, codexSpeed, claudeFast) => ok({ model, codexSpeed, claudeFast }));
vi.mock('@/shared/api', () => ({
  api: {
    user: { savePreferences: () => ok({}) },
    providers: {
      models: (p: string) => ok(p === 'codex'
        ? { models: { DEFAULT: model, OPTIONS: options(available) } }
        : p === 'claude'
          ? { models: { DEFAULT: 'opus', OPTIONS: [{ value: 'opus', label: 'Opus', claudeFast: { default: false, chosen: true } }, { value: 'haiku', label: 'Haiku' }] } }
          : null),
      capabilities: () => ok(null),
      sessionActiveModel: (p: string) => ok(p === 'claude'
        ? { source: 'session', model: 'opus', claudeFast: false }
        : { source: 'session', model, codexSpeed: 'ultrafast' }),
      setSessionActiveModel: (...args: [string, string, string, CodexSpeed?, boolean?]) => save(...args),
      setSessionActiveEffort: () => ok({ effort: 'high' }),
    },
  },
}));
vi.mock('@/shared/selectedProvider', () => ({
  readSelectedProvider: () => 'codex', readNewChatProvider: () => 'codex', writeSelectedProvider: () => {},
}));
vi.mock('react-i18next', async (original) => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key, i18n: {} }) }));
vi.mock('@/shared/favoriteModels', () => ({ useFavoriteModels: () => ({}) }));

afterEach(() => {
  cleanup();
  available = ['default', 'priority', 'ultrafast'];
  save.mockClear();
});

test('speed controls follow plan capabilities independently of reasoning', () => {
  const onSpeed = vi.fn();
  const onEffort = vi.fn();
  const menu = (values: CodexSpeed[]) => <ComposerModelMenu
    provider="codex" model={model} modelOptions={options(values)} modelsLoading={false}
    onSelectModel={vi.fn()} onSelectEffort={onEffort} effort="ultra" effortOptions={[{ value: 'ultra' }]}
    onSelectCodexSpeed={onSpeed} planLabel="Pro"
  />;
  const view = render(menu(available));
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByText('Pro')).toBeTruthy();
  expect(screen.getByRole('menuitemradio', { name: 'composer.speed.priority' }).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'composer.speed.ultrafast' }));
  expect(onSpeed).toHaveBeenCalledWith('ultrafast');
  expect(onEffort).not.toHaveBeenCalled();
  view.rerender(menu(['default', 'priority']));
  fireEvent.click(screen.getByRole('button'));
  expect(screen.queryByText('composer.speed.ultrafast')).toBeNull();
  view.rerender(menu(['default']));
  expect(screen.queryByText('composer.speed.heading')).toBeNull();
});

test('a draft speed starts unset and remains local to its model', async () => {
  const { result } = renderHook(() => useChatProviderState({ selectedSession: null, selectedProject: null }));
  await waitFor(() => expect(result.current.sendProviderModel).toBe(model));
  expect(result.current.currentCodexSpeed).toBeUndefined();
  await act(async () => { await result.current.selectProviderModel('codex', model, null, 'ultrafast'); });
  expect(result.current.currentCodexSpeed).toBe('ultrafast');
  expect(save).not.toHaveBeenCalled();
  act(() => result.current.setProvider('claude'));
  expect(result.current.currentCodexSpeed).toBeUndefined();
});

test('an open conversation restores its own speed, rechecks on plan change and keeps speed across effort changes', async () => {
  const session = { id: 'chat-a', __provider: 'codex' } as ProjectSession;
  const { result } = renderHook(() => useChatProviderState({ selectedSession: session, selectedProject: null }));
  await waitFor(() => expect(result.current.currentCodexSpeed).toBe('ultrafast'));
  available = ['default', 'priority'];
  act(() => { window.dispatchEvent(new CustomEvent(PROVIDER_MODELS_CHANGED_EVENT, { detail: { provider: 'codex' } })); });
  await waitFor(() => expect(result.current.currentCodexSpeed).toBe('default'));
  await act(async () => { await result.current.selectProviderModel('codex', model, 'chat-a', 'priority'); });
  expect(save).toHaveBeenCalledWith('codex', 'chat-a', model, 'priority', undefined);
  await act(async () => { await result.current.selectProviderEffort('codex', 'high', 'chat-a'); });
  expect(result.current.currentCodexSpeed).toBe('priority');
});

test('Claude composer menu shows Fast toggle from Settings default and lets the session override it', async () => {
  const onClaudeFast = vi.fn();
  const claudeOptions = [
    { value: 'opus', label: 'Opus', claudeFast: { default: false, chosen: true } },
    { value: 'haiku', label: 'Haiku' },
  ];
  const view = render(<ComposerModelMenu
    provider="claude" model="opus" modelOptions={claudeOptions} modelsLoading={false}
    onSelectModel={vi.fn()} onSelectEffort={vi.fn()} effort="default" effortOptions={[{ value: 'high' }]}
    onSelectClaudeFast={onClaudeFast}
  />);
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByRole('menuitemradio', { name: 'composer.speed.priority' }).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'composer.speed.default' }));
  expect(onClaudeFast).toHaveBeenCalledWith(false);

  // Haiku does not support Fast mode, so the toggle is hidden.
  view.rerender(<ComposerModelMenu
    provider="claude" model="haiku" modelOptions={claudeOptions} modelsLoading={false}
    onSelectModel={vi.fn()} onSelectEffort={vi.fn()} effort="default" effortOptions={[]}
    onSelectClaudeFast={onClaudeFast}
  />);
  fireEvent.click(screen.getByRole('button'));
  expect(screen.queryByText('composer.speed.heading')).toBeNull();
});

test('an open Claude conversation restores and persists its own Fast mode override', async () => {
  const session = { id: 'chat-claude', __provider: 'claude' } as ProjectSession;
  const { result } = renderHook(() => useChatProviderState({ selectedSession: session, selectedProject: null }));
  await waitFor(() => expect(result.current.currentClaudeFast).toBe(false));
  await act(async () => { await result.current.selectProviderModel('claude', 'opus', 'chat-claude', undefined, true); });
  expect(save).toHaveBeenCalledWith('claude', 'chat-claude', 'opus', undefined, true);
  expect(result.current.currentClaudeFast).toBe(true);
});
