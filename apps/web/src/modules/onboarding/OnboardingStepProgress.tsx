import { Check, GitBranch, LogIn } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useScenes } from '@/shared/context/UiStyleContext';

type OnboardingStepProgressProps = {
  currentStep: number;
};

const onboardingSteps = [
  { titleKey: 'onboarding.stepConnectAgents', icon: LogIn, required: false },
  // Optional: a non-developer may not know or need a git name/email.
  { titleKey: 'onboarding.stepGit', icon: GitBranch, required: false },
];

/** Rendered by Onboarding above the active step to show progress through the setup wizard. */
export default function OnboardingStepProgress({ currentStep }: OnboardingStepProgressProps) {
  const { t } = useTranslation('auth');
  const isSumuk = useScenes().firstScreen === 'landscape';
  const completedCircleClass = isSumuk
    ? 'border-primary/70 bg-primary/85 text-primary-foreground shadow-sm'
    : 'border-emerald-500 bg-emerald-500 text-white shadow-lg shadow-emerald-500/25';
  const completedLineClass = isSumuk ? 'bg-primary/55' : 'bg-emerald-500';
  return (
    <div className="mb-5">
      <div className="flex items-center justify-between">
        {onboardingSteps.map((step, index) => {
          const isCompleted = index < currentStep;
          const isActive = index === currentStep;
          const Icon = step.icon;

          return (
            <div key={step.titleKey} className="contents">
              <div className="flex flex-1 flex-col items-center">
                <div
                  className={`flex h-10 w-10 items-center justify-center rounded-full border-2 transition-all duration-200 ${
                    isCompleted
                      ? completedCircleClass
                      : isActive
                        ? 'border-primary bg-primary text-primary-foreground shadow-lg shadow-primary/25'
                        : 'border-border bg-card text-muted-foreground'
                  }`}
                >
                  {isCompleted ? <Check className="h-5 w-5" /> : <Icon className="h-5 w-5" />}
                </div>

                <div className="mt-1.5 text-center">
                  <p className={`text-sm font-medium ${isActive ? 'text-foreground' : 'text-muted-foreground'}`}>
                    {t(step.titleKey)}
                  </p>
                  {step.required && <span className="text-xs text-red-500">{t('onboarding.required')}</span>}
                </div>
              </div>

              {index < onboardingSteps.length - 1 && (
                <div className={`mx-2 h-0.5 flex-1 transition-colors duration-200 ${isCompleted ? completedLineClass : 'bg-border'}`} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
