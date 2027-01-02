import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

/**
 * A capture that failed once ("tab_gone") must not keep the side view's
 * [내가 조작하기] hidden after the tab shows frames again: the error is cleared
 * by the next frame.
 */

vi.mock('@/modules/browser-live/protocol', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/browser-live/protocol')>();
  return { ...actual, browserLiveUrl: () => 'ws://test/browser-live?browser=aside' };
});

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static last: FakeSocket | null = null;
  readyState = 1;
  binaryType = 'blob';
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(text: string) {
    this.sent.push(text);
  }
  close() {
    this.readyState = 3;
  }
  json(message: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  frame(frameNumber: number) {
    const buffer = new ArrayBuffer(8 + 4);
    new DataView(buffer).setUint32(0, frameNumber, false);
    this.onmessage?.({ data: buffer });
  }
}

const READY = {
  type: 'ready',
  viewport: { width: 1280, height: 800 },
  dpr: 1,
  tabs: [{ id: 'T1', url: 'https://example.com', title: 'x' }],
  tab: { id: 'T1', url: 'https://example.com', title: 'x' },
  control: { holder: 'none', by: null },
  you: 'v1',
  handoff: null,
  machine: 'Mac',
  browser: 'aside',
  fit: true,
};

beforeEach(() => {
  vi.stubGlobal('WebSocket', FakeSocket);
  URL.createObjectURL = () => 'blob:frame';
  URL.revokeObjectURL = () => undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
  FakeSocket.last = null;
});

test('a frame after a tab_gone error clears it', async () => {
  const { useBrowserLive } = await import('@/modules/browser-live/useBrowserLive');
  const { result } = renderHook(() => useBrowserLive({ open: true, sessionId: 's1', tabHint: 'T1', side: true }));
  const socket = FakeSocket.last;
  assert.ok(socket);
  act(() => {
    socket.onopen?.();
    socket.json(READY);
    socket.json({ type: 'error', code: 'tab_gone', message: '그 탭이 닫혔어요' });
  });
  assert.equal(result.current.state.phase, 'ready');
  assert.equal(result.current.state.error?.code, 'tab_gone');
  act(() => socket.frame(1));
  assert.equal(result.current.state.error, null);
});

test('a frame keeps other errors (they say why input was refused)', async () => {
  const { useBrowserLive } = await import('@/modules/browser-live/useBrowserLive');
  const { result } = renderHook(() => useBrowserLive({ open: true, sessionId: 's1', tabHint: 'T1', side: true }));
  const socket = FakeSocket.last;
  assert.ok(socket);
  act(() => {
    socket.onopen?.();
    socket.json(READY);
    socket.json({ type: 'error', code: 'agent_busy', message: '보기만 해요' });
  });
  act(() => socket.frame(2));
  assert.equal(result.current.state.error?.code, 'agent_busy');
});

test('a missing login tab immediately ends loading and does not retry', async () => {
  const { useBrowserLive } = await import('@/modules/browser-live/useBrowserLive');
  const { result } = renderHook(() => useBrowserLive({ open: true, handoffId: 'login' }));
  const socket = FakeSocket.last!;
  act(() => socket.json({ type: 'error', code: 'login_tab_gone', message: 'gone' }));
  assert.equal(result.current.state.phase, 'closed');
  assert.equal(result.current.retry, null);
  assert.equal(socket.readyState, 3);
});

test('login ready without a decoded frame times out once, retries and then allows a manual retry', async () => {
  const { useBrowserLive } = await import('@/modules/browser-live/useBrowserLive');
  vi.useFakeTimers();
  try {
    const { result } = renderHook(() => useBrowserLive({ open: true, handoffId: 'login' }));
    const a = FakeSocket.last!;
    act(() => {
      a.json(READY);
      vi.advanceTimersByTime(13_001);
    });
    const b = FakeSocket.last!;
    assert.notEqual(b, a);
    act(() => {
      a.frame(22);
      b.json(READY);
      vi.advanceTimersByTime(12_001);
    });
    assert.equal(result.current.state.phase, 'closed');
    assert.equal(result.current.state.frameUrl, null);
    act(() => result.current.retry?.());
    assert.notEqual(FakeSocket.last, b);
    assert.equal(result.current.state.phase, 'connecting');
  } finally { vi.useRealTimers(); }
});

test('the first decoded login picture cancels the deadline and survives one missed capture', async () => {
  const { useBrowserLive } = await import('@/modules/browser-live/useBrowserLive');
  vi.useFakeTimers();
  vi.stubGlobal('Image', class { decode() { return Promise.resolve(); } });
  try {
    const { result } = renderHook(() => useBrowserLive({ open: true, handoffId: 'login' }));
    const socket = FakeSocket.last!;
    await act(async () => {
      socket.json(READY);
      socket.frame(1);
    });
    act(() => {
      socket.json({ type: 'error', code: 'tab_gone', message: 'capture failed' });
      vi.advanceTimersByTime(30_000);
    });
    assert.equal(result.current.state.frameNumber, 1);
    assert.equal(result.current.state.phase, 'ready');
    assert.equal(FakeSocket.last, socket);
  } finally { vi.useRealTimers(); }
});
