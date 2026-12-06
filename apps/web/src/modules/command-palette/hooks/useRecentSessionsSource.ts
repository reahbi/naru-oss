import { authenticatedFetch } from '@/shared/api';
import { useApiSource } from '@/modules/command-palette/hooks/useApiSource';

/** naru (M3): a recent conversation across this computer's projects. */
export type RecentSessionResult = {
  id: string;
  label: string;
  projectName: string;
  /** naru (M7): another computer's session, through the Mac hub. */
  computerName?: string;
};

type RecentResponse = {
  data?: { conversations?: Array<{ sessionId: string; sessionTitle?: string; projectDisplayName?: string; computerName?: string }> };
  conversations?: Array<{ sessionId: string; sessionTitle?: string; projectDisplayName?: string; computerName?: string }>;
};

const RECENT_LIMIT = 8;

export function useRecentSessionsSource(enabled: boolean) {
  return useApiSource<RecentSessionResult, RecentResponse>({
    enabled,
    deps: [],
    fetcher: (signal) => authenticatedFetch(`/api/providers/sessions/recent?limit=${RECENT_LIMIT}&offset=0`, { signal }),
    parse: (raw) => (raw.data?.conversations ?? raw.conversations ?? []).map((row) => ({
      id: row.sessionId,
      label: row.sessionTitle || row.sessionId,
      projectName: row.projectDisplayName || '',
      computerName: row.computerName,
    })),
  });
}
