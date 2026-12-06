import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useWebSocket } from '@/shared/context/WebSocketContext';
import { currentBuild, servedEntry } from '@/modules/client-update/clientBuild';

const EVERY_MS = 10 * 60_000;
const AT_MOST_MS = 30_000;

/**
 * naru: "나루 화면이 새로 나왔어요 [새로고침]". Checks when the server connection
 * comes back (a restart), when the window regains focus, and every 10 minutes.
 * Closing it hides it until the next new screen.
 */
export default function ClientUpdateBanner() {
  const { t } = useTranslation();
  const { isConnected } = useWebSocket();
  const [newer, setNewer] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const build = useRef(currentBuild());
  const lastCheck = useRef(0);
  const wasConnected = useRef(isConnected);

  const check = useCallback(async (force = false) => {
    const mine = build.current;
    if (!mine) return;
    const now = Date.now();
    if (!force && now - lastCheck.current < AT_MOST_MS) return;
    lastCheck.current = now;
    const served = await servedEntry(mine.base);
    if (served && served !== mine.entry) setNewer(served);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => void check(true), EVERY_MS);
    const onFocus = () => void check();
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [check]);

  // A reconnect usually means the server restarted, which is when a new screen lands.
  useEffect(() => {
    if (isConnected && !wasConnected.current) void check(true);
    wasConnected.current = isConnected;
  }, [isConnected, check]);

  if (!newer || dismissed === newer) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-2 z-[60] flex justify-center px-4" data-naru-client-update={newer}>
      <div role="status" className="pointer-events-auto flex items-center gap-2 rounded-full border border-border bg-card py-1 pl-3.5 pr-1 text-[13px] text-foreground shadow-md">
        <span>{t('clientUpdate.message', { defaultValue: 'A new naru screen is ready.' })}</span>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-full bg-foreground px-2.5 py-1 text-xs font-medium text-background hover:opacity-90"
          onClick={() => window.location.reload()}
          data-naru-client-update-reload
        >
          <RefreshCw className="h-3 w-3" />
          {t('clientUpdate.reload', { defaultValue: 'Reload' })}
        </button>
        <button
          type="button"
          className="rounded-full p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => setDismissed(newer)}
          aria-label={t('clientUpdate.later', { defaultValue: 'Later' })}
          title={t('clientUpdate.later', { defaultValue: 'Later' })}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
