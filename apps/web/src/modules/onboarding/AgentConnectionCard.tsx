import { Check, Download } from 'lucide-react';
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
  /** naru (ai-cli-install): offered on a card whose AI is missing, when naru can install it. */
  onInstall?: () => void;
  /** Draws the Install button as the suggested first step. */
  recommended?: boolean;
};

// naru (ai-cli-install): "not configured" was here too, but Codex and OpenCode say
// that when they are installed and only signed out — the card then hid the very
// Sign in button that would have fixed it. Either the server's `installed: false`
// or the error text says missing (Cursor reports `installed: true` regardless).
const NOT_INSTALLED = /not installed|not found|ENOENT/i;
const SIGNED_OUT = /not (authenticated|logged in|signed in|configured)|no valid tokens/i;

/** Rendered by onboarding's AgentConnectionsStep to show one CLI provider's connection state. */
export default function AgentConnectionCard({
  provider,
  title,
  status,
  connectedClassName,
  iconContainerClassName,
  loginButtonClassName,
  onLogin,
  onInstall,
  recommended = false,
}: AgentConnectionCardProps) {
  const { t } = useTranslation('auth');
  const containerClassName = status.authenticated ? connectedClassName : 'border-border bg-card';

  // naru (2026-11-28, landing journey): the providers report raw English CLI errors
  // ("Cursor CLI not found or not installed"). A first-time user only needs to know
  // whether the AI is missing or just signed out; the raw text stays in the tooltip.
  const missing = !status.authenticated && (status.installed === false || NOT_INSTALLED.test(status.error ?? ''));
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

        {missing && !status.loading && onInstall && (
          <button
            type="button"
            data-naru="onboarding-install"
            data-provider={provider}
            onClick={onInstall}
            className={`${recommended ? loginButtonClassName + ' text-white' : 'border border-border bg-background text-foreground hover:bg-muted'} inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg px-4 py-1.5 text-sm font-medium transition-colors`}
          >
            <Download className="h-3.5 w-3.5" />
            {t('onboarding.install')}
          </button>
        )}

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
