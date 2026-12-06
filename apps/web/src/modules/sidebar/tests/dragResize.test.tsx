import assert from 'node:assert/strict';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, test } from 'vitest';

import { clampSize, useDragResize } from '@/modules/sidebar/hooks/useDragResize';

// jsdom has no PointerEvent, so fireEvent falls back to a plain Event without
// coordinates; a MouseEvent with a pointerId stands in for it here.
class TestPointerEvent extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
  }
}
if (typeof window.PointerEvent === 'undefined') {
  (window as unknown as { PointerEvent: typeof TestPointerEvent }).PointerEvent = TestPointerEvent;
}

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

function Divider({ max = 300 }: { max?: number }) {
  const { size, handleProps } = useDragResize({ name: 'testWidth', axis: 'x', min: 100, getMax: () => max, getCurrent: () => 150 });
  return (
    <>
      <output data-testid="size">{size === null ? 'default' : String(size)}</output>
      <div data-testid="handle" {...handleProps} />
    </>
  );
}

const size = () => screen.getByTestId('size').textContent;
const handle = () => screen.getByTestId('handle');

test('clampSize keeps a size between the bounds, the minimum winning when they cross', () => {
  assert.equal(clampSize(50, 100, 300), 100);
  assert.equal(clampSize(400, 100, 300), 300);
  assert.equal(clampSize(180.4, 100, 300), 180);
  assert.equal(clampSize(180, 100, 80), 100);
});

test('dragging moves the divider from where it was, inside the bounds, and the size is kept', () => {
  const view = render(<Divider />);
  assert.equal(size(), 'default');
  fireEvent.pointerDown(handle(), { clientX: 500, pointerId: 1 });
  fireEvent.pointerMove(handle(), { clientX: 560, pointerId: 1 });
  assert.equal(size(), '210');
  fireEvent.pointerMove(handle(), { clientX: 900, pointerId: 1 });
  assert.equal(size(), '300', 'not past the largest size');
  fireEvent.pointerUp(handle(), { clientX: 900, pointerId: 1 });
  // A move after letting go does nothing.
  fireEvent.pointerMove(handle(), { clientX: 100, pointerId: 1 });
  assert.equal(size(), '300');

  view.unmount();
  render(<Divider />);
  assert.equal(size(), '300', 'kept for the next time');
});

test('arrow keys step it, and a double-click goes back to the default', () => {
  render(<Divider />);
  fireEvent.keyDown(handle(), { key: 'ArrowRight' });
  assert.equal(size(), '166');
  fireEvent.keyDown(handle(), { key: 'ArrowLeft' });
  fireEvent.keyDown(handle(), { key: 'ArrowLeft' });
  assert.equal(size(), '134');
  fireEvent.doubleClick(handle());
  assert.equal(size(), 'default');
  cleanup();
  render(<Divider />);
  assert.equal(size(), 'default', 'the reset is kept too');
});
