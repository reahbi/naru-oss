import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { LLMProvider, ProviderAuthStatusMap } from '@/shared/types';
import AgentConnectionCard from '@/modules/onboarding/AgentConnectionCard';
import { useScenes } from '@/shared/context/UiStyleContext';

const INSTALL_GUIDES = [
  { name: 'Claude Code', href: 'https://code.claude.com' },
  { name: 'OpenAI Codex', href: 'https://openai.com/codex' },
  { name: 'Gemini (Antigravity)', href: 'https://antigravity.google/download' },
] as const;

type AgentConnectionsStepProps = {
  providerStatuses: ProviderAuthStatusMap;
  onOpenProviderLogin: (provider: LLMProvider) => void;
  /** naru (ai-cli-install): runs the official installer in the in-app terminal. */
  onOpenProviderInstall?: (provider: LLMProvider) => void;
};

/** The AIs naru installs itself (Codex comes with naru; Cursor and OpenCode keep the links). */
const INSTALLABLE: ReadonlySet<LLMProvider> = new Set<LLMProvider>(['claude', 'gemini']);

const providerCards = [
  {
    provider: 'claude' as const,
    title: 'Claude Code',
    connectedClassName: 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800',
    iconContainerClassName: 'bg-blue-100 dark:bg-blue-900/30',
    loginButtonClassName: 'bg-blue-600 hover:bg-blue-700',
  },
  {
    provider: 'cursor' as const,
    title: 'Cursor',
    connectedClassName: 'bg-purple-50 dark:bg-purple-900/20 border-purple-200 dark:border-purple-800',
    iconContainerClassName: 'bg-purple-100 dark:bg-purple-900/30',
    loginButtonClassName: 'bg-purple-600 hover:bg-purple-700',
  },
  {
    provider: 'codex' as const,
    title: 'OpenAI Codex',
    connectedClassName: 'bg-gray-100 dark:bg-gray-800/50 border-gray-300 dark:border-gray-600',
    iconContainerClassName: 'bg-gray-100 dark:bg-gray-800',
    loginButtonClassName: 'bg-gray-800 hover:bg-gray-900 dark:bg-gray-700 dark:hover:bg-gray-600',
  },
  {
    provider: 'opencode' as const,
    title: 'OpenCode',
    connectedClassName: 'bg-zinc-100 dark:bg-zinc-800/50 border-zinc-300 dark:border-zinc-600',
    iconContainerClassName: 'bg-zinc-100 dark:bg-zinc-800',
    loginButtonClassName: 'bg-zinc-800 hover:bg-zinc-900 dark:bg-zinc-700 dark:hover:bg-zinc-600',
  },
  {
    provider: 'gemini' as const,
    title: 'Gemini (Antigravity)',
    connectedClassName: 'bg-sky-50 dark:bg-sky-900/20 border-sky-200 dark:border-sky-800',
    iconContainerClassName: 'bg-sky-100 dark:bg-sky-900/30',
    loginButtonClassName: 'bg-sky-600 hover:bg-sky-700',
  },
];

const EMPTY_STATUS = {
  authenticated: false,
  email: null,
  method: null,
  error: null,
  loading: true,
} as const;

/** Rendered by Onboarding as its first step, listing every CLI provider the user can log into. */
export default function AgentConnectionsStep({
  providerStatuses,
  onOpenProviderLogin,
  onOpenProviderInstall,
}: AgentConnectionsStepProps) {
  const { t } = useTranslation('auth');
  const isSumuk = useScenes().firstScreen === 'landscape';
  const statusOf = (provider: LLMProvider) => providerStatuses[provider] ?? EMPTY_STATUS;
  const allChecked = providerCards.every((card) => !statusOf(card.provider).loading);
  const hasConnectedAgent = providerCards.some((card) => statusOf(card.provider).authenticated);
  const claudeMissing = statusOf('claude').installed === false;
  const suggestClaude = allChecked && !hasConnectedAgent && claudeMissing && Boolean(onOpenProviderInstall);

  return (
    <div className="space-y-4">
      <div className="text-center">
        <h2 className={isSumuk ? 'font-brush text-2xl font-normal leading-tight text-foreground' : 'font-serif text-xl font-bold tracking-tight text-foreground'}>
          {t('onboarding.agentsStepTitle')}
        </h2>
        <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-muted-foreground">
          {t('onboarding.agentsStepDescription')}
        </p>
      </div>

      {suggestClaude && (
        <p data-naru="onboarding-first-ai-tip" className="rounded-xl border border-primary/30 bg-primary/5 px-3.5 py-2.5 text-xs leading-relaxed text-foreground/90">
          {t('onboarding.firstAiTip')}
        </p>
      )}

      <div className="-mr-1 max-h-[38vh] space-y-2 overflow-y-auto pr-1">
        {providerCards.map((providerCard) => (
          <AgentConnectionCard
            key={providerCard.provider}
            provider={providerCard.provider}
            title={providerCard.title}
            status={statusOf(providerCard.provider)}
            connectedClassName={isSumuk ? 'border-primary/35 bg-secondary/70' : providerCard.connectedClassName}
            iconContainerClassName={isSumuk ? 'bg-secondary text-foreground' : providerCard.iconContainerClassName}
            loginButtonClassName={isSumuk ? 'bg-primary text-primary-foreground hover:brightness-110' : providerCard.loginButtonClassName}
            onLogin={() => onOpenProviderLogin(providerCard.provider)}
            onInstall={onOpenProviderInstall && INSTALLABLE.has(providerCard.provider)
              ? () => onOpenProviderInstall(providerCard.provider)
              : undefined}
            recommended={suggestClaude && providerCard.provider === 'claude'}
          />
        ))}
      </div>

      {allChecked && !hasConnectedAgent && (
        <div
          data-naru="onboarding-no-agent-hint"
          className="rounded-xl border border-border/80 bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground"
        >
          <p className="text-foreground/90">{t('onboarding.noAgentConnectedHint')}</p>
          <details className="mt-1.5">
            <summary className="cursor-pointer select-none font-medium text-foreground/80 hover:text-foreground">
              {t('onboarding.installGuideToggle')}
            </summary>
            <ul className="mt-2 space-y-1 pl-1">
              {INSTALL_GUIDES.map((guide) => (
                <li key={guide.name}>
                  <a
                    href={guide.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-foreground/85 underline underline-offset-2 hover:text-foreground"
                  >
                    {guide.name}
                    <ExternalLink className="h-3 w-3 opacity-70" aria-hidden />
                  </a>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}

      <p className="text-center text-xs text-muted-foreground">{t('onboarding.agentsLaterHint')}</p>
    </div>
  );
}
