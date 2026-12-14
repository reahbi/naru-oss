/**
 * naru (2026-12-09): the state of "speak to type" on this computer, shared by the first-run
 * step and Settings › Voice. While an install runs it keeps asking the server, even after the
 * screen that started it is gone (the first-run screen closes before a 3 GB download ends),
 * and when it ends it tells the mic button to look again (VOICE_CONFIG_SYNC_EVENT).
 */
import { useEffect, useSyncExternalStore } from 'react';

import { api } from '@/shared/api';
import { VOICE_CONFIG_SYNC_EVENT } from '@/shared/voiceConfig';

export type DictationSetupStatus = {
  supported: boolean;
  engine: 'cohere' | 'whisper' | null;
  sizeMB: number;
  configured: boolean;
  local: boolean;
  state: 'idle' | 'installing' | 'ready' | 'failed';
  step: 'prepare' | 'download' | 'start' | null;
  percent: number | null;
  error: 'disk' | 'no-homebrew' | 'download' | 'port' | 'start' | 'platform' | 'unknown' | null;
  detail: string | null;
};

type Snapshot = {
  /** null until the first answer; stays null when the server has no setup (older naru). */
  status: DictationSetupStatus | null;
  loaded: boolean;
};

const POLL_MS = 2_000;

let snapshot: Snapshot = { status: null, loaded: false };
const listeners = new Set<() => void>();
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let inflight: Promise<void> | null = null;

function emit(next: Snapshot) {
  const previous = snapshot.status;
  snapshot = next;
  listeners.forEach((listener) => listener());
  // An install just ended well: the mic button checks the server again.
  if (previous?.state === 'installing' && next.status?.state === 'ready' && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(VOICE_CONFIG_SYNC_EVENT));
  }
}

function schedulePoll() {
  if (pollTimer || snapshot.status?.state !== 'installing') return;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    void refreshDictationSetup();
  }, POLL_MS);
}

export function refreshDictationSetup(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const response = await api.voice.setup();
      if (!response.ok) {
        emit({ status: null, loaded: true });
        return;
      }
      emit({ status: (await response.json()) as DictationSetupStatus, loaded: true });
    } catch {
      emit({ status: snapshot.status, loaded: true });
    } finally {
      inflight = null;
      schedulePoll();
    }
  })();
  return inflight;
}

export async function startDictationInstall(): Promise<void> {
  try {
    const response = await api.voice.installSetup();
    const body = (await response.json().catch(() => null)) as DictationSetupStatus | null;
    if (body && typeof body.state === 'string') emit({ status: body, loaded: true });
  } finally {
    schedulePoll();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The setup state; asks the server again each time a screen that shows it opens. */
export function useDictationSetup(): Snapshot {
  const current = useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
  useEffect(() => {
    void refreshDictationSetup();
  }, []);
  return current;
}

/** Tests only. */
export function resetDictationSetupForTests() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  inflight = null;
  snapshot = { status: null, loaded: false };
  listeners.clear();
}
