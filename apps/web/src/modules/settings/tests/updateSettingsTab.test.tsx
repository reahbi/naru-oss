import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import UpdateSettingsTab from '@/modules/settings/tabs/naru/UpdateSettingsTab';
import type { NaruComputerVersion, NaruUpdateStatus } from '@/shared/hooks/useNaruUpdateStatus';

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};

const TARGET = { commit: 'a'.repeat(40), date: '2026-12-03T08:00:00Z', subject: 'latest commit' };

const localRow: NaruComputerVersion = {
  id: 'hub',
  name: 'Mac Studio',
  isLocal: true,
  reachable: true,
  supported: true,
  behind: 0,
  ahead: 0,
  version: { commit: TARGET.commit, date: TARGET.date, subject: TARGET.subject, runningCommit: TARGET.commit, restartNeeded: false, dirty: false, update: null },
};

const rmRow: NaruComputerVersion = {
  id: 'rm',
  name: 'RM',
  isLocal: false,
  reachable: true,
  supported: true,
  behind: 2,
  ahead: 0,
  version: { commit: 'b'.repeat(40), date: '2026-12-02T08:00:00Z', subject: 'older commit', runningCommit: 'b'.repeat(40), restartNeeded: false, dirty: false, update: null },
};

const airOfflineRow: NaruComputerVersion = {
  id: 'air',
  name: 'MacBook Air',
  isLocal: false,
  reachable: false,
  supported: true,
  behind: null,
  ahead: null,
  error: 'The operation was aborted due to timeout',
  version: null,
};

beforeEach(async () => {
  await i18n.changeLanguage('ko');
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('loads local computer immediately and resolves each remote computer independently', async () => {
  const rmDeferred = deferred<Response>();
  const airDeferred = deferred<Response>();
  const urls: string[] = [];

  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    urls.push(url);
    if (url.includes('/api/naru-update/status')) {
      const payload: NaruUpdateStatus = {
        isHub: true,
        checksOrigin: true,
        target: TARGET,
        fetchError: null,
        follow: TARGET.commit,
        computers: [
          localRow,
          { id: 'rm', name: 'RM', isLocal: false, reachable: false, supported: true, pending: true, behind: null, ahead: null, version: null },
          { id: 'air', name: 'MacBook Air', isLocal: false, reachable: false, supported: true, pending: true, behind: null, ahead: null, version: null },
        ],
      };
      return Promise.resolve(Response.json(payload));
    }
    if (url.endsWith('/api/naru-update/computer/rm')) return rmDeferred.promise;
    if (url.endsWith('/api/naru-update/computer/air')) return airDeferred.promise;
    return Promise.resolve(Response.json({}));
  });

  render(<UpdateSettingsTab />);

  // Local computer appears right away while remotes are still checking.
  await screen.findByText('Mac Studio');
  assert.ok(screen.getByText('최신'));
  assert.equal(screen.getAllByText('확인 중').length, 2);
  assert.ok(urls.some((u) => u.includes('/api/naru-update/status?scope=local')));

  // Online remote (RM) arrives while offline laptop (MacBook Air) is still hanging.
  rmDeferred.resolve(Response.json(rmRow));
  await screen.findByText('새 커밋 2개');
  assert.equal(screen.getAllByText('확인 중').length, 1, 'only the still-pending computer shows checking');
  assert.ok(screen.getByText('1대 업데이트'));

  // Offline laptop finally times out and updates only its own row.
  airDeferred.resolve(Response.json(airOfflineRow));
  await screen.findByText('연결 안 됨');
  assert.equal(screen.queryByText('확인 중'), null);
});

test('per-computer refresh button reloads only that computer', async () => {
  let airAttempts = 0;
  const requested: string[] = [];

  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    requested.push(url);
    if (url.includes('/api/naru-update/status')) {
      const payload: NaruUpdateStatus = {
        isHub: true,
        checksOrigin: true,
        target: TARGET,
        fetchError: null,
        follow: TARGET.commit,
        computers: [
          localRow,
          { id: 'air', name: 'MacBook Air', isLocal: false, reachable: false, supported: true, pending: true, behind: null, ahead: null, version: null },
        ],
      };
      return Promise.resolve(Response.json(payload));
    }
    if (url.endsWith('/api/naru-update/computer/air')) {
      airAttempts += 1;
      if (airAttempts === 1) return Promise.resolve(Response.json(airOfflineRow));
      return Promise.resolve(Response.json({ ...rmRow, id: 'air', name: 'MacBook Air', behind: 1 }));
    }
    return Promise.resolve(Response.json(localRow));
  });

  render(<UpdateSettingsTab />);
  await screen.findByText('연결 안 됨');
  requested.length = 0;

  const refreshBtn = screen.getByRole('button', { name: 'MacBook Air 상태 다시 확인' });
  fireEvent.click(refreshBtn);

  await screen.findByText('새 커밋 1개');
  await waitFor(() => {
    assert.deepEqual(requested, ['/api/naru-update/computer/air']);
  });
});
