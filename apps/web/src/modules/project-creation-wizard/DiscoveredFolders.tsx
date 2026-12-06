import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Folder } from 'lucide-react';

import { authenticatedFetch } from '@/shared/api';

type DiscoveredFolder = {
  projectId: string;
  path: string;
  displayName: string;
  sessionCount: number;
};

type DiscoveredFoldersProps = {
  /** What is typed in the path field; filters the list. */
  workspacePath: string;
  disabled: boolean;
  onSelect: (path: string) => void;
};

/**
 * naru (M3, docs/specs/multi-machine.md §4): folders Claude has sessions in
 * that are not projects yet (claude-slack hubs, terminal runs). Picking one
 * fills the path; adding it brings its existing sessions along.
 */
export default function DiscoveredFolders({ workspacePath, disabled, onSelect }: DiscoveredFoldersProps) {
  const { t } = useTranslation();
  const [folders, setFolders] = useState<DiscoveredFolder[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await authenticatedFetch('/api/projects/discovered');
        if (!response.ok) {
          return;
        }
        const body = (await response.json()) as { projects?: DiscoveredFolder[] };
        if (!cancelled) {
          setFolders([...(body.projects ?? [])].sort((a, b) => b.sessionCount - a.sessionCount));
        }
      } catch {
        // the list is a shortcut; the path field still works without it
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const query = workspacePath.trim().toLowerCase();
  const visible = useMemo(
    () => (query ? folders.filter((folder) => folder.path.toLowerCase().includes(query)) : folders),
    [folders, query],
  );

  if (folders.length === 0) {
    return null;
  }

  return (
    <div>
      <label className="mb-2 block text-sm font-medium text-gray-700 dark:text-gray-300">
        {t('projectWizard.discovered.title', { defaultValue: 'Folders with Claude sessions' })}
      </label>
      <div className="max-h-44 overflow-y-auto rounded-md border border-border">
        {visible.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {t('projectWizard.discovered.noMatch', { defaultValue: 'No folder matches the path above.' })}
          </p>
        ) : (
          visible.map((folder) => {
            const selected = folder.path.toLowerCase() === query;
            return (
              <button
                key={folder.projectId}
                type="button"
                data-naru="discovered-folder"
                disabled={disabled}
                onClick={() => onSelect(folder.path)}
                className={`flex w-full items-center gap-2.5 border-b border-border/50 px-3 py-2 text-left last:border-b-0 hover:bg-accent/60 disabled:opacity-50 ${selected ? 'bg-primary/10' : ''}`}
              >
                <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{folder.displayName}</span>
                  <span className="block truncate text-xs text-muted-foreground" title={folder.path}>{folder.path}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {t('projectWizard.discovered.sessions', { count: folder.sessionCount, defaultValue: '{{count}} sessions' })}
                </span>
              </button>
            );
          })
        )}
      </div>
      <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
        {t('projectWizard.discovered.help', { defaultValue: 'Pick one to add it as a project; its existing sessions come with it.' })}
      </p>
    </div>
  );
}
