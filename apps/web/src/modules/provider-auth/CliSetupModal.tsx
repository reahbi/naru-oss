import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle2, KeyRound, Loader2, LogIn, RotateCcw, ShieldCheck, X } from 'lucide-react';

import { api } from '@/shared/api';
import type { LLMProvider } from '@/shared/types';
import ProviderLoginModal from '@/modules/provider-auth/ProviderLoginModal';
import {
  initialGuideState,
  onExit,
  onOutput,
  onTick,
  type GuideState,
  type SetupMode,
  type SetupStage,
} from '@/modules/provider-auth/cliSetupGuide';

const PROVIDER_NAMES: Partial<Record<LLMProvider, string>> = {
  claude: 'Claude',
  gemini: 'Gemini (Antigravity)',
  codex: 'Codex',
};

type SetupPlan = {
  platform: string;
  installed: boolean;
  installCommand: string | null;
  updateCommand: string | null;
};

type CliSetupModalProps = {
  /** The AI to install or update; null keeps the window closed. */
  provider: LLMProvider | null;
  mode: SetupMode;
  /** The AI reports a working sign-in (the host re-checks while the window is open). */
  connected: boolean;
  onClose: () => void;
};

/**
 * naru (ai-cli-install, docs/specs/ai-cli-install.md §3): installs or updates an
 * AI CLI in the in-app terminal with nobody typing a command. The server picks
 * the official installer for this computer; the guide above the terminal follows
 * the output and says, in one sentence, what (if anything) the person must do:
 * type this computer's password, press Yes on a Windows prompt, or sign in.
 * Used by the first screen's AI cards and by Settings › AI.
 */
export default function CliSetupModal({ provider, mode, connected, onClose }: CliSetupModalProps) {
  const { t } = useTranslation('common');
  const [plan, setPlan] = useState<SetupPlan | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [guide, setGuide] = useState<GuideState>(() => initialGuideState(mode, Date.now()));
  const platformRef = useRef<string | null>(null);

  useEffect(() => {
    setPlan(null);
    setLoadFailed(false);
    setAttempt(0);
    setGuide(initialGuideState(mode, Date.now()));
    if (!provider) return undefined;
    let cancelled = false;
    void (async () => {
      try {
        const response = await api.providers.setup(provider);
        const payload = (await response.json()) as { success?: boolean; data?: SetupPlan };
        if (cancelled) return;
        if (!response.ok || !payload.data) throw new Error('setup plan unavailable');
        platformRef.current = payload.data.platform;
        setPlan(payload.data);
      } catch {
        if (!cancelled) setLoadFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [provider, mode]);

  useEffect(() => {
    if (!provider) return undefined;
    const timer = window.setInterval(() => {
      setGuide((state) => onTick(state, Date.now(), platformRef.current));
    }, 2000);
    return () => window.clearInterval(timer);
  }, [provider]);

  const handleOutput = useCallback((text: string) => {
    setGuide((state) => onOutput(state, text, Date.now()));
  }, []);
  const handleComplete = useCallback((exitCode: number) => {
    setGuide((state) => onExit(state, exitCode));
  }, []);
  const retry = useCallback(() => {
    setGuide(initialGuideState(mode, Date.now()));
    setAttempt((value) => value + 1);
  }, [mode]);

  if (!provider) return null;

  const name = PROVIDER_NAMES[provider] ?? provider;
  const title = mode === 'update' ? t('cliSetup.updateTitle', { name }) : t('cliSetup.installTitle', { name });
  const command = plan ? (mode === 'update' ? plan.updateCommand : plan.installCommand) : null;

  if (loadFailed || (plan && !command)) {
    return (
      <div data-escape-layer className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4">
        <div className="w-full max-w-md rounded-lg bg-card p-5 shadow-xl" data-naru="cli-setup-unavailable">
          <div className="flex items-start justify-between gap-3">
            <h3 className="text-base font-semibold text-foreground">{title}</h3>
            <button type="button" onClick={onClose} aria-label={t('cliSetup.close')} className="text-muted-foreground hover:text-foreground">
              <X className="h-5 w-5" />
            </button>
          </div>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            {loadFailed ? t('cliSetup.loadFailed') : t('cliSetup.notOffered', { name })}
          </p>
        </div>
      </div>
    );
  }
  if (!plan || !command) return null;

  // A working sign-in ends the story, whatever the terminal is still showing.
  const stage: SetupStage = connected && mode === 'install' && guide.stage !== 'failed' && guide.base === 'signin'
    ? 'connected'
    : guide.stage;

  return (
    <ProviderLoginModal
      key={`${provider}-${mode}-${attempt}`}
      isOpen
      onClose={onClose}
      provider={provider}
      customCommand={command}
      titleOverride={title}
      onComplete={handleComplete}
      onOutputText={handleOutput}
      banner={<SetupGuideBanner stage={stage} mode={mode} name={name} reason={guide.reason} onRetry={retry} onDone={onClose} />}
    />
  );
}

type SetupGuideBannerProps = {
  stage: SetupStage;
  mode: SetupMode;
  name: string;
  reason: GuideState['reason'];
  onRetry: () => void;
  onDone: () => void;
};

function SetupGuideBanner({ stage, mode, name, reason, onRetry, onDone }: SetupGuideBannerProps) {
  const { t } = useTranslation('common');
  const icon = {
    working: <Loader2 className="h-4 w-4 flex-shrink-0 animate-spin" />,
    password: <KeyRound className="h-4 w-4 flex-shrink-0" />,
    approval: <ShieldCheck className="h-4 w-4 flex-shrink-0" />,
    signin: <LogIn className="h-4 w-4 flex-shrink-0" />,
    installedOnly: <CheckCircle2 className="h-4 w-4 flex-shrink-0" />,
    updated: <CheckCircle2 className="h-4 w-4 flex-shrink-0" />,
    connected: <CheckCircle2 className="h-4 w-4 flex-shrink-0" />,
    failed: <AlertTriangle className="h-4 w-4 flex-shrink-0" />,
  }[stage];
  const text = stage === 'working'
    ? t(mode === 'update' ? 'cliSetup.stage.updating' : 'cliSetup.stage.installing', { name })
    : stage === 'failed'
      ? t('cliSetup.stage.failed', { reason: t(`cliSetup.reason.${reason ?? 'unknown'}`) })
      : t(`cliSetup.stage.${stage}`, { name });
  const finished = stage === 'connected' || stage === 'updated' || stage === 'installedOnly';

  return (
    <div className="flex items-center gap-2.5" data-naru="cli-setup-guide" data-stage={stage}>
      {icon}
      <span className={`flex-1 ${stage === 'password' || stage === 'approval' ? 'font-semibold' : ''}`}>{text}</span>
      {stage === 'failed' && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex flex-shrink-0 items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground hover:opacity-90"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t('cliSetup.retry')}
        </button>
      )}
      {finished && (
        <button
          type="button"
          onClick={onDone}
          className="flex-shrink-0 rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground hover:opacity-90"
        >
          {t('cliSetup.done')}
        </button>
      )}
    </div>
  );
}
