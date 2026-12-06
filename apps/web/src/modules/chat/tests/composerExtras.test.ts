import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import { resetChatDrafts } from '@/shared/chatDrafts';
import { COMPOSER_SEND_EVENT, provideComposerExtras, type ComposerExtras } from '@/shared/composerExtras';
import type { PermissionMode, Project, ProjectSession } from '@/shared/types';
import { installXhrUploadStub } from '@/modules/chat/tests/helpers/xhrUploadStub';

/**
 * naru (M17 §15.4): the side view's memo batch is not composer text; a send takes it
 * along (typed words first), [모두 보내기] sends it with nothing typed, and a send that
 * stops short puts it back instead of losing it or leaving it in the text box.
 */

const PROJECT: Project = { projectId: 'project-1', displayName: 'Project One', fullPath: '/tmp/project-one' };
const SESSION: ProjectSession = { id: 'session-1' };

let failUploads = false;
let waiting: { files: File[] } | null = null;
const calls: string[] = [];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const fakeServer = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const path = String(url);
  if (path.includes('/api/assets/files')) {
    if (failUploads) return json({ error: 'disk full' }, 500);
    const form = init?.body instanceof FormData ? init.body : new FormData();
    return json({ attachments: (form.getAll('files') as File[]).map((file) => ({ name: file.name, path: `/uploads/${file.name}` })) });
  }
  if (path.endsWith('/api/user/drafts')) return json({ success: true, drafts: [] });
  return json([]);
};

function provideBatch() {
  provideComposerExtras({
    take: (sessionId, typed): ComposerExtras | null => {
      if (sessionId !== 'session-1' || !waiting) return null;
      const batch = waiting;
      waiting = null;
      calls.push('take');
      return {
        text: `${typed.trim() || 'memo ask'}\n[memos]`,
        files: batch.files,
        delivered: false,
        restore: () => { waiting = batch; calls.push('restore'); },
        done: () => { calls.push('done'); },
      };
    },
    count: () => (waiting ? 1 : 0),
    subscribe: () => () => undefined,
    Slot: () => null,
  });
}

function render() {
  const sent: Array<{ type: string; content?: string; options?: { attachments?: unknown[] } }> = [];
  const errors: string[] = [];
  const view = renderHook(() => useChatComposerState({
    selectedProject: PROJECT,
    selectedSession: SESSION,
    currentSessionId: 'session-1',
    provider: 'claude',
    permissionMode: 'default',
    cyclePermissionMode: () => undefined,
    resolvePermissionModeForProvider: () => 'default' as PermissionMode,
    currentProviderModel: 'model-1',
    currentProviderEffort: 'medium',
    isLoading: false,
    canAbortSession: false,
    tokenBudget: null,
    sendMessage: (message: unknown) => { sent.push(message as never); },
    scrollToBottom: () => undefined,
    addMessage: (message) => { if (message.type === 'error') errors.push(String(message.content)); },
    setIsUserScrolledUp: () => undefined,
    setPendingPermissionRequests: () => undefined,
  }));
  return { view, sent, errors };
}

beforeEach(() => {
  failUploads = false;
  waiting = null;
  calls.length = 0;
  resetChatDrafts();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(fakeServer));
  installXhrUploadStub();
  provideBatch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetChatDrafts();
  localStorage.clear();
});

test('a send takes the memo batch along, after what was typed, with its pictures', async () => {
  waiting = { files: [new File(['p'], 'memo-page-1.jpg', { type: 'image/jpeg' })] };
  const { view, sent } = render();
  await act(async () => { view.result.current.setInput('이것도 같이 봐 줘'); });
  await act(async () => { await view.result.current.handleSubmit({ preventDefault: () => undefined } as never); });

  const chat = sent.find((frame) => frame.type === 'chat.send');
  assert.equal(chat?.content, '이것도 같이 봐 줘\n[memos]');
  assert.deepEqual(chat?.options?.attachments, [{ name: 'memo-page-1.jpg', path: '/uploads/memo-page-1.jpg' }]);
  assert.deepEqual(calls, ['take', 'done']);
  assert.equal(view.result.current.input, '');
});

test('[모두 보내기] sends the batch with nothing typed', async () => {
  waiting = { files: [] };
  const { view, sent } = render();
  await act(async () => {
    window.dispatchEvent(new CustomEvent(COMPOSER_SEND_EVENT, { detail: { sessionId: 'session-1' } }));
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  assert.equal(sent.find((frame) => frame.type === 'chat.send')?.content, 'memo ask\n[memos]');
  assert.deepEqual(calls, ['take', 'done']);
  // Another conversation's button does nothing here.
  waiting = { files: [] };
  await act(async () => {
    window.dispatchEvent(new CustomEvent(COMPOSER_SEND_EVENT, { detail: { sessionId: 'session-2' } }));
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  assert.equal(sent.filter((frame) => frame.type === 'chat.send').length, 1);
});

test('a send whose upload fails puts the batch back and leaves the typed words alone', async () => {
  failUploads = true;
  waiting = { files: [new File(['p'], 'memo-1.png', { type: 'image/png' })] };
  const { view, sent, errors } = render();
  await act(async () => { view.result.current.setInput('typed'); });
  await act(async () => { await view.result.current.handleSubmit({ preventDefault: () => undefined } as never); });

  assert.equal(sent.filter((frame) => frame.type === 'chat.send').length, 0);
  assert.equal(errors.length, 1);
  assert.deepEqual(calls, ['take', 'restore']);
  assert.ok(waiting, 'the batch is waiting again');
  assert.equal(view.result.current.input, 'typed', 'the memo text did not leak into the text box');
  assert.deepEqual(view.result.current.attachedFiles, []);
});

test('a slash command does not take the batch', async () => {
  waiting = { files: [] };
  const { view } = render();
  await act(async () => { view.result.current.setInput('/help'); });
  await act(async () => { await view.result.current.handleSubmit({ preventDefault: () => undefined } as never); });
  assert.deepEqual(calls, []);
  assert.ok(waiting);
});
