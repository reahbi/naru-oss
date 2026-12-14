import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckSquare, Folder, FolderGit2, Square } from 'lucide-react';

import { authenticatedFetch } from '@/shared/api';

export type DiscoveredFolder = {
  projectId: string;
  path: string;
  displayName: string;
  sessionCount: number;
  lastActivityAt?: string | null;
  isGitRepo?: boolean;
  recommended?: boolean;
};

type DiscoveredFoldersProps = {
  /** What is typed in the path field; filters the list. */
  workspacePath: string;
  disabled: boolean;
  onSelect: (path: string) => void;
  /** naru (T7-2): multi-select paths to register several discovered folders at once. */
  selectedPaths?: string[];
  onToggleSelectPath?: (path: string) => void;
  onSelectPaths?: (paths: string[]) => void;
};

/**
 * naru (M3 + T7-2): folders with earlier AI sessions that are not projects yet.
 * Single click fills the path; checkboxes (and "Pick recommended") let the user
 * register multiple active folders at once without adding an onboarding step.
 */
export default function DiscoveredFolders({
  workspacePath,
  disabled,
  onSelect,
  selectedPaths = [],
  onToggleSelectPath,
  onSelectPaths,
}: DiscoveredFoldersProps) {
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
          const sorted = [...(body.projects ?? [])].sort((a, b) => {
            if (Boolean(a.recommended) !== Boolean(b.recommended)) {
              return a.recommended ? -1 : 1;
            }
            return b.sessionCount - a.sessionCount;
          });
          setFolders(sorted);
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
  const recommendedPaths = useMemo(
    () => folders.filter((folder) => folder.recommended).map((folder) => folder.path),
    [folders],
  );
  const selectedSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);
  const multiEnabled = Boolean(onToggleSelectPath);

  if (folders.length === 0) {
    return null;
  }

  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          {t('projectWizard.discovered.title', { defaultValue: 'Folders with Claude sessions' })}
        </label>
        {multiEnabled && onSelectPaths && recommendedPaths.length > 0 && (
          <button
            type="button"
            disabled={disabled}
            data-naru="discovered-pick-recommended"
            onClick={() => onSelectPaths(recommendedPaths)}
            className="text-xs font-medium text-primary hover:underline disabled:opacity-50"
          >
            {t('projectWizard.discovered.selectRecommended', {
              count: recommendedPaths.length,
              defaultValue: 'Select {{count}} recommended',
            })}
          </button>
        )}
      </div>
      <div className="max-h-48 overflow-y-auto rounded-md border border-border">
        {visible.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {t('projectWizard.discovered.noMatch', { defaultValue: 'No folder matches the path above.' })}
          </p>
        ) : (
          visible.map((folder) => {
            const isChecked = selectedSet.has(folder.path);
            const selected = isChecked || folder.path.toLowerCase() === query;
            return (
              <div
                key={folder.projectId}
                data-naru="discovered-folder"
                className={`flex w-full items-center gap-2 border-b border-border/50 px-3 py-2 last:border-b-0 hover:bg-accent/60 ${selected ? 'bg-primary/10' : ''}`}
              >
                {multiEnabled && (
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={folder.displayName}
                    aria-pressed={isChecked}
                    data-naru="discovered-folder-check"
                    onClick={() => onToggleSelectPath?.(folder.path)}
                    className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    {isChecked ? (
                      <CheckSquare className="h-4 w-4 text-primary" />
                    ) : (
                      <Square className="h-4 w-4" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onSelect(folder.path)}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:opacity-50"
                >
                  {folder.isGitRepo ? (
                    <FolderGit2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium text-foreground">{folder.displayName}</span>
                      {folder.recommended && (
                        <span className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                          {t('projectWizard.discovered.recommended', { defaultValue: 'Recommended' })}
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground" title={folder.path}>{folder.path}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {t('projectWizard.discovered.sessions', { count: folder.sessionCount, defaultValue: '{{count}} sessions' })}
                  </span>
                </button>
              </div>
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
