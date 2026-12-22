import { useCallback, useEffect, useState } from 'react';

import { authenticatedFetch } from '@/shared/api';
import {
  readScreenStatus,
  screenLoginItemsPath,
  screenOffPath,
  screenPermissionsPath,
  screenSetupPath,
  screenStatusPath,
  type ScreenStatus,
} from '@/modules/side-view/computerScreen';

/** While a setup runs, look again this often; otherwise (not ready yet) this often. */
const WORKING_MS = 2000;
const WAITING_MS = 5000;

export type ScreenShareProblem = 'unreachable' | 'outdated';

/**
 * naru (docs/specs/computer-screen.md §9–§10): where one computer's screen sharing stands,
 * for the header's [원격] menu, Settings › 컴퓨터 and the first-run step. It asks that computer
 * (this server, or another one through the hub), keeps asking while something is still to
 * come, `turnOn` has that computer install and start the program itself (naru then starts and
 * stops it with itself, §13), `turnOff` stops it there for good, `openPermissions` has a Mac show
 * the settings page for what a person still has to allow, and `openLoginItems` the page where its
 * own start at sign-in is switched off.
 */
export function useScreenShare(computerId: string | null | undefined) {
  const [status, setStatus] = useState<ScreenStatus | null>(null);
  const [problem, setProblem] = useState<ScreenShareProblem | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);

  const take = useCallback(async (response: Response | null) => {
    const next = response?.ok ? readScreenStatus(await response.json().catch(() => null)) : null;
    setStatus(next);
    // 404: that computer's naru has no such question yet (it needs an update).
    setProblem(next ? null : response?.status === 404 ? 'outdated' : 'unreachable');
  }, []);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      await take(await authenticatedFetch(screenStatusPath(computerId)).catch(() => null));
    } finally {
      setLoading(false);
    }
  }, [computerId, take]);

  const turnOn = useCallback(async () => {
    setStarting(true);
    try {
      await take(await authenticatedFetch(screenSetupPath(computerId), { method: 'POST' }).catch(() => null));
    } finally {
      setStarting(false);
    }
  }, [computerId, take]);

  const openPermissions = useCallback(async () => {
    const response = await authenticatedFetch(screenPermissionsPath(computerId), { method: 'POST' }).catch(() => null);
    if (response?.ok) await take(response);
  }, [computerId, take]);

  const turnOff = useCallback(async () => {
    setStarting(true);
    try {
      await take(await authenticatedFetch(screenOffPath(computerId), { method: 'POST' }).catch(() => null));
    } finally {
      setStarting(false);
    }
  }, [computerId, take]);

  const openLoginItems = useCallback(async () => {
    const response = await authenticatedFetch(screenLoginItemsPath(computerId), { method: 'POST' }).catch(() => null);
    if (response?.ok) await take(response);
  }, [computerId, take]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const working = starting || status?.setup?.state === 'working';
  const settled = !working && (status?.state === 'ready' || status?.state === 'unsupported' || problem === 'outdated');
  useEffect(() => {
    if (settled) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh(true);
    }, working ? WORKING_MS : WAITING_MS);
    return () => window.clearInterval(timer);
  }, [settled, working, refresh]);

  return { status, problem, loading, working, refresh, turnOn, turnOff, openPermissions, openLoginItems };
}
