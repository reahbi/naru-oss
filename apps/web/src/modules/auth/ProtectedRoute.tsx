import type { ReactNode } from 'react';

import { useAuth } from '@/modules/auth/context/AuthContext';
import { Onboarding } from '@/modules/onboarding';
import AuthLoadingScreen from '@/modules/auth/AuthLoadingScreen';
import LoginForm from '@/modules/auth/LoginForm';
import SetupForm from '@/modules/auth/SetupForm';
import { WelcomeTour, markWelcomeTourPending } from '@/modules/welcome-tour';
import { useSetUiPreference } from '@/shared/context/UiPreferencesContext';
import { PREFER_INSTALL_PROJECT_ONCE_KEY } from '@/shared/naruEvents';

type ProtectedRouteProps = {
  children: ReactNode;
};

/** Used by App to gate the routed application behind setup, login and onboarding. */
export default function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { user, isLoading, needsSetup, hasCompletedOnboarding, hasInstallProject, refreshOnboardingStatus } = useAuth();
  const setUiPreference = useSetUiPreference();

  if (isLoading) {
    return <AuthLoadingScreen />;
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
    // It also folds Claude's thinking away for a new person. The Shell/Files/Git tabs stay
    // (2026-12-16, user: on by default); Settings › 화면 can still hide them.
    return (
      <Onboarding
        hasInstallProject={hasInstallProject}
        onComplete={async () => {
          markWelcomeTourPending();
          try {
            sessionStorage.setItem(PREFER_INSTALL_PROJECT_ONCE_KEY, '1');
          } catch {
            // sessionStorage unavailable
          }
          setUiPreference('showThinking', false);
          await refreshOnboardingStatus();
        }}
      />
    );
  }

  return (
    <>
      {children}
      <WelcomeTour hasInstallProject={hasInstallProject} />
    </>
  );
}
