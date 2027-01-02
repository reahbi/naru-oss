import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronRight,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Github,
  Globe,
  Loader2,
  Lock,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import DiscoveredFolders from '@/modules/project-creation-wizard/DiscoveredFolders';
import ErrorBanner from '@/modules/project-creation-wizard/ErrorBanner';
import GithubAccountConnectCard from '@/modules/project-creation-wizard/GithubAccountConnectCard';
import GithubAuthenticationCard from '@/modules/project-creation-wizard/GithubAuthenticationCard';
import WorkspacePathField from '@/modules/project-creation-wizard/WorkspacePathField';
import { useGithubTokens } from '@/modules/project-creation-wizard/hooks/useGithubTokens';
import {
  isCloneWorkflow,
  joinFolderPath,
  shouldShowGithubAuthentication,
} from '@/modules/project-creation-wizard/utils/pathUtils';
import {
  cloneWorkspaceWithProgress,
  createProjectRequest,
} from '@/modules/project-creation-wizard/utils/workspaceApi';
import { api, readApiErrorMessage } from '@/shared/api';
import type {
  GithubConnectionStatus,
  GithubRepoListItem,
  LLMProvider,
  LocalGitRepoListItem,
  TokenMode,
} from '@/shared/types';
import { Button, Input } from '@/shared/ui';

type ProjectCreationWizardProps = {
  onClose: () => void;
  onProjectCreated?: (project?: Record<string, unknown>) => void;
};

type WizardMode = 'github' | 'create' | 'existing';

/**
 * naru (landing review): the server's path checks speak developer English
 * ("Cannot create workspace in system directory: /tmp"). Known ones become a plain
 * sentence with what to do; anything else is shown as it came.
 */
export function friendlyWorkspaceError(
  message: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (/system directory|system-critical/i.test(message)) {
    return t('projectWizard.errors.systemFolder', { defaultValue: message });
  }
  if (/Workspace path is required/i.test(message)) return t('projectWizard.errors.providePath');
  if (/Path validation failed/i.test(message)) {
    return t('projectWizard.errors.cannotCheck', {
      defaultValue: message,
      detail: message.replace(/^Path validation failed:\s*/i, ''),
    });
  }
  if (/EACCES|permission denied/i.test(message)) {
    return t('projectWizard.errors.noPermission', { defaultValue: message });
  }
  return message;
}

/**
 * Modal for adding a project in three clear flows:
 * 1) From GitHub (account repo picker + direct URL fallback),
 * 2) Create new (folder + git init + optional GitHub remote in one step),
 * 3) Existing folder (AI-discovered folders + local Git repos + folder browser).
 */
export default function ProjectCreationWizard({
  onClose,
  onProjectCreated,
}: ProjectCreationWizardProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<WizardMode>('github');
  const [githubStatus, setGithubStatus] = useState<GithubConnectionStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);

  // GitHub tab state
  const [repos, setRepos] = useState<GithubRepoListItem[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [repoQuery, setRepoQuery] = useState('');
  const [cloneParentDir, setCloneParentDir] = useState('');
  const [showDirectUrl, setShowDirectUrl] = useState(false);
  const [directGithubUrl, setDirectGithubUrl] = useState('');
  const [tokenMode, setTokenMode] = useState<TokenMode>('stored');
  const [selectedGithubToken, setSelectedGithubToken] = useState('');
  const [newGithubToken, setNewGithubToken] = useState('');

  // Create new tab state
  const [newProjectName, setNewProjectName] = useState('');
  const [createParentDir, setCreateParentDir] = useState('');
  const [gitInit, setGitInit] = useState(true);
  const [createRemote, setCreateRemote] = useState(false);
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [description, setDescription] = useState('');

  // Existing folder tab state
  const [existingPath, setExistingPath] = useState('');
  const [selectedDiscoveredPaths, setSelectedDiscoveredPaths] = useState<string[]>([]);
  const [selectedDiscoveredProviders, setSelectedDiscoveredProviders] = useState<LLMProvider[]>([]);
  const [localGitRepos, setLocalGitRepos] = useState<LocalGitRepoListItem[]>([]);

  // Shared busy / error state
  const [isBusy, setIsBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');
  const [cloneProgress, setCloneProgress] = useState('');
  const [error, setError] = useState<string | null>(null);

  const loadGithubStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const response = await api.github.status();
      if (!response.ok) return;
      const data = (await response.json()) as GithubConnectionStatus;
      setGithubStatus(data);
      if (data.defaultWorkspaceDir) {
        setCloneParentDir((prev) => (prev.trim() ? prev : data.defaultWorkspaceDir));
        setCreateParentDir((prev) => (prev.trim() ? prev : data.defaultWorkspaceDir));
      }
      if (data.connected) {
        setCreateRemote(true);
      }
    } catch {
      // Older server fallback: user can still use direct URL or existing folder.
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const loadGithubRepos = useCallback(async () => {
    setLoadingRepos(true);
    try {
      const response = await api.github.repos('', 100);
      if (!response.ok) return;
      const data = (await response.json()) as {
        connected?: boolean;
        defaultWorkspaceDir?: string;
        repos?: GithubRepoListItem[];
      };
      if (data.defaultWorkspaceDir) {
        setCloneParentDir((prev) => (prev.trim() ? prev : data.defaultWorkspaceDir!));
      }
      setRepos(Array.isArray(data.repos) ? data.repos : []);
    } catch {
      setRepos([]);
    } finally {
      setLoadingRepos(false);
    }
  }, []);

  const loadLocalGitRepos = useCallback(async () => {
    try {
      const response = await api.github.localRepos();
      if (!response.ok) return;
      const data = (await response.json()) as { repos?: LocalGitRepoListItem[] };
      setLocalGitRepos(Array.isArray(data.repos) ? data.repos : []);
    } catch {
      setLocalGitRepos([]);
    }
  }, []);

  useEffect(() => {
    void loadGithubStatus();
    void loadLocalGitRepos();
  }, [loadGithubStatus, loadLocalGitRepos]);

  useEffect(() => {
    if (githubStatus?.connected) {
      void loadGithubRepos();
    } else {
      setRepos([]);
    }
  }, [githubStatus?.connected, loadGithubRepos]);

  const shouldLoadTokens =
    mode === 'github' && showDirectUrl && shouldShowGithubAuthentication(directGithubUrl);

  const autoSelectToken = useCallback((tokenId: string) => {
    setSelectedGithubToken(tokenId);
  }, []);

  const {
    tokens: availableTokens,
    loading: loadingTokens,
    loadError: tokenLoadError,
  } = useGithubTokens({
    shouldLoad: shouldLoadTokens,
    selectedTokenId: selectedGithubToken,
    onAutoSelectToken: autoSelectToken,
  });

  const filteredRepos = useMemo(() => {
    const q = repoQuery.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter((repo) => `${repo.fullName} ${repo.description ?? ''}`.toLowerCase().includes(q));
  }, [repoQuery, repos]);

  const createPathPreview = useMemo(() => {
    const name = newProjectName.trim();
    const parent = createParentDir.trim();
    if (!name || !parent) return '';
    return joinFolderPath(parent, name);
  }, [createParentDir, newProjectName]);

  const handleCloneRepoItem = async (repo: GithubRepoListItem) => {
    if (isBusy) return;
    setError(null);

    if (repo.localProject) {
      onProjectCreated?.({ projectId: repo.localProject.projectId, path: repo.localProject.path });
      onClose();
      return;
    }

    setIsBusy(true);
    setCloneProgress('');

    try {
      if (repo.localFolder) {
        setBusyLabel(t('projectWizard.existingTab.addingButton'));
        const project = await createProjectRequest({ path: repo.localFolder });
        onProjectCreated?.(project);
        onClose();
        return;
      }

      const parent = cloneParentDir.trim();
      if (!parent) {
        setError(t('projectWizard.errors.providePath'));
        return;
      }

      setBusyLabel(t('projectWizard.githubTab.cloneButton'));
      const project = await cloneWorkspaceWithProgress(
        {
          workspacePath: parent,
          githubUrl: repo.cloneUrl,
          tokenMode: 'none',
          selectedGithubToken: '',
          newGithubToken: '',
          useConnectedGithub: true,
        },
        { onProgress: setCloneProgress },
      );
      onProjectCreated?.(project);
      onClose();
    } catch (caughtError) {
      const msg = caughtError instanceof Error ? caughtError.message : t('projectWizard.errors.failedToCreate');
      setError(friendlyWorkspaceError(msg, t));
    } finally {
      setIsBusy(false);
      setBusyLabel('');
    }
  };

  const handleDirectUrlClone = async () => {
    if (isBusy) return;
    setError(null);
    const parent = cloneParentDir.trim();
    if (!parent) {
      setError(t('projectWizard.errors.providePath'));
      return;
    }
    if (!isCloneWorkflow(directGithubUrl)) {
      return;
    }

    setIsBusy(true);
    setBusyLabel(t('projectWizard.githubTab.cloneButton'));
    setCloneProgress('');
    try {
      const project = await cloneWorkspaceWithProgress(
        {
          workspacePath: parent,
          githubUrl: directGithubUrl,
          tokenMode,
          selectedGithubToken,
          newGithubToken,
          useConnectedGithub: tokenMode === 'none' && Boolean(githubStatus?.connected),
        },
        { onProgress: setCloneProgress },
      );
      onProjectCreated?.(project);
      onClose();
    } catch (caughtError) {
      const msg = caughtError instanceof Error ? caughtError.message : t('projectWizard.errors.failedToCreate');
      setError(friendlyWorkspaceError(msg, t));
    } finally {
      setIsBusy(false);
      setBusyLabel('');
    }
  };

  const handleCreateNewProject = async () => {
    if (isBusy) return;
    setError(null);
    const name = newProjectName.trim();
    const parent = createParentDir.trim();
    if (!name || !parent) {
      setError(t('projectWizard.errors.providePath'));
      return;
    }

    setIsBusy(true);
    setBusyLabel(t('projectWizard.createTab.creatingButton'));
    try {
      const response = await api.github.createProject({
        parentPath: parent,
        name,
        gitInit: createRemote ? true : gitInit,
        createRemote: Boolean(createRemote && githubStatus?.connected),
        visibility,
        description: description.trim() || undefined,
        initialCommit: true,
      });
      const data = (await response.json()) as {
        project?: Record<string, unknown>;
        error?: unknown;
      };
      if (!response.ok) {
        const msg = readApiErrorMessage(data) || t('projectWizard.errors.failedToCreate');
        setError(friendlyWorkspaceError(msg, t));
        return;
      }
      onProjectCreated?.(data.project);
      onClose();
    } catch (caughtError) {
      const msg = caughtError instanceof Error ? caughtError.message : t('projectWizard.errors.failedToCreate');
      setError(friendlyWorkspaceError(msg, t));
    } finally {
      setIsBusy(false);
      setBusyLabel('');
    }
  };

  const toggleDiscoveredPath = useCallback((folderPath: string) => {
    setSelectedDiscoveredPaths((previous) => (
      previous.includes(folderPath)
        ? previous.filter((item) => item !== folderPath)
        : [...previous, folderPath]
    ));
  }, []);

  const handleAddExistingFolder = async () => {
    if (isBusy) return;
    setError(null);
    const paths = selectedDiscoveredPaths.length > 0
      ? selectedDiscoveredPaths
      : existingPath.trim()
        ? [existingPath.trim()]
        : [];
    if (paths.length === 0) {
      setError(t('projectWizard.errors.providePath'));
      return;
    }

    setIsBusy(true);
    setBusyLabel(t('projectWizard.existingTab.addingButton'));
    try {
      if (selectedDiscoveredPaths.length > 0 && selectedDiscoveredProviders.length > 0 && typeof api.importProjectHistory === 'function') {
        const response = await api.importProjectHistory({
          providers: selectedDiscoveredProviders,
          projectPaths: selectedDiscoveredPaths,
          mode: 'merge',
        });
        const data = (await response.json()) as {
          importedProjects?: Array<Record<string, unknown>>;
          error?: unknown;
        };
        if (!response.ok) {
          throw new Error(readApiErrorMessage(data) || t('projectWizard.errors.failedToCreate'));
        }
        for (const project of data.importedProjects ?? []) {
          onProjectCreated?.(project);
        }
        onClose();
        return;
      }

      let lastProject: Record<string, unknown> | undefined;
      for (const path of paths) {
        lastProject = await createProjectRequest({ path });
        onProjectCreated?.(lastProject);
      }
      onClose();
    } catch (caughtError) {
      const msg = caughtError instanceof Error ? caughtError.message : t('projectWizard.errors.failedToCreate');
      setError(friendlyWorkspaceError(msg, t));
    } finally {
      setIsBusy(false);
      setBusyLabel('');
    }
  };

  const modeTabs: Array<{ id: WizardMode; label: string; icon: typeof Github }> = [
    { id: 'github', label: t('projectWizard.modes.github'), icon: Github },
    { id: 'create', label: t('projectWizard.modes.create'), icon: Plus },
    { id: 'existing', label: t('projectWizard.modes.existing'), icon: FolderOpen },
  ];

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-0 backdrop-blur-sm sm:p-4">
      <div className="flex h-full w-full flex-col overflow-hidden rounded-none border-0 border-border bg-background shadow-xl sm:h-auto sm:max-h-[88vh] sm:max-w-2xl sm:rounded-xl sm:border">
        <div className="flex items-center justify-between border-b border-border px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <FolderPlus className="h-4 w-4" />
            </div>
            <h3 className="text-lg font-semibold text-foreground">
              {t('projectWizard.title')}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
            disabled={isBusy}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="border-b border-border bg-muted/20 px-6 py-2.5">
          <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-muted/60 p-1" role="tablist">
            {modeTabs.map(({ id, label, icon: Icon }) => {
              const active = mode === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={isBusy}
                  data-naru={`wizard-mode-${id}`}
                  onClick={() => {
                    setMode(id);
                    setError(null);
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium transition-colors sm:text-sm ${
                    active
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          {error && <ErrorBanner message={error} />}

          {isBusy && cloneProgress && (
            <div className="flex items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3.5 py-2.5 text-xs text-foreground">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
              <span className="truncate font-mono">{cloneProgress}</span>
            </div>
          )}

          {mode === 'github' && (
            <div className="space-y-4">
              <GithubAccountConnectCard
                status={githubStatus}
                loading={loadingStatus}
                compact
                onRefresh={loadGithubStatus}
                onConnected={() => {
                  void loadGithubRepos();
                }}
              />

              <div>
                <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                  {t('projectWizard.githubTab.saveInLabel')}
                </label>
                <WorkspacePathField
                  value={cloneParentDir}
                  initialBrowsePath={githubStatus?.defaultWorkspaceDir}
                  disabled={isBusy}
                  onChange={setCloneParentDir}
                  onAdvanceToConfirm={() => undefined}
                />
              </div>

              {githubStatus?.connected && (
                <div className="space-y-2.5">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      type="text"
                      value={repoQuery}
                      onChange={(event) => setRepoQuery(event.target.value)}
                      placeholder={t('projectWizard.githubTab.searchPlaceholder')}
                      className="w-full pl-9"
                      disabled={isBusy}
                    />
                  </div>

                  {loadingRepos ? (
                    <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{t('projectWizard.githubTab.loadingRepos')}</span>
                    </div>
                  ) : filteredRepos.length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">
                      {t('projectWizard.githubTab.emptyRepos')}
                    </p>
                  ) : (
                    <div className="max-h-64 divide-y divide-border overflow-y-auto rounded-xl border border-border">
                      {filteredRepos.map((repo) => (
                        <div
                          key={repo.fullName}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-muted/30"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              {repo.private ? (
                                <Lock className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                              ) : (
                                <Globe className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                              )}
                              <span className="truncate text-sm font-medium text-foreground">
                                {repo.fullName}
                              </span>
                              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                                {repo.private
                                  ? t('projectWizard.githubTab.privateBadge')
                                  : t('projectWizard.githubTab.publicBadge')}
                              </span>
                              {repo.localProject && (
                                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                                  <Check className="h-2.5 w-2.5" />
                                  {t('projectWizard.githubTab.registeredBadge')}
                                </span>
                              )}
                              {!repo.localProject && repo.localFolder && (
                                <span className="shrink-0 rounded-full bg-blue-500/15 px-2 py-0.5 text-[10px] font-medium text-blue-700 dark:text-blue-300">
                                  {t('projectWizard.githubTab.localFolderBadge')}
                                </span>
                              )}
                            </div>
                            {repo.description && (
                              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                {repo.description}
                              </p>
                            )}
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant={repo.localProject ? 'outline' : 'default'}
                            disabled={isBusy}
                            onClick={() => void handleCloneRepoItem(repo)}
                            className="shrink-0"
                          >
                            {repo.localProject
                              ? t('projectWizard.githubTab.registeredBadge')
                              : repo.localFolder
                                ? t('projectWizard.githubTab.connectLocalButton')
                                : t('projectWizard.githubTab.cloneButton')}
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="border-t border-border pt-3">
                <button
                  type="button"
                  onClick={() => setShowDirectUrl((prev) => !prev)}
                  className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                  data-naru="wizard-direct-url-toggle"
                  aria-expanded={showDirectUrl}
                >
                  <ChevronRight className={`h-3.5 w-3.5 transition-transform ${showDirectUrl ? 'rotate-90' : ''}`} />
                  {t('projectWizard.githubTab.directUrlToggle')}
                </button>
                {showDirectUrl && (
                  <div className="mt-3 space-y-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                        {t('projectWizard.step2.githubUrl')}
                      </label>
                      <Input
                        type="text"
                        value={directGithubUrl}
                        onChange={(event) => setDirectGithubUrl(event.target.value)}
                        placeholder="https://github.com/username/repository"
                        className="w-full"
                        disabled={isBusy}
                      />
                    </div>
                    {shouldShowGithubAuthentication(directGithubUrl) && (
                      <GithubAuthenticationCard
                        tokenMode={tokenMode}
                        selectedGithubToken={selectedGithubToken}
                        newGithubToken={newGithubToken}
                        availableTokens={availableTokens}
                        loadingTokens={loadingTokens}
                        tokenLoadError={tokenLoadError}
                        onTokenModeChange={setTokenMode}
                        onSelectedGithubTokenChange={setSelectedGithubToken}
                        onNewGithubTokenChange={setNewGithubToken}
                      />
                    )}
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        disabled={isBusy || !directGithubUrl.trim() || !cloneParentDir.trim()}
                        onClick={() => void handleDirectUrlClone()}
                      >
                        {isBusy ? busyLabel : t('projectWizard.githubTab.cloneButton')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {mode === 'create' && (
            <div className="space-y-4">
              <div>
                <label className="mb-1.5 block text-sm font-medium text-foreground">
                  {t('projectWizard.createTab.nameLabel')}
                </label>
                <Input
                  type="text"
                  value={newProjectName}
                  onChange={(event) => setNewProjectName(event.target.value)}
                  placeholder={t('projectWizard.createTab.namePlaceholder')}
                  className="w-full"
                  disabled={isBusy}
                  autoFocus
                />
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-medium text-foreground">
                  {t('projectWizard.createTab.parentLabel')}
                </label>
                <WorkspacePathField
                  value={createParentDir}
                  initialBrowsePath={githubStatus?.defaultWorkspaceDir}
                  disabled={isBusy}
                  onChange={setCreateParentDir}
                  onAdvanceToConfirm={() => undefined}
                />
                {createPathPreview && (
                  <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                    {t('projectWizard.createTab.pathPreview', { path: createPathPreview })}
                  </p>
                )}
              </div>

              <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-4">
                <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={createRemote ? true : gitInit}
                    disabled={isBusy || createRemote}
                    onChange={(event) => setGitInit(event.target.checked)}
                    className="h-4 w-4 rounded border-border"
                  />
                  <GitBranch className="h-4 w-4 text-muted-foreground" />
                  <span>{t('projectWizard.createTab.gitInitLabel')}</span>
                </label>

                <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={createRemote}
                    disabled={isBusy || !githubStatus?.connected}
                    onChange={(event) => setCreateRemote(event.target.checked)}
                    className="h-4 w-4 rounded border-border"
                  />
                  <Github className="h-4 w-4 text-muted-foreground" />
                  <span>{t('projectWizard.createTab.createRemoteLabel')}</span>
                </label>

                {!githubStatus?.connected && (
                  <div className="space-y-2 pt-1">
                    <p className="text-xs text-muted-foreground">
                      {t('projectWizard.createTab.createRemoteNeedLogin')}
                    </p>
                    <GithubAccountConnectCard
                      status={githubStatus}
                      loading={loadingStatus}
                      compact
                      onRefresh={loadGithubStatus}
                      onConnected={() => setCreateRemote(true)}
                    />
                  </div>
                )}

                {githubStatus?.connected && createRemote && (
                  <div className="space-y-3 border-t border-border pt-3">
                    <div>
                      <span className="mb-1.5 block text-xs font-medium text-muted-foreground">
                        {t('projectWizard.createTab.visibilityLabel')}
                      </span>
                      <div className="grid grid-cols-2 gap-2">
                        {(['private', 'public'] as const).map((option) => (
                          <button
                            key={option}
                            type="button"
                            disabled={isBusy}
                            onClick={() => setVisibility(option)}
                            className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                              visibility === option
                                ? 'border-primary bg-primary/10 text-foreground'
                                : 'border-border bg-background text-muted-foreground hover:text-foreground'
                            }`}
                          >
                            {option === 'private' ? <Lock className="h-3.5 w-3.5" /> : <Globe className="h-3.5 w-3.5" />}
                            {option === 'private'
                              ? t('projectWizard.createTab.privateOption')
                              : t('projectWizard.createTab.publicOption')}
                          </button>
                        ))}
                      </div>
                    </div>
                    <Input
                      type="text"
                      value={description}
                      onChange={(event) => setDescription(event.target.value)}
                      placeholder={t('projectWizard.createTab.descriptionPlaceholder')}
                      disabled={isBusy}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {mode === 'existing' && (
            <div className="space-y-4">
              <div>
                <label className="mb-1.5 block text-sm font-medium text-foreground">
                  {t('projectWizard.step2.newPath')}
                </label>
                <WorkspacePathField
                  value={existingPath}
                  initialBrowsePath={githubStatus?.defaultWorkspaceDir}
                  disabled={isBusy}
                  onChange={setExistingPath}
                  onAdvanceToConfirm={() => void handleAddExistingFolder()}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {t('projectWizard.step2.newHelp')}
                </p>
              </div>

              <DiscoveredFolders
                workspacePath={existingPath}
                disabled={isBusy}
                onSelect={setExistingPath}
                selectedPaths={selectedDiscoveredPaths}
                onToggleSelectPath={toggleDiscoveredPath}
                onSelectPaths={setSelectedDiscoveredPaths}
                selectedProviders={selectedDiscoveredProviders}
                onChangeProviders={setSelectedDiscoveredProviders}
              />

              {localGitRepos.length > 0 && (
                <div className="space-y-2">
                  <div>
                    <div className="text-sm font-medium text-foreground">
                      {t('projectWizard.existingTab.localGitTitle')}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {t('projectWizard.existingTab.localGitHelp')}
                    </p>
                  </div>
                  <div className="max-h-52 divide-y divide-border overflow-y-auto rounded-xl border border-border">
                    {localGitRepos.map((repo) => {
                      const picked = existingPath.trim() === repo.path;
                      return (
                        <button
                          key={repo.path}
                          type="button"
                          disabled={isBusy}
                          onClick={() => setExistingPath(repo.path)}
                          className={`flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/40 ${
                            picked ? 'bg-primary/5' : ''
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <FolderGit2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                              <span className="truncate text-sm font-medium text-foreground">{repo.name}</span>
                              {repo.branch && (
                                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                                  {repo.branch}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                              {repo.remoteName || repo.path}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border px-6 py-4">
          <Button type="button" variant="outline" onClick={onClose} disabled={isBusy}>
            {t('buttons.cancel')}
          </Button>
          {mode === 'create' && (
            <Button
              type="button"
              disabled={isBusy || !newProjectName.trim() || !createParentDir.trim()}
              onClick={() => void handleCreateNewProject()}
            >
              {isBusy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {isBusy ? busyLabel : t('projectWizard.createTab.submitButton')}
            </Button>
          )}
          {mode === 'existing' && (
            <Button
              type="button"
              disabled={isBusy || (selectedDiscoveredPaths.length === 0 && !existingPath.trim())}
              onClick={() => void handleAddExistingFolder()}
            >
              {isBusy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {isBusy
                ? busyLabel
                : selectedDiscoveredPaths.length > 0
                  ? t('projectWizard.discovered.addSelected', {
                    count: selectedDiscoveredPaths.length,
                    defaultValue: 'Add {{count}} selected',
                  })
                  : t('projectWizard.existingTab.submitButton')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
