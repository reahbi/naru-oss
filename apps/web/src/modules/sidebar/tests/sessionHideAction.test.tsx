import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import type { TFunction } from 'i18next';
import { test, vi } from 'vitest';

import SessionOptions from '@/modules/sidebar/SessionOptions';
import SidebarUndoToast from '@/modules/sidebar/SidebarUndoToast';

/**
 * naru: the one-click hide on a session row, and the undo it leaves behind.
 *
 * Hiding without a confirmation is only safe while two things hold: the click
 * cannot leak through to the row underneath (which would open the session it
 * just hid), and the undo is always offered. Both are asserted here.
 */

vi.mock('@/shared/hooks/useProviderCapabilities', () => ({
  useSessionForkingProviders: () => new Set<string>(),
}));

const t = ((key: string, fallback?: string) => fallback ?? key) as unknown as TFunction;
const noop = () => {};

const renderOptions = (overrides: Partial<React.ComponentProps<typeof SessionOptions>> = {}) => render(
  <SessionOptions
    sessionId="session-1"
    sessionName="Bridge chat"
    provider="claude"
    projectId="project-1"
    isProcessing={false}
    isEditing={false}
    renameDraft=""
    onRenameDraftChange={noop}
    onStartEditingSession={noop}
    onCancelEditingSession={noop}
    onSaveEditingSession={noop}
    onDeleteSession={noop}
    t={t}
    {...overrides}
  />,
);

test('the hide button archives the session without opening it', () => {
  const onArchiveSession = vi.fn();
  const onDeleteSession = vi.fn();
  const rowClick = vi.fn();

  render(
    // The row is an anchor in the real sidebar, so the click has to be stopped
    // on the way out as well as prevented.
    <div onClick={rowClick}>
      <SessionOptions
        sessionId="session-1"
        sessionName="Bridge chat"
        provider="claude"
        projectId="project-1"
        isProcessing={false}
        isEditing={false}
        renameDraft=""
        onRenameDraftChange={noop}
        onStartEditingSession={noop}
        onCancelEditingSession={noop}
        onSaveEditingSession={noop}
        onDeleteSession={onDeleteSession}
        onArchiveSession={onArchiveSession}
        t={t}
      />
    </div>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Hide from naru: Bridge chat' }));

  assert.deepEqual(onArchiveSession.mock.calls, [['session-1', 'Bridge chat']]);
  assert.equal(onDeleteSession.mock.calls.length, 0);
  assert.equal(rowClick.mock.calls.length, 0);
});

test('a running session offers no hide button, matching its delete entry', () => {
  renderOptions({ onArchiveSession: noop, isProcessing: true });

  assert.equal(screen.queryByRole('button', { name: /Hide from naru/ }), null);
});

test('the undo offer restores the session it names', () => {
  const onUndo = vi.fn();
  render(
    <SidebarUndoToast
      undo={{ sessionId: 'session-1', sessionTitle: 'Bridge chat' }}
      onUndo={onUndo}
      onDismiss={noop}
      t={t}
    />,
  );

  assert.ok(screen.getByText('Bridge chat'));
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

  assert.equal(onUndo.mock.calls.length, 1);
});

test('the undo offer takes itself away', () => {
  vi.useFakeTimers();
  try {
    const onDismiss = vi.fn();
    render(
      <SidebarUndoToast
        undo={{ sessionId: 'session-1', sessionTitle: 'Bridge chat' }}
        onUndo={noop}
        onDismiss={onDismiss}
        t={t}
      />,
    );

    assert.equal(onDismiss.mock.calls.length, 0);
    vi.advanceTimersByTime(8_000);
    assert.equal(onDismiss.mock.calls.length, 1);
  } finally {
    vi.useRealTimers();
  }
});
