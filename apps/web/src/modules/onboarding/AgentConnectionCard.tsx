import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { LLMProviderLogo } from '@/shared/ui';
import type { LLMProvider, ProviderAuthStatus } from '@/shared/types';

type AgentConnectionCardProps = {
  provider: LLMProvider;
  title: string;
  status: ProviderAuthStatus;
  connectedClassName: string;
  iconContainerClassName: string;
  loginButtonClassName: string;
  onLogin: () => void;
};

const NOT_INSTALLED = /not installed|not found|not configured|ENOENT/i;
const SIGNED_OUT = /not (authenticated|logged in|signed in)|no valid tokens/i;

/** Rendered by onboarding's AgentConnectionsStep to show one CLI provider's connection state. */
export default function AgentConnectionCard({
  provider,
  title,
  status,
  connectedClassName,
  iconContainerClassName,
  loginButtonClassName,
  onLogin,
}: AgentConnectionCardProps) {
  const { t } = useTranslation('auth');
  const containerClassName = status.authenticated ? connectedClassName : 'border-border bg-card';

  // naru (2026-11-28, landing journey): the providers report raw English CLI errors
  // ("Cursor CLI not found or not installed"). A first-time user only needs to know
  // whether the AI is missing or just signed out; the raw text stays in the tooltip.
  const missing = !status.authenticated && NOT_INSTALLED.test(status.error ?? '');
  const statusText = status.loading
    ? t('onboarding.checking')
    : status.authenticated
      ? status.email || t('onboarding.connected')
      : missing
        ? t('onboarding.notInstalled')
        : !status.error || SIGNED_OUT.test(status.error)
          ? t('onboarding.notConnected')
          : status.error;

  return (
    <div className={`rounded-xl border px-3 py-2.5 transition-colors ${containerClassName}`}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full ${iconContainerClassName}`}>
            <LLMProviderLogo provider={provider} className="h-5 w-5" />
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              {title}
              {status.authenticated && <Check className="h-3.5 w-3.5 flex-shrink-0 text-emerald-500" />}
            </div>
            <div className="truncate text-xs text-muted-foreground" title={status.error || statusText}>{statusText}</div>
          </div>
        </div>

        {!status.authenticated && !status.loading && !missing && (
          <button
            onClick={onLogin}
            className={`${loginButtonClassName} flex-shrink-0 rounded-lg px-4 py-1.5 text-sm font-medium text-white transition-colors`}
          >
            {t('onboarding.login')}
          </button>
        )}
      </div>
    </div>
  );
}
