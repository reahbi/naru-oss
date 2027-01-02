import { useCallback, useEffect, useRef, useState } from 'react';

import { useTheme } from '@/shared/context/ThemeContext';
import { api } from '@/shared/api';
import { setNotificationSoundEnabled, setNotificationSoundId } from '@/shared/utils';
import { DEFAULT_NOTIFICATION_SOUND_ID, findNotificationSound } from '@/shared/notificationSounds';
import {
  readCodeEditorSettings,
  writeCodeEditorSettings,
} from '@/shared/codeEditorSettings';
import {
  readUserPreference,
  writeUserPreferences,
} from '@/shared/userSettings';
import { notifyProviderModelsChanged } from '@/shared/constants';
import { useLoginWindowRecheck, useProviderAuthStatus } from '@/modules/provider-auth';
import {
  isFreshLogin,
  snapshotLoginBaseline,
  type LoginBaseline,
} from '@/modules/provider-auth/hooks/useLoginWindowRecheck';
import { resolveSettingsTarget, writeLastSettingsTab } from '@/modules/settings/settingsNavigation';
import type { AgentProvider, ClaudePermissionsState, CodeEditorSettingsState, CodexPermissionMode, CursorPermissionsState, NotificationPreferencesState, ProjectSortOrder, SettingsMainTab } from '@/shared/types';

const DEFAULT_CURSOR_PERMISSIONS: CursorPermissionsState = {
  allowedCommands: [],
  disallowedCommands: [],
  skipPermissions: false,
};

type ThemeContextValue = {
  isDarkMode: boolean;
  toggleDarkMode: () => void;
};

type UseSettingsControllerArgs = {
  isOpen: boolean;
  initialTab: string;
};

type ClaudeSettingsStorage = {
  allowedTools?: string[];
  disallowedTools?: string[];
  skipPermissions?: boolean;
  projectSortOrder?: ProjectSortOrder;
};

type CursorSettingsStorage = {
  allowedCommands?: string[];
  disallowedCommands?: string[];
  skipPermissions?: boolean;
};

type CodexSettingsStorage = {
  permissionMode?: CodexPermissionMode;
};

type NotificationPreferencesResponse = {
  success?: boolean;
  preferences?: NotificationPreferencesState;
};

type ActiveLoginProvider = AgentProvider | '';

const toCodexPermissionMode = (value: unknown): CodexPermissionMode => {
  if (value === 'acceptEdits' || value === 'bypassPermissions') {
    return value;
  }

  return 'default';
};

const toResponseJson = async <T>(response: Response): Promise<T> => response.json() as Promise<T>;

const createEmptyClaudePermissions = (): ClaudePermissionsState => ({
  allowedTools: [],
  disallowedTools: [],
  skipPermissions: false,
});

const createEmptyCursorPermissions = (): CursorPermissionsState => ({
  ...DEFAULT_CURSOR_PERMISSIONS,
});

const createDefaultNotificationPreferences = (): NotificationPreferencesState => ({
  channels: {
    inApp: true,
    webPush: false,
    desktop: false,
    sound: true,
  },
  soundId: DEFAULT_NOTIFICATION_SOUND_ID,
  events: {
    actionRequired: true,
    stop: true,
    error: true,
    review: true,
    resumeFailed: true,
  },
});

const normalizeNotificationPreferences = (
  preferences?: Partial<NotificationPreferencesState> | null,
): NotificationPreferencesState => {
  const defaults = createDefaultNotificationPreferences();

  return {
    channels: {
      inApp: preferences?.channels?.inApp ?? defaults.channels.inApp,
      webPush: preferences?.channels?.webPush ?? defaults.channels.webPush,
      desktop: preferences?.channels?.desktop ?? defaults.channels.desktop,
      sound: preferences?.channels?.sound ?? defaults.channels.sound,
    },
    soundId: findNotificationSound(preferences?.soundId).id,
    events: {
      actionRequired: preferences?.events?.actionRequired ?? defaults.events.actionRequired,
      stop: preferences?.events?.stop ?? defaults.events.stop,
      error: preferences?.events?.error ?? defaults.events.error,
      review: preferences?.events?.review ?? defaults.events.review,
      resumeFailed: preferences?.events?.resumeFailed ?? defaults.events.resumeFailed,
    },
  };
};

export function useSettingsController({ isOpen, initialTab }: UseSettingsControllerArgs) {
  const { isDarkMode, toggleDarkMode } = useTheme() as ThemeContextValue;
  const closeTimerRef = useRef<number | null>(null);

  const [activeTab, setActiveTabState] = useState<SettingsMainTab>(() => resolveSettingsTarget(initialTab).tab);
  // The block an old tab id points at now that its settings live inside another tab.
  const [focusSection, setFocusSection] = useState<string | undefined>(() => resolveSettingsTarget(initialTab).section);
  const setActiveTab = useCallback((tab: SettingsMainTab) => {
    setActiveTabState(tab);
    setFocusSection(undefined);
    writeLastSettingsTab(tab);
  }, []);
  const [saveStatus, setSaveStatus] = useState<'success' | 'error' | null>(null);
  const [projectSortOrder, setProjectSortOrder] = useState<ProjectSortOrder>('name');
  const [codeEditorSettings, setCodeEditorSettings] = useState<CodeEditorSettingsState>(() => (
    readCodeEditorSettings()
  ));

  const [claudePermissions, setClaudePermissions] = useState<ClaudePermissionsState>(() => (
    createEmptyClaudePermissions()
  ));
  const [cursorPermissions, setCursorPermissions] = useState<CursorPermissionsState>(() => (
    createEmptyCursorPermissions()
  ));
  const [notificationPreferences, setNotificationPreferences] = useState<NotificationPreferencesState>(() => (
    createDefaultNotificationPreferences()
  ));
  const [codexPermissionMode, setCodexPermissionMode] = useState<CodexPermissionMode>('default');

  const [showLoginModal, setShowLoginModal] = useState(false);
  const [loginProvider, setLoginProvider] = useState<ActiveLoginProvider>('');
  const {
    providerAuthStatus,
    checkProviderAuthStatus,
    refreshProviderAuthStatuses,
  } = useProviderAuthStatus();

  const autoSaveTimerRef = useRef<number | null>(null);
  const isLoadingSettingsRef = useRef(false);
  const loadSeqRef = useRef(0);
  const lastSyncedSnapshotRef = useRef<string | null>(null);

  const serializeAutoSaveState = (state: {
    claudePermissions: ClaudePermissionsState;
    projectSortOrder: ProjectSortOrder;
    cursorPermissions: CursorPermissionsState;
    codexPermissionMode: CodexPermissionMode;
    notificationPreferences: NotificationPreferencesState;
  }) => JSON.stringify(state);

  const loadSettings = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    isLoadingSettingsRef.current = true;
    try {
      const savedClaudeSettings = readUserPreference<ClaudeSettingsStorage>('claudePermissions', {});
      const nextClaudePermissions: ClaudePermissionsState = {
        allowedTools: savedClaudeSettings.allowedTools || [],
        disallowedTools: savedClaudeSettings.disallowedTools || [],
        skipPermissions: Boolean(savedClaudeSettings.skipPermissions),
      };
      const nextProjectSortOrder: ProjectSortOrder =
        readUserPreference<ProjectSortOrder>('projectSortOrder', 'name') === 'date' ? 'date' : 'name';

      const savedCursorSettings = readUserPreference<CursorSettingsStorage>('cursorPermissions', {});
      const nextCursorPermissions: CursorPermissionsState = {
        allowedCommands: savedCursorSettings.allowedCommands || [],
        disallowedCommands: savedCursorSettings.disallowedCommands || [],
        skipPermissions: Boolean(savedCursorSettings.skipPermissions),
      };

      const savedCodexSettings = readUserPreference<CodexSettingsStorage>('codexPermissions', {});
      const nextCodexPermissionMode = toCodexPermissionMode(savedCodexSettings.permissionMode);

      let nextNotifications = createDefaultNotificationPreferences();
      try {
        const notificationResponse = await api.settings.notificationPreferences();
        if (notificationResponse.ok) {
          const notificationData = await toResponseJson<NotificationPreferencesResponse>(notificationResponse);
          if (notificationData.success && notificationData.preferences) {
            nextNotifications = normalizeNotificationPreferences(notificationData.preferences);
          }
        }
      } catch {
        nextNotifications = createDefaultNotificationPreferences();
      }

      if (seq !== loadSeqRef.current) {
        return;
      }

      lastSyncedSnapshotRef.current = serializeAutoSaveState({
        claudePermissions: nextClaudePermissions,
        projectSortOrder: nextProjectSortOrder,
        cursorPermissions: nextCursorPermissions,
        codexPermissionMode: nextCodexPermissionMode,
        notificationPreferences: nextNotifications,
      });
      setClaudePermissions(nextClaudePermissions);
      setProjectSortOrder(nextProjectSortOrder);
      setCursorPermissions(nextCursorPermissions);
      setCodexPermissionMode(nextCodexPermissionMode);
      setNotificationPreferences(nextNotifications);
    } catch (error) {
      if (seq !== loadSeqRef.current) {
        return;
      }
      console.error('Error loading settings:', error);
      const fallbackClaude = createEmptyClaudePermissions();
      const fallbackCursor = createEmptyCursorPermissions();
      const fallbackNotifications = createDefaultNotificationPreferences();
      lastSyncedSnapshotRef.current = serializeAutoSaveState({
        claudePermissions: fallbackClaude,
        projectSortOrder: 'name',
        cursorPermissions: fallbackCursor,
        codexPermissionMode: 'default',
        notificationPreferences: fallbackNotifications,
      });
      setClaudePermissions(fallbackClaude);
      setCursorPermissions(fallbackCursor);
      setNotificationPreferences(fallbackNotifications);
      setCodexPermissionMode('default');
      setProjectSortOrder('name');
    } finally {
      if (seq === loadSeqRef.current) {
        isLoadingSettingsRef.current = false;
      }
    }
  }, []);

  const loginBaselineRef = useRef<LoginBaseline | null>(null);

  const openLoginForProvider = useCallback((provider: AgentProvider) => {
    loginBaselineRef.current = snapshotLoginBaseline(providerAuthStatus[provider]);
    setLoginProvider(provider);
    setShowLoginModal(true);
  }, [providerAuthStatus]);

  // naru (2026-12-08): `claude /login` stays open after a successful sign-in, so
  // the shell never exits and handleLoginComplete never runs; closing the window
  // with X then left Settings saying "not connected". Re-check while the login
  // window is open (useLoginWindowRecheck), auto-close once a fresh login is
  // detected, and re-check once more if the user closes it manually.
  const closeLoginModal = useCallback(() => {
    setShowLoginModal(false);
    if (loginProvider) {
      void checkProviderAuthStatus(loginProvider, { quiet: true });
      notifyProviderModelsChanged(loginProvider);
    }
  }, [checkProviderAuthStatus, loginProvider]);

  const handleDetectedLogin = useCallback((provider: AgentProvider | string) => {
    setShowLoginModal(false);
    setSaveStatus('success');
    notifyProviderModelsChanged(provider);
  }, []);

  useLoginWindowRecheck(showLoginModal ? loginProvider : null, checkProviderAuthStatus, {
    baseline: loginBaselineRef.current,
    onLoginDetected: handleDetectedLogin,
  });

  // naru (ai-cli-install): install or update an AI in the in-app terminal (CliSetupModal).
  const [setupTarget, setSetupTarget] = useState<{ provider: AgentProvider; mode: 'install' | 'update' } | null>(null);
  const openSetupForProvider = useCallback((provider: AgentProvider, mode: 'install' | 'update') => {
    setSetupTarget({ provider, mode });
  }, []);
  const closeSetupModal = useCallback(() => {
    const provider = setupTarget?.provider;
    setSetupTarget(null);
    if (provider) {
      void checkProviderAuthStatus(provider, { quiet: true });
      notifyProviderModelsChanged(provider);
    }
  }, [checkProviderAuthStatus, setupTarget]);
  useLoginWindowRecheck(setupTarget?.provider ?? null, checkProviderAuthStatus);

  // A login done elsewhere (the Shell tab, a terminal) shows up when the user
  // comes back to this window.
  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const recheck = () => {
      if (document.visibilityState === 'visible') {
        void refreshProviderAuthStatuses(undefined, { quiet: true });
      }
    };
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [isOpen, refreshProviderAuthStatuses]);

  const handleLoginComplete = useCallback((exitCode: number) => {
    if (!loginProvider) {
      return;
    }

    const provider = loginProvider;
    void (async () => {
      const authStatus = await checkProviderAuthStatus(provider);

      if (exitCode !== 0) {
        console.warn(`Login process exited with code ${exitCode}; refreshing auth status before setting save status.`);
      }

      const succeeded = (exitCode === 0 && authStatus.authenticated)
        || isFreshLogin(loginBaselineRef.current, authStatus);
      if (succeeded) {
        setShowLoginModal(false);
        notifyProviderModelsChanged(provider);
      }

      setSaveStatus(authStatus.authenticated ? 'success' : 'error');
    })();
  }, [checkProviderAuthStatus, loginProvider]);

  const saveSettings = useCallback(async () => {
    setSaveStatus(null);

    try {
      // One call so the whole dialog's state reaches the server as a single
      // merge-patch rather than four racing requests.
      writeUserPreferences({
        claudePermissions: {
          allowedTools: claudePermissions.allowedTools,
          disallowedTools: claudePermissions.disallowedTools,
          skipPermissions: claudePermissions.skipPermissions,
        },
        projectSortOrder,
        cursorPermissions: {
          allowedCommands: cursorPermissions.allowedCommands,
          disallowedCommands: cursorPermissions.disallowedCommands,
          skipPermissions: cursorPermissions.skipPermissions,
        },
        codexPermissions: {
          permissionMode: codexPermissionMode,
        },
      });

      const notificationResponse = await api.settings.saveNotificationPreferences(
        notificationPreferences,
      );
      if (!notificationResponse.ok) {
        throw new Error('Failed to save notification preferences');
      }

      lastSyncedSnapshotRef.current = serializeAutoSaveState({
        claudePermissions,
        projectSortOrder,
        cursorPermissions,
        codexPermissionMode,
        notificationPreferences,
      });
      setSaveStatus('success');
    } catch (error) {
      console.error('Error saving settings:', error);
      setSaveStatus('error');
    }
  }, [
    claudePermissions.allowedTools,
    claudePermissions.disallowedTools,
    claudePermissions.skipPermissions,
    codexPermissionMode,
    cursorPermissions.allowedCommands,
    cursorPermissions.disallowedCommands,
    cursorPermissions.skipPermissions,
    notificationPreferences,
    projectSortOrder,
  ]);

  // Persist on the user's edit rather than in an effect keyed on the settings
  // object. The effect form also ran on mount, so merely opening this dialog
  // rewrote all four keys — which reset the editor's font size for anyone who
  // had never changed it.
  //
  // The other three keys are merged from storage rather than from the rendered
  // state, so two edits landing in one React batch cannot write the second one
  // on top of a pre-first-edit snapshot. Storage is the newest value because
  // this is the only writer that can be behind — the editor's own wordWrap
  // mirror in useCodeEditorSettings only ever writes back what it just read.
  const updateCodeEditorSetting = useCallback(
    <K extends keyof CodeEditorSettingsState>(key: K, value: CodeEditorSettingsState[K]) => {
      const next = { ...readCodeEditorSettings(), [key]: value };
      setCodeEditorSettings(next);
      writeCodeEditorSettings(next);
    },
    [],
  );

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const target = resolveSettingsTarget(initialTab);
    setActiveTabState(target.tab);
    setFocusSection(target.section);
    writeLastSettingsTab(target.tab);
    void loadSettings();
    void refreshProviderAuthStatuses();
  }, [initialTab, isOpen, loadSettings, refreshProviderAuthStatuses]);

  useEffect(() => {
    setNotificationSoundEnabled(notificationPreferences.channels.sound);
  }, [notificationPreferences.channels.sound]);

  useEffect(() => {
    setNotificationSoundId(notificationPreferences.soundId);
  }, [notificationPreferences.soundId]);

  // Auto-save permissions and sort order with debounce only after an actual edit.
  const currentAutoSaveSnapshot = serializeAutoSaveState({
    claudePermissions,
    projectSortOrder,
    cursorPermissions,
    codexPermissionMode,
    notificationPreferences,
  });

  useEffect(() => {
    if (!isOpen || isLoadingSettingsRef.current || lastSyncedSnapshotRef.current === null) {
      return;
    }

    if (currentAutoSaveSnapshot === lastSyncedSnapshotRef.current) {
      return;
    }

    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }

    autoSaveTimerRef.current = window.setTimeout(() => {
      void saveSettings();
    }, 500);

    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
      }
    };
  }, [currentAutoSaveSnapshot, isOpen, saveSettings]);

  // Clear save status after 2 seconds
  useEffect(() => {
    if (saveStatus === null) {
      return;
    }

    const timer = window.setTimeout(() => setSaveStatus(null), 2000);
    return () => window.clearTimeout(timer);
  }, [saveStatus]);

  // Reset synced baseline when settings dialog closes
  useEffect(() => {
    if (!isOpen) {
      lastSyncedSnapshotRef.current = null;
      setSaveStatus(null);
    }
  }, [isOpen]);

  useEffect(() => () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
  }, []);

  return {
    activeTab,
    setActiveTab,
    focusSection,
    isDarkMode,
    toggleDarkMode,
    saveStatus,
    projectSortOrder,
    setProjectSortOrder,
    codeEditorSettings,
    updateCodeEditorSetting,
    claudePermissions,
    setClaudePermissions,
    cursorPermissions,
    setCursorPermissions,
    notificationPreferences,
    setNotificationPreferences,
    codexPermissionMode,
    setCodexPermissionMode,
    providerAuthStatus,
    openLoginForProvider,
    showLoginModal,
    setShowLoginModal,
    loginProvider,
    closeLoginModal,
    handleLoginComplete,
    setupTarget,
    openSetupForProvider,
    closeSetupModal,
  };
}
