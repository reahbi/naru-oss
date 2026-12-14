import { Cloud, GitBranch, History, Mail, Smartphone, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import GithubAccountConnectCard from '@/modules/project-creation-wizard/GithubAccountConnectCard';
import { useScenes } from '@/shared/context/UiStyleContext';
import type { GithubAccountInfo, GithubConnectionStatus } from '@/shared/types';

type GitConfigurationStepProps = {
  gitName: string;
  gitEmail: string;
  isSubmitting: boolean;
  githubStatus: GithubConnectionStatus | null;
  githubLoading: boolean;
  onRefreshGithubStatus: () => Promise<void> | void;
  onGithubConnected: (account: GithubAccountInfo) => void;
  onGitNameChange: (value: string) => void;
  onGitEmailChange: (value: string) => void;
};

/** Rendered by Onboarding as its second step, collecting optional GitHub connection and commit identity. */
export default function GitConfigurationStep({
  gitName,
  gitEmail,
  isSubmitting,
  githubStatus,
  githubLoading,
  onRefreshGithubStatus,
  onGithubConnected,
  onGitNameChange,
  onGitEmailChange,
}: GitConfigurationStepProps) {
  const { t } = useTranslation('auth');
  const isSumuk = useScenes().firstScreen === 'landscape';
  return (
    <div className="space-y-3.5">
      <div className="text-center">
        <div className="mx-auto mb-2 flex h-11 w-11 items-center justify-center rounded-2xl bg-primary/10 ring-1 ring-inset ring-primary/20">
          <GitBranch className="h-5 w-5 text-primary" />
        </div>
        <h2 className={isSumuk ? 'font-brush text-2xl font-normal leading-tight text-foreground' : 'font-serif text-xl font-bold tracking-tight text-foreground'}>
          {t('onboarding.gitStepTitle')}
        </h2>
        <p className="mx-auto mt-1 max-w-md text-sm leading-snug text-muted-foreground">
          {t('onboarding.gitStepDescription')}
        </p>
      </div>

      <div className="space-y-1.5 rounded-xl border border-border/70 bg-muted/25 p-3 text-xs text-muted-foreground" data-naru="onboarding-git-why">
        <div className="font-semibold text-foreground">{t('onboarding.gitWhyTitle')}</div>
        <ul className="space-y-1">
          <li className="flex items-start gap-2">
            <History className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
            <span>{t('onboarding.gitWhyUndo')}</span>
          </li>
          <li className="flex items-start gap-2">
            <Cloud className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
            <span>{t('onboarding.gitWhyBackup')}</span>
          </li>
          <li className="flex items-start gap-2">
            <Smartphone className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
            <span>{t('onboarding.gitWhySync')}</span>
          </li>
        </ul>
      </div>

      <GithubAccountConnectCard
        status={githubStatus}
        loading={githubLoading}
        onRefresh={onRefreshGithubStatus}
        onConnected={onGithubConnected}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="gitName" className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-foreground">
            <User className="h-3.5 w-3.5" />
            {t('onboarding.gitNameLabel')}
          </label>
          <input
            type="text"
            id="gitName"
            value={gitName}
            onChange={(event) => onGitNameChange(event.target.value)}
            className="w-full rounded-xl border border-border bg-background/60 px-3.5 py-2 text-sm text-foreground shadow-sm transition-colors placeholder:text-muted-foreground/60 hover:border-foreground/20 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30"
            placeholder={t('onboarding.gitNamePlaceholder')}
            disabled={isSubmitting}
          />
          <p className="mt-1 text-xs text-muted-foreground">{t('onboarding.gitNameHint')}</p>
        </div>

        <div>
          <label htmlFor="gitEmail" className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-foreground">
            <Mail className="h-3.5 w-3.5" />
            {t('onboarding.gitEmailLabel')}
          </label>
          <input
            type="email"
            id="gitEmail"
            value={gitEmail}
            onChange={(event) => onGitEmailChange(event.target.value)}
            className="w-full rounded-xl border border-border bg-background/60 px-3.5 py-2 text-sm text-foreground shadow-sm transition-colors placeholder:text-muted-foreground/60 hover:border-foreground/20 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30"
            placeholder={t('onboarding.gitEmailPlaceholder')}
            disabled={isSubmitting}
          />
          <p className="mt-1 text-xs text-muted-foreground">{t('onboarding.gitEmailHint')}</p>
        </div>
      </div>
    </div>
  );
}
