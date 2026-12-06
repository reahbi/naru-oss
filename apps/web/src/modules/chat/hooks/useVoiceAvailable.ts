import { useEffect, useState } from 'react';

import { api } from '@/shared/api';
import { useUiPreferenceOr } from '@/shared/context/UiPreferencesContext';
import { readVoiceConfig, VOICE_CONFIG_SYNC_EVENT } from '@/shared/voiceConfig';

// Voice UI is gated on the `voiceEnabled` UI preference (toggled in Quick Settings /
// the Settings modal) and a configured voice backend.
type VoiceHealth = { configured: boolean; speech: boolean };
let healthRequest: Promise<VoiceHealth> | null = null;

function checkVoiceHealth(): Promise<VoiceHealth> {
  if (healthRequest) return healthRequest;
  const request = api.voice.health()
    .then(async (response) => {
      if (!response.ok) throw new Error(`Voice health check failed (${response.status})`);
      const data = await response.json();
      const configured = data?.configured === true;
      // An older server sends no `speech`: it always read aloud through the same backend.
      return { configured, speech: configured && data?.speech !== false };
    })
    .finally(() => {
      healthRequest = null;
    });
  healthRequest = request;
  return request;
}

/**
 * `input`: the mic (dictation). `speech`: read-aloud — false on a dictation-only engine
 * (Windows whisper.cpp, scripts/naru-voice-windows.ps1 writes VOICE_TTS=off).
 */
export function useVoiceAvailable(kind: 'input' | 'speech' = 'input'): boolean {
  // Read through the shared preferences owner. This used to re-parse the
  // preferences blob and register its own storage + sync listeners, once per
  // assistant message row.
  const enabled = useUiPreferenceOr('voiceEnabled', true);
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    let active = true;
    let requestId = 0;

    const check = async () => {
      if (!enabled) {
        setAvailable(false);
        return;
      }
      if (readVoiceConfig().baseUrl.trim()) {
        setAvailable(true);
        return;
      }
      const id = ++requestId;
      try {
        const health = await checkVoiceHealth();
        if (active && id === requestId) setAvailable(kind === 'speech' ? health.speech : health.configured);
      } catch {
        if (active && id === requestId) setAvailable(false);
      }
    };

    void check();
    window.addEventListener(VOICE_CONFIG_SYNC_EVENT, check);
    return () => {
      active = false;
      window.removeEventListener(VOICE_CONFIG_SYNC_EVENT, check);
    };
  }, [enabled, kind]);

  return enabled && available;
}
