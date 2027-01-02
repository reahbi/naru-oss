import { Check, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { GithubAccountInfo, GithubConnectionStatus, LLMProvider } from '@/shared/types';
import { api, readApiErrorMessage } from '@/shared/api';
import { notifyProviderModelsChanged } from '@/shared/constants';
import { CliSetupModal, ProviderLoginModal, useLoginWindowRecheck, useProviderAuthStatus } from '@/modules/provider-auth';
import {
  isFreshLogin,
  snapshotLoginBaseline,
  type LoginBaseline,
} from '@/modules/provider-auth/hooks/useLoginWindowRecheck';
import AgentConnectionsStep from '@/modules/onboarding/AgentConnectionsStep';
import GitConfigurationStep from '@/modules/onboarding/GitConfigurationStep';
import ImportProjectsStep, {
  countProjectSessionsForProviders,
  type ImportCandidatesPayload,
} from '@/modules/onboarding/ImportProjectsStep';
import OnboardingStepProgress, { type OnboardingStepKey } from '@/modules/onboarding/OnboardingStepProgress';
import ScreenShareStep, { useScreenShareOffer } from '@/modules/onboarding/ScreenShareStep';
import VoiceSetupStep from '@/modules/onboarding/VoiceSetupStep';
import { useDictationSetup } from '@/modules/dictation-setup';
import { useScenes } from '@/shared/context/UiStyleContext';
import { AuthLanguagePicker } from '@/modules/auth';
import { SumukBoat, SumukLandscape } from '@/shared/ui';

const gitEmailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const readErrorMessageFromResponse = async (response: Response, fallback: string) => {
  try {
    return readApiErrorMessage(await response.json()) ?? fallback;
  } catch {
    return fallback;
  }
};

type OnboardingProps = {
  onComplete?: () => void | Promise<void>;
  /** True when naru's own install folder was pre-registered on this fresh install. */
  hasInstallProject?: boolean;
};

/** Used by the auth module's ProtectedRoute to run first-time git and agent setup before the app loads. */
export default function Onboarding({ onComplete, hasInstallProject = false }: OnboardingProps) {
  const { t, i18n } = useTranslation('auth');
  const isSumuk = useScenes().firstScreen === 'landscape';
  const ko = (i18n?.resolvedLanguage ?? i18n?.language ?? 'ko').startsWith('ko');
  const [currentStep, setCurrentStep] = useState(0);
  const [gitName, setGitName] = useState('');
  const [gitEmail, setGitEmail] = useState('');
  const [githubStatus, setGithubStatus] = useState<GithubConnectionStatus | null>(null);
  const [githubLoading, setGithubLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [activeLoginProvider, setActiveLoginProvider] = useState<LLMProvider | null>(null);
  // naru (ai-cli-install): the AI whose installer is running in the setup window.
  const [installProvider, setInstallProvider] = useState<LLMProvider | null>(null);
  const {
    providerAuthStatus,
    checkProviderAuthStatus,
    refreshProviderAuthStatuses,
  } = useProviderAuthStatus();

  // naru (2026-12-09): offer "speak to type" when this computer can install it and has none yet.
  // Decided on the first step and kept, so the steps do not shift under the user.
  const { status: dictation } = useDictationSetup();
  const [offerVoice, setOfferVoice] = useState(false);
  useEffect(() => {
    if (currentStep === 0 && dictation?.supported && !dictation.configured) setOfferVoice(true);
  }, [currentStep, dictation]);
  // naru (specs/computer-screen.md §9): offer "share this computer's screen" the same way.
  const screenOffer = useScreenShareOffer();
  const [offerScreen, setOfferScreen] = useState(false);
  useEffect(() => {
    if (currentStep === 0 && screenOffer) setOfferScreen(true);
  }, [currentStep, screenOffer]);
  // naru (onboarding-history-import): offer importing existing local AI projects only when found.
  const [importCandidates, setImportCandidates] = useState<ImportCandidatesPayload | null>(null);
  const [offerImport, setOfferImport] = useState(false);
  const [selectedImportProviders, setSelectedImportProviders] = useState<LLMProvider[]>([]);
  const [selectedImportPaths, setSelectedImportPaths] = useState<string[]>([]);
  useEffect(() => {
    if (currentStep === 0 && importCandidates && importCandidates.projects.length > 0) {
      setOfferImport(true);
    }
  }, [currentStep, importCandidates]);
  const steps: OnboardingStepKey[] = [
    'agents',
    ...(offerVoice ? ['voice' as const] : []),
    ...(offerScreen ? ['screen' as const] : []),
    ...(offerImport ? ['projects' as const] : []),
    'git',
  ];
  const stepKey = steps[Math.min(currentStep, steps.length - 1)];
  const lastStep = steps.length - 1;

  const previousActiveLoginProviderRef = useRef<LLMProvider | null | undefined>(undefined);
  const loginBaselineRef = useRef<LoginBaseline | null>(null);
  const handleDetectedLogin = useCallback((provider: LLMProvider) => {
    setActiveLoginProvider((current) => (current === provider ? null : current));
    notifyProviderModelsChanged(provider);
  }, []);
  // A finished login shows up while the window is still open (naru 2026-12-08)
  // and closes the CLI login modal automatically once detected.
  useLoginWindowRecheck(activeLoginProvider, checkProviderAuthStatus, {
    baseline: loginBaselineRef.current,
    onLoginDetected: handleDetectedLogin,
  });
  useLoginWindowRecheck(installProvider, checkProviderAuthStatus);

  const loadGitConfig = useCallback(async () => {
    try {
      const response = await api.user.gitConfig();
      if (!response.ok) {
        return;
      }

      const payload = (await response.json()) as { gitName?: string; gitEmail?: string };
      if (payload.gitName) {
        setGitName(payload.gitName);
      }
      if (payload.gitEmail) {
        setGitEmail(payload.gitEmail);
      }
    } catch (caughtError) {
      console.error('Error loading git config:', caughtError);
    }
  }, []);

  const applyGithubAccountToIdentity = useCallback((account: GithubAccountInfo) => {
    setGitName((prev) => (prev.trim() ? prev : (account.name || account.login)));
    setGitEmail((prev) => (prev.trim() ? prev : (account.email || prev)));
  }, []);

  const loadGithubStatus = useCallback(async () => {
    setGithubLoading(true);
    try {
      const response = await api.github.status();
      if (!response.ok) return;
      const payload = (await response.json()) as GithubConnectionStatus;
      setGithubStatus(payload);
      if (payload.connected && payload.account) {
        applyGithubAccountToIdentity(payload.account);
      }
    } catch {
      // Optional during onboarding — older servers or offline machines simply skip.
    } finally {
      setGithubLoading(false);
    }
  }, [applyGithubAccountToIdentity]);

  const loadImportCandidates = useCallback(async () => {
    try {
      if (typeof api.projectImportCandidates !== 'function') return;
      const response = await api.projectImportCandidates();
      if (!response.ok) return;
      const payload = (await response.json()) as ImportCandidatesPayload;
      if (!Array.isArray(payload?.projects) || !Array.isArray(payload?.providers)) return;
      setImportCandidates(payload);
      setSelectedImportProviders(payload.providers.map((entry) => entry.provider));
    } catch {
      // Optional during onboarding — older servers simply skip this step.
    }
  }, []);

  useEffect(() => {
    void loadGitConfig();
    void loadGithubStatus();
    void loadImportCandidates();
    void refreshProviderAuthStatuses();
  }, [loadGitConfig, loadGithubStatus, loadImportCandidates, refreshProviderAuthStatuses]);

  const handleToggleImportProvider = useCallback((provider: LLMProvider) => {
    setSelectedImportProviders((previous) => {
      const next = previous.includes(provider)
        ? previous.filter((item) => item !== provider)
        : [...previous, provider];
      if (importCandidates) {
        const stillVisible = new Set(
          importCandidates.projects
            .filter((project) => countProjectSessionsForProviders(project, next) > 0)
            .map((project) => project.path),
        );
        setSelectedImportPaths((paths) => paths.filter((item) => stillVisible.has(item)));
      }
      return next;
    });
  }, [importCandidates]);

  const handleToggleImportPath = useCallback((projectPath: string) => {
    setSelectedImportPaths((previous) => (
      previous.includes(projectPath)
        ? previous.filter((item) => item !== projectPath)
        : [...previous, projectPath]
    ));
  }, []);

  useEffect(() => {
    const previousProvider = previousActiveLoginProviderRef.current;
    previousActiveLoginProviderRef.current = activeLoginProvider;

    const didCloseModal = previousProvider !== undefined
      && previousProvider !== null
      && activeLoginProvider === null;

    // Refresh statuses after the login modal is closed.
    if (didCloseModal) {
      void refreshProviderAuthStatuses();
    }
  }, [activeLoginProvider, refreshProviderAuthStatuses]);

  const handleProviderLoginOpen = (provider: LLMProvider) => {
    loginBaselineRef.current = snapshotLoginBaseline(providerAuthStatus[provider]);
    setActiveLoginProvider(provider);
  };

  const closeInstall = () => {
    const provider = installProvider;
    setInstallProvider(null);
    void refreshProviderAuthStatuses();
    if (provider) {
      notifyProviderModelsChanged(provider);
    }
  };

  const handleLoginComplete = (exitCode: number) => {
    const provider = activeLoginProvider;
    if (!provider) {
      return;
    }
    void (async () => {
      const authStatus = await checkProviderAuthStatus(provider);
      if ((exitCode === 0 && authStatus.authenticated) || isFreshLogin(loginBaselineRef.current, authStatus)) {
        setActiveLoginProvider((current) => (current === provider ? null : current));
        notifyProviderModelsChanged(provider);
      }
    })();
  };

  const handleNextStep = () => {
    setErrorMessage('');
    setCurrentStep((previous) => previous + 1);
  };

  const handlePreviousStep = () => {
    setErrorMessage('');
    setCurrentStep((previous) => previous - 1);
  };

  const completeAndFinish = async () => {
    if (offerImport && selectedImportPaths.length > 0 && selectedImportProviders.length > 0 && typeof api.importProjectHistory === 'function') {
      const importResponse = await api.importProjectHistory({
        providers: selectedImportProviders,
        projectPaths: selectedImportPaths,
        mode: 'replace',
      });
      if (!importResponse.ok) {
        const message = await readErrorMessageFromResponse(importResponse, t('onboarding.errorCompleteOnboarding'));
        throw new Error(message);
      }
    }

    const response = await api.user.completeOnboarding();
    if (!response.ok) {
      const message = await readErrorMessageFromResponse(response, t('onboarding.errorCompleteOnboarding'));
      throw new Error(message);
    }

    await onComplete?.();
  };

  /** The git step is optional: a non-developer can finish without setting a git identity. */
  const handleSkipGitAndFinish = async () => {
    setIsSubmitting(true);
    setErrorMessage('');
    try {
      await completeAndFinish();
    } catch (caughtError) {
      setErrorMessage(caughtError instanceof Error ? caughtError.message : t('onboarding.errorCompleteOnboarding'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFinish = async () => {
    setErrorMessage('');
    const trimmedName = gitName.trim();
    const trimmedEmail = gitEmail.trim();
    const hasAnyGitInput = Boolean(trimmedName || trimmedEmail);

    if (hasAnyGitInput) {
      if (!trimmedName || !trimmedEmail) {
        setErrorMessage(t('onboarding.errorNameEmailRequired'));
        return;
      }

      if (!gitEmailPattern.test(trimmedEmail)) {
        setErrorMessage(t('onboarding.errorInvalidEmail'));
        return;
      }
    }

    setIsSubmitting(true);
    try {
      if (hasAnyGitInput) {
        const gitResponse = await api.user.updateGitConfig(trimmedName, trimmedEmail);
        if (!gitResponse.ok) {
          const message = await readErrorMessageFromResponse(gitResponse, t('onboarding.errorSaveGitConfig'));
          throw new Error(message);
        }
      }

      await completeAndFinish();
    } catch (caughtError) {
      setErrorMessage(caughtError instanceof Error ? caughtError.message : t('onboarding.errorCompleteOnboarding'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <div className="relative h-screen overflow-y-auto bg-background">
        <div className="fixed right-4 top-4 z-20"><AuthLanguagePicker /></div>
        {isSumuk ? (
          <SumukLandscape showVerse={false} />
        ) : (
          <div aria-hidden className="pointer-events-none fixed inset-0">
            <div className="absolute -top-40 left-1/2 h-[36rem] w-[36rem] -translate-x-1/2 rounded-full bg-primary/10 blur-3xl" />
            <div className="absolute -bottom-32 -left-24 h-[26rem] w-[26rem] rounded-full bg-primary/5 blur-3xl" />
            <div className="absolute inset-0 bg-[radial-gradient(hsl(var(--foreground)/0.04)_1px,transparent_1px)] opacity-60 [background-size:22px_22px]" />
          </div>
        )}

        <div className="relative mx-auto flex min-h-full w-full max-w-2xl items-center justify-center p-4">
          <div className="w-full py-3">
          {isSumuk && (
            <div className="mb-3.5 flex items-end justify-center gap-3 text-foreground" data-naru="onboarding-wordmark">
              <SumukBoat className="h-9 w-11" />
              <span className={`font-brush text-[30px] leading-none ${ko ? 'tracking-[4px]' : 'tracking-normal'}`}>
                {t('misc.brandSumuk')}
              </span>
            </div>
          )}
          <OnboardingStepProgress currentStep={currentStep} steps={steps} />

          <div className="rounded-2xl border border-border/70 bg-card/90 p-5 shadow-[0_24px_60px_-20px_hsl(var(--foreground)/0.18)] ring-1 ring-foreground/5 backdrop-blur-xl">
            {stepKey === 'agents' ? (
              <AgentConnectionsStep
                providerStatuses={providerAuthStatus}
                onOpenProviderLogin={handleProviderLoginOpen}
                onOpenProviderInstall={setInstallProvider}
              />
            ) : stepKey === 'voice' ? (
              <VoiceSetupStep />
            ) : stepKey === 'screen' ? (
              <ScreenShareStep />
            ) : stepKey === 'projects' && importCandidates ? (
              <ImportProjectsStep
                candidates={importCandidates}
                selectedProviders={selectedImportProviders}
                onToggleProvider={handleToggleImportProvider}
                selectedPaths={selectedImportPaths}
                onTogglePath={handleToggleImportPath}
                onSelectPaths={setSelectedImportPaths}
                hasInstallProject={hasInstallProject}
                disabled={isSubmitting}
              />
            ) : (
              <GitConfigurationStep
                gitName={gitName}
                gitEmail={gitEmail}
                isSubmitting={isSubmitting}
                githubStatus={githubStatus}
                githubLoading={githubLoading}
                onRefreshGithubStatus={loadGithubStatus}
                onGithubConnected={applyGithubAccountToIdentity}
                onGitNameChange={setGitName}
                onGitEmailChange={setGitEmail}
              />
            )}

              {errorMessage && (
                <div
                  role="alert"
                  className="mt-5 rounded-xl border border-destructive/30 bg-destructive/10 p-3.5"
                >
                  <p className="text-sm text-destructive">{errorMessage}</p>
                </div>
              )}

            <div className="mt-4 flex items-center justify-between border-t border-border pt-4">
              <button
                onClick={handlePreviousStep}
                disabled={currentStep === 0 || isSubmitting}
                className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-muted-foreground transition-colors duration-200 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ChevronLeft className="h-4 w-4" />
                {t('onboarding.previous')}
              </button>

              <div className="flex items-center gap-3">
                {stepKey === 'git' && (
                  <button
                    onClick={handleSkipGitAndFinish}
                    disabled={isSubmitting}
                    data-naru="onboarding-skip"
                    className="px-4 py-2 text-sm font-medium text-muted-foreground transition-colors duration-200 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {t('onboarding.skip')}
                  </button>
                )}
                {currentStep < lastStep ? (
                  <button
                    onClick={handleNextStep}
                    disabled={isSubmitting}
                    className="flex items-center gap-2 rounded-xl bg-primary px-6 py-2.5 font-medium text-primary-foreground shadow-lg shadow-primary/25 transition-all duration-200 hover:brightness-110 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none"
                  >
                    {t('onboarding.next')}
                    <ChevronRight className="h-4 w-4" />
                  </button>
                ) : (
                  <button
                    onClick={handleFinish}
                    disabled={isSubmitting}
                    className={isSumuk
                      ? 'flex items-center gap-2 rounded-xl bg-primary px-6 py-2.5 font-medium text-primary-foreground shadow-lg shadow-primary/25 transition-all duration-200 hover:brightness-110 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none'
                      : 'flex items-center gap-2 rounded-xl bg-emerald-600 px-6 py-2.5 font-medium text-white shadow-lg shadow-emerald-600/25 transition-all duration-200 hover:bg-emerald-700 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none'}
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        {t('onboarding.completing')}
                      </>
                    ) : (
                      <>
                        <Check className="h-4 w-4" />
                        {t('onboarding.completeSetup')}
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
          </div>
        </div>
      </div>

      {activeLoginProvider && (
        <ProviderLoginModal
          isOpen={Boolean(activeLoginProvider)}
          onClose={() => setActiveLoginProvider(null)}
          provider={activeLoginProvider}
          onComplete={handleLoginComplete}
        />
      )}

      <CliSetupModal
        provider={installProvider}
        mode="install"
        connected={Boolean(installProvider && providerAuthStatus[installProvider]?.authenticated)}
        onClose={closeInstall}
      />
    </>
  );
}
