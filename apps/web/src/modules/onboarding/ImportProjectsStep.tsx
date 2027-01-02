import { useMemo } from 'react';
import { Check, CheckSquare, Folder, FolderGit2, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { LLMProvider } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';

export type ImportCandidateProvider = {
  provider: LLMProvider;
  sessionCount: number;
  projectCount: number;
};

export type ImportCandidateProject = {
  path: string;
  displayName: string;
  isGitRepo: boolean;
  isRegistered: boolean;
  isHomeDir?: boolean;
  recommended: boolean;
  totalSessions: number;
  lastActivityAt: string | null;
  byProvider: Partial<Record<LLMProvider, number>>;
};

export type ImportCandidatesPayload = {
  providers: ImportCandidateProvider[];
  projects: ImportCandidateProject[];
  selectedExternalSyncProviders?: LLMProvider[] | null;
};

const PROVIDER_LABELS: Record<LLMProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  cursor: 'Cursor',
  opencode: 'OpenCode',
};

export function providerDisplayName(provider: LLMProvider): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

export function countProjectSessionsForProviders(
  project: ImportCandidateProject,
  selectedProviders: readonly LLMProvider[],
): number {
  let total = 0;
  for (const provider of selectedProviders) {
    total += project.byProvider[provider] ?? 0;
  }
  return total;
}

type ImportProjectsStepProps = {
  candidates: ImportCandidatesPayload;
  selectedProviders: LLMProvider[];
  onToggleProvider: (provider: LLMProvider) => void;
  selectedPaths: string[];
  onTogglePath: (path: string) => void;
  onSelectPaths: (paths: string[]) => void;
  hasInstallProject: boolean;
  disabled?: boolean;
};

/**
 * Rendered by Onboarding when existing local AI CLI conversations are detected,
 * letting the user choose which AIs to pull history from and which project folders to add.
 */
export default function ImportProjectsStep({
  candidates,
  selectedProviders,
  onToggleProvider,
  selectedPaths,
  onTogglePath,
  onSelectPaths,
  hasInstallProject,
  disabled = false,
}: ImportProjectsStepProps) {
  const { t } = useTranslation('auth');
  const selectedProviderSet = useMemo(() => new Set(selectedProviders), [selectedProviders]);
  const selectedPathSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);

  const visibleProjects = useMemo(
    () => candidates.projects
      .map((project) => ({
        project,
        matchingSessions: countProjectSessionsForProviders(project, selectedProviders),
      }))
      .filter((entry) => entry.matchingSessions > 0),
    [candidates.projects, selectedProviders],
  );

  const recommendedPaths = useMemo(
    () => visibleProjects.filter((entry) => entry.project.recommended).map((entry) => entry.project.path),
    [visibleProjects],
  );

  const allVisiblePaths = useMemo(
    () => visibleProjects.map((entry) => entry.project.path),
    [visibleProjects],
  );

  const selectedSessionTotal = useMemo(
    () => visibleProjects.reduce(
      (sum, entry) => (selectedPathSet.has(entry.project.path) ? sum + entry.matchingSessions : sum),
      0,
    ),
    [visibleProjects, selectedPathSet],
  );

  return (
    <div className="space-y-4" data-naru="onboarding-import-step">
      <div className="text-center">
        <h2 className="font-heading text-xl font-bold text-foreground">
          {t('onboarding.importStepTitle')}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t('onboarding.importStepDescription')}
        </p>
      </div>

      {/* Per-AI filter chips */}
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground">
          {t('onboarding.importProvidersLabel')}
        </p>
        <div className="flex flex-wrap gap-2" data-naru="import-provider-filters">
          {candidates.providers.map((item) => {
            const active = selectedProviderSet.has(item.provider);
            return (
              <button
                key={item.provider}
                type="button"
                disabled={disabled}
                aria-pressed={active}
                data-naru={`import-provider-${item.provider}`}
                onClick={() => onToggleProvider(item.provider)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                  active
                    ? 'border-primary bg-primary/10 text-foreground'
                    : 'border-border bg-card text-muted-foreground hover:bg-accent'
                }`}
              >
                <LLMProviderLogo provider={item.provider} className="h-3.5 w-3.5 shrink-0" />
                <span>{providerDisplayName(item.provider)}</span>
                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                  {item.sessionCount}
                </span>
                {active && <Check className="h-3 w-3 text-primary" aria-hidden />}
              </button>
            );
          })}
        </div>
      </div>

      {/* Selectable project folders */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-medium text-muted-foreground">
            {t('onboarding.importProjectsLabel', { count: visibleProjects.length })}
          </p>
          <div className="flex items-center gap-3 text-xs">
            {recommendedPaths.length > 0 && (
              <button
                type="button"
                disabled={disabled}
                data-naru="import-pick-recommended"
                onClick={() => onSelectPaths(recommendedPaths)}
                className="font-medium text-primary hover:underline disabled:opacity-50"
              >
                {t('onboarding.importPickRecommended', { count: recommendedPaths.length })}
              </button>
            )}
            {allVisiblePaths.length > 0 && selectedPaths.length < allVisiblePaths.length && (
              <button
                type="button"
                disabled={disabled}
                data-naru="import-select-all"
                onClick={() => onSelectPaths(allVisiblePaths)}
                className="text-muted-foreground hover:text-foreground hover:underline disabled:opacity-50"
              >
                {t('onboarding.importSelectAll')}
              </button>
            )}
            {selectedPaths.length > 0 && (
              <button
                type="button"
                disabled={disabled}
                data-naru="import-clear-all"
                onClick={() => onSelectPaths([])}
                className="text-muted-foreground hover:text-foreground hover:underline disabled:opacity-50"
              >
                {t('onboarding.importClearSelection')}
              </button>
            )}
          </div>
        </div>

        <div
          className="max-h-56 overflow-y-auto rounded-xl border border-border bg-background/60"
          data-naru="import-project-list"
        >
          {selectedProviders.length === 0 ? (
            <p className="px-3.5 py-6 text-center text-xs text-muted-foreground">
              {t('onboarding.importSelectProviderPrompt')}
            </p>
          ) : visibleProjects.length === 0 ? (
            <p className="px-3.5 py-6 text-center text-xs text-muted-foreground">
              {t('onboarding.importNoMatchingProjects')}
            </p>
          ) : (
            visibleProjects.map(({ project }) => {
              const checked = selectedPathSet.has(project.path);
              const providerCounts = selectedProviders
                .map((provider) => ({ provider, count: project.byProvider[provider] ?? 0 }))
                .filter((entry) => entry.count > 0);
              return (
                <button
                  key={project.path}
                  type="button"
                  disabled={disabled}
                  aria-pressed={checked}
                  data-naru="import-project-row"
                  data-project-path={project.path}
                  onClick={() => onTogglePath(project.path)}
                  className={`flex w-full items-center gap-2.5 border-b border-border/50 px-3 py-2.5 text-left transition-colors last:border-b-0 hover:bg-accent/50 disabled:opacity-50 ${
                    checked ? 'bg-primary/10' : ''
                  }`}
                >
                  <span className="shrink-0 text-muted-foreground">
                    {checked ? (
                      <CheckSquare className="h-4 w-4 text-primary" />
                    ) : (
                      <Square className="h-4 w-4" />
                    )}
                  </span>
                  {project.isGitRepo ? (
                    <FolderGit2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium text-foreground">
                        {project.displayName}
                      </span>
                      {project.recommended && (
                        <span className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                          {t('onboarding.importRecommendedBadge')}
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground" title={project.path}>
                      {project.path}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                    {providerCounts.map(({ provider, count }) => (
                      <span
                        key={provider}
                        className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-card px-2 py-0.5 text-[11px] text-muted-foreground"
                      >
                        <LLMProviderLogo provider={provider} className="h-3 w-3 shrink-0" />
                        <span>{providerDisplayName(provider)} {count}</span>
                      </span>
                    ))}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>

      <div className="space-y-1 text-center text-xs text-muted-foreground">
        <p data-naru="import-selection-summary">
          {selectedPaths.length > 0
            ? t('onboarding.importSelectionSummary', {
              projects: selectedPaths.length,
              sessions: selectedSessionTotal,
            })
            : t('onboarding.importLaterHint')}
        </p>
        {hasInstallProject && (
          <p data-naru="import-install-project-note" className="text-foreground/75">
            {t('onboarding.importInstallProjectIncluded')}
          </p>
        )}
      </div>
    </div>
  );
}
