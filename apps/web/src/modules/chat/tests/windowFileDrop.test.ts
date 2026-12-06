import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { test, vi } from 'vitest';

import { useWindowFileDrop } from '@/modules/chat/hooks/useWindowFileDrop';

/**
 * A file dropped anywhere on the chat screen, not only on the composer box,
 * becomes an attachment; a drop another zone already took is left alone.
 */

const fileDrag = (type: string, files: File[] = []) => {
  const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(event, 'dataTransfer', {
    value: { types: ['Files'], files, dropEffect: 'none' },
  });
  return event;
};

test('a drop outside the composer attaches the files and blocks the browser default', () => {
  const onFiles = vi.fn();
  const { result } = renderHook(() => useWindowFileDrop({ enabled: true, onFiles }));
  const file = new File(['x'], 'a.txt');

  act(() => { window.dispatchEvent(fileDrag('dragenter')); });
  assert.equal(result.current, true);

  const over = fileDrag('dragover');
  act(() => { document.body.dispatchEvent(over); });
  assert.equal(over.defaultPrevented, true);

  const drop = fileDrag('drop', [file]);
  act(() => { document.body.dispatchEvent(drop); });
  assert.equal(drop.defaultPrevented, true);
  assert.deepEqual(onFiles.mock.calls, [[[file]]]);
  assert.equal(result.current, false);
});

test('a drop another zone already handled is not attached twice', () => {
  const onFiles = vi.fn();
  renderHook(() => useWindowFileDrop({ enabled: true, onFiles }));
  const drop = fileDrag('drop', [new File(['x'], 'a.txt')]);
  drop.preventDefault();
  act(() => { document.body.dispatchEvent(drop); });
  assert.equal(onFiles.mock.calls.length, 0);
});

test('while the chat tab is hidden, a stray drop is cancelled, not attached or opened', () => {
  const onFiles = vi.fn();
  const { result } = renderHook(() => useWindowFileDrop({ enabled: false, onFiles }));
  act(() => { window.dispatchEvent(fileDrag('dragenter')); });
  assert.equal(result.current, false);
  const over = fileDrag('dragover');
  act(() => { document.body.dispatchEvent(over); });
  assert.equal(over.dataTransfer?.dropEffect, 'none');
  const drop = fileDrag('drop', [new File(['x'], 'a.txt')]);
  act(() => { document.body.dispatchEvent(drop); });
  assert.equal(drop.defaultPrevented, true);
  assert.equal(onFiles.mock.calls.length, 0);
});

test('a drag of text (not files) is ignored', () => {
  const onFiles = vi.fn();
  const { result } = renderHook(() => useWindowFileDrop({ enabled: true, onFiles }));
  const enter = new Event('dragenter', { bubbles: true }) as DragEvent;
  Object.defineProperty(enter, 'dataTransfer', { value: { types: ['text/plain'], files: [] } });
  act(() => { window.dispatchEvent(enter); });
  assert.equal(result.current, false);
});
