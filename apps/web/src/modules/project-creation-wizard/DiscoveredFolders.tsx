import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, CheckSquare, Folder, FolderGit2, Square } from 'lucide-react';

import { authenticatedFetch } from '@/shared/api';
import type { LLMProvider } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';
import {
  countProjectSessionsForProviders,
  providerDisplayName,
  type ImportCandidateProject,
  type ImportCandidateProvider,
  type ImportCandidatesPayload,
} from '@/modules/onboarding/ImportProjectsStep';

export type DiscoveredFolder = {
  projectId: string;
  path: string;
  displayName: string;
  sessionCount: number;
  lastActivityAt?: string | null;
  isGitRepo?: boolean;
  recommended?: boolean;
  byProvider?: Partial<Record<LLMProvider, number>>;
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
  /** naru (onboarding-history-import): selected AI providers to filter and import from. */
  selectedProviders?: LLMProvider[];
  onChangeProviders?: (providers: LLMProvider[]) => void;
};

/**
 * naru (M3 + T7-2 + onboarding-history-import): folders with earlier AI sessions
 * that are not projects yet. Users can filter by AI provider (Claude, Codex,
 * Gemini, Cursor, OpenCode) and pick folders to add together with the selected
 * providers' existing conversations.
 */
export default function DiscoveredFolders({
  workspacePath,
  disabled,
  onSelect,
  selectedPaths = [],
  onToggleSelectPath,
  onSelectPaths,
  selectedProviders,
  onChangeProviders,
}: DiscoveredFoldersProps) {
  const { t } = useTranslation();
  const [folders, setFolders] = useState<DiscoveredFolder[]>([]);
  const [providers, setProviders] = useState<ImportCandidateProvider[]>([]);
  const [internalProviders, setInternalProviders] = useState<LLMProvider[]>([]);

  const activeProviders = selectedProviders ?? internalProviders;
  const setActiveProviders = (next: LLMProvider[]) => {
    setInternalProviders(next);
    onChangeProviders?.(next);
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const importRes = await authenticatedFetch('/api/projects/import-candidates');
        if (importRes.ok) {
          const payload = (await importRes.json()) as Partial<ImportCandidatesPayload>;
          if (Array.isArray(payload.projects) && Array.isArray(payload.providers)) {
            if (!cancelled) {
              setProviders(payload.providers);
              const initialProviders = payload.providers.map((item) => item.provider);
              setInternalProviders(initialProviders);
              onChangeProviders?.(initialProviders);
              setFolders(payload.projects.map((project: ImportCandidateProject) => ({
                projectId: project.path,
                path: project.path,
                displayName: project.displayName,
                sessionCount: project.totalSessions,
                lastActivityAt: project.lastActivityAt,
                isGitRepo: project.isGitRepo,
                recommended: project.recommended,
                byProvider: project.byProvider,
              })));
            }
            return;
          }
        }
      } catch {
        // Fall through to legacy /api/projects/discovered below.
      }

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

  const hasProviderFilters = providers.length > 0;
  const activeProviderSet = useMemo(() => new Set(activeProviders), [activeProviders]);
  const query = workspacePath.trim().toLowerCase();

  const visible = useMemo(() => {
    const providerFiltered = hasProviderFilters
      ? folders
        .map((folder) => {
          const count = folder.byProvider
            ? countProjectSessionsForProviders(
              {
                path: folder.path,
                displayName: folder.displayName,
                isGitRepo: Boolean(folder.isGitRepo),
                isRegistered: false,
                recommended: Boolean(folder.recommended),
                totalSessions: folder.sessionCount,
                lastActivityAt: folder.lastActivityAt ?? null,
                byProvider: folder.byProvider,
              },
              activeProviders,
            )
            : folder.sessionCount;
          return { ...folder, sessionCount: count };
        })
        .filter((folder) => folder.sessionCount > 0)
      : folders;

    return query
      ? providerFiltered.filter((folder) => folder.path.toLowerCase().includes(query))
      : providerFiltered;
  }, [folders, hasProviderFilters, activeProviders, query]);

  const recommendedPaths = useMemo(
    () => visible.filter((folder) => folder.recommended).map((folder) => folder.path),
    [visible],
  );
  const selectedSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);
  const multiEnabled = Boolean(onToggleSelectPath);

  if (folders.length === 0) {
    return null;
  }

  const handleToggleProvider = (provider: LLMProvider) => {
    const next = activeProviderSet.has(provider)
      ? activeProviders.filter((item) => item !== provider)
      : [...activeProviders, provider];
    setActiveProviders(next);
    if (onSelectPaths && selectedPaths.length > 0) {
      const stillVisible = new Set(
        folders
          .filter((folder) => !folder.byProvider || next.some((p) => (folder.byProvider?.[p] ?? 0) > 0))
          .map((folder) => folder.path),
      );
      onSelectPaths(selectedPaths.filter((item) => stillVisible.has(item)));
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          {t('projectWizard.discovered.title', { defaultValue: 'Folders with existing AI sessions' })}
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

      {hasProviderFilters && (
        <div className="flex flex-wrap gap-1.5" data-naru="discovered-provider-filters">
          {providers.map((item) => {
            const active = activeProviderSet.has(item.provider);
            return (
              <button
                key={item.provider}
                type="button"
                disabled={disabled}
                aria-pressed={active}
                data-naru={`discovered-provider-${item.provider}`}
                onClick={() => handleToggleProvider(item.provider)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                  active
                    ? 'border-primary bg-primary/10 text-foreground'
                    : 'border-border bg-card text-muted-foreground hover:bg-accent'
                }`}
              >
                <LLMProviderLogo provider={item.provider} className="h-3 w-3 shrink-0" />
                <span>{providerDisplayName(item.provider)}</span>
                <span className="text-[10px] tabular-nums text-muted-foreground">{item.sessionCount}</span>
                {active && <Check className="h-3 w-3 text-primary" aria-hidden />}
              </button>
            );
          })}
        </div>
      )}

      <div className="max-h-48 overflow-y-auto rounded-md border border-border">
        {visible.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {hasProviderFilters && activeProviders.length === 0
              ? t('projectWizard.discovered.selectProvider', { defaultValue: 'Pick at least one AI above to list its folders.' })
              : t('projectWizard.discovered.noMatch', { defaultValue: 'No folder matches the path above.' })}
          </p>
        ) : (
          visible.map((folder) => {
            const isChecked = selectedSet.has(folder.path);
            const selected = isChecked || folder.path.toLowerCase() === query;
            const providerChips = hasProviderFilters && folder.byProvider
              ? activeProviders
                .map((provider) => ({ provider, count: folder.byProvider?.[provider] ?? 0 }))
                .filter((entry) => entry.count > 0)
              : [];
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
                  {providerChips.length > 0 ? (
                    <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                      {providerChips.map(({ provider, count }) => (
                        <span
                          key={provider}
                          className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-card px-1.5 py-0.5 text-[10px] text-muted-foreground"
                        >
                          <LLMProviderLogo provider={provider} className="h-2.5 w-2.5 shrink-0" />
                          <span>{count}</span>
                        </span>
                      ))}
                    </span>
                  ) : (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {t('projectWizard.discovered.sessions', { count: folder.sessionCount, defaultValue: '{{count}} sessions' })}
                    </span>
                  )}
                </button>
              </div>
            );
          })
        )}
      </div>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        {t('projectWizard.discovered.help', { defaultValue: 'Pick one to add it as a project; its existing sessions come with it.' })}
      </p>
    </div>
  );
}
