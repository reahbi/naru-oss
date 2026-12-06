import type { ReactNode } from 'react';

import { IS_PLATFORM } from '@/shared/utils';
import { useAuth } from '@/modules/auth/context/AuthContext';
import { Onboarding } from '@/modules/onboarding';
import AuthLoadingScreen from '@/modules/auth/AuthLoadingScreen';
import LoginForm from '@/modules/auth/LoginForm';
import SetupForm from '@/modules/auth/SetupForm';
import { WelcomeTour, markWelcomeTourPending } from '@/modules/welcome-tour';
import { useSetUiPreference } from '@/shared/context/UiPreferencesContext';

type ProtectedRouteProps = {
  children: ReactNode;
};

/** Used by App to gate the routed application behind setup, login and onboarding. */
export default function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { user, isLoading, needsSetup, hasCompletedOnboarding, refreshOnboardingStatus } = useAuth();
  const setUiPreference = useSetUiPreference();

  if (isLoading) {
    return <AuthLoadingScreen />;
  }

  if (IS_PLATFORM) {
    if (!hasCompletedOnboarding) {
      return <Onboarding onComplete={refreshOnboardingStatus} />;
    }

    return <>{children}</>;
  }

  if (needsSetup) {
    return <SetupForm />;
  }

  if (!user) {
    return <LoginForm />;
  }

  if (!hasCompletedOnboarding) {
    // Finishing the first setup is what queues the welcome tour, so installs set up
    // before the tour existed never see it uninvited.
    // It also starts a new person in the simple look (no Shell/Git/Files tabs, no token
    // meter, Claude's thinking folded away); Settings › 화면 turns developer features back on.
    return (
      <Onboarding
        onComplete={async () => {
          markWelcomeTourPending();
          setUiPreference('simpleMode', true);
          setUiPreference('showThinking', false);
          await refreshOnboardingStatus();
        }}
      />
    );
  }

  return (
    <>
      {children}
      <WelcomeTour />
    </>
  );
}
