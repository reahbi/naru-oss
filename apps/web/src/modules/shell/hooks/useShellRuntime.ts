import { useCallback, useEffect, useRef } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';

import type { Project, ProjectSession } from '@/shared/types';
import { useShellConnection } from '@/modules/shell/hooks/useShellConnection';
import { useShellTerminal } from '@/modules/shell/hooks/useShellTerminal';
import { useShellTerminalAppearance } from '@/modules/shell/hooks/useShellTerminalAppearance';

type UseShellRuntimeOptions = {
  selectedProject: Project | null | undefined;
  selectedSession: ProjectSession | null | undefined;
  initialCommand: string | null | undefined;
  isPlainShell: boolean;
  bypassPermissions: boolean;
  minimal: boolean;
  autoConnect: boolean;
  isRestarting: boolean;
  onProcessComplete?: ((exitCode: number) => void) | null;
  onOutputRef?: MutableRefObject<(() => void) | null>;
  onAuthUrl?: ((url: string) => void) | null;
  onOutputText?: ((text: string) => void) | null;
};

type UseShellRuntimeResult = {
  terminalContainerRef: RefObject<HTMLDivElement>;
  terminalRef: MutableRefObject<Terminal | null>;
  wsRef: MutableRefObject<WebSocket | null>;
  isConnected: boolean;
  isInitialized: boolean;
  isConnecting: boolean;
  // A live Claude CLI was launched for the other terminal colours (the app
  // theme, or the header's colour button) and keeps them until it is restarted.
  isClaudeThemeOutdated: boolean;
  connectToShell: (options?: { forceRestart?: boolean }) => void;
  disconnectFromShell: (options?: { suppressAutoConnect?: boolean }) => void;
};

export function useShellRuntime({
  selectedProject,
  selectedSession,
  initialCommand,
  isPlainShell,
  bypassPermissions,
  minimal,
  autoConnect,
  isRestarting,
  onProcessComplete,
  onOutputRef,
  onAuthUrl,
  onOutputText,
}: UseShellRuntimeOptions): UseShellRuntimeResult {
  // The terminal's own darkness, not the app's: the header's colour button can
  // pin it dark or light, and the CLI has to be told what it is drawn on.
  const { isTerminalDark } = useShellTerminalAppearance();
  const terminalContainerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const selectedProjectRef = useRef(selectedProject);
  const selectedSessionRef = useRef(selectedSession);
  const initialCommandRef = useRef(initialCommand);
  const isPlainShellRef = useRef(isPlainShell);
  const bypassPermissionsRef = useRef(bypassPermissions);
  const isDarkModeRef = useRef(isTerminalDark);
  const onProcessCompleteRef = useRef(onProcessComplete);
  const onAuthUrlRef = useRef(onAuthUrl);
  const onOutputTextRef = useRef(onOutputText);
  const lastSessionIdRef = useRef<string | null>(selectedSession?.id ?? null);

  // Keep mutable values in refs so websocket handlers always read current data.
  useEffect(() => {
    selectedProjectRef.current = selectedProject;
    selectedSessionRef.current = selectedSession;
    initialCommandRef.current = initialCommand;
    isPlainShellRef.current = isPlainShell;
    bypassPermissionsRef.current = bypassPermissions;
    isDarkModeRef.current = isTerminalDark;
    onProcessCompleteRef.current = onProcessComplete;
    onAuthUrlRef.current = onAuthUrl;
    onOutputTextRef.current = onOutputText;
  }, [selectedProject, selectedSession, initialCommand, isPlainShell, bypassPermissions, isTerminalDark, onProcessComplete, onAuthUrl, onOutputText]);

  const closeSocket = useCallback(() => {
    const activeSocket = wsRef.current;
    if (!activeSocket) {
      return;
    }

    if (
      activeSocket.readyState === WebSocket.OPEN ||
      activeSocket.readyState === WebSocket.CONNECTING
    ) {
      activeSocket.close();
    }

    wsRef.current = null;
  }, []);

  const { isInitialized, clearTerminalScreen, disposeTerminal } = useShellTerminal({
    terminalContainerRef,
    terminalRef,
    fitAddonRef,
    wsRef,
    selectedProject,
    minimal,
    isRestarting,
    closeSocket,
  });

  const {
    isConnected,
    isConnecting,
    claudeLaunchColorScheme,
    connectToShell,
    disconnectFromShell,
  } = useShellConnection({
    wsRef,
    terminalRef,
    fitAddonRef,
    selectedProjectRef,
    selectedSessionRef,
    initialCommandRef,
    isPlainShellRef,
    bypassPermissionsRef,
    isDarkModeRef,
    onProcessCompleteRef,
    isInitialized,
    autoConnect,
    closeSocket,
    clearTerminalScreen,
    onOutputRef,
    onAuthUrlRef,
    onOutputTextRef,
  });

  const isClaudeThemeOutdated =
    isConnected &&
    claudeLaunchColorScheme !== null &&
    claudeLaunchColorScheme !== (isTerminalDark ? 'dark' : 'light');

  useEffect(() => {
    if (!isRestarting) {
      return;
    }

    disconnectFromShell({ suppressAutoConnect: true });
    disposeTerminal();
  }, [disconnectFromShell, disposeTerminal, isRestarting]);

  useEffect(() => {
    if (selectedProject) {
      return;
    }

    disconnectFromShell();
    disposeTerminal();
  }, [disconnectFromShell, disposeTerminal, selectedProject]);

  useEffect(() => {
    const currentSessionId = selectedSession?.id ?? null;
    if (lastSessionIdRef.current !== currentSessionId && isInitialized) {
      disconnectFromShell();
    }

    lastSessionIdRef.current = currentSessionId;
  }, [disconnectFromShell, isInitialized, selectedSession?.id]);

  return {
    terminalContainerRef,
    terminalRef,
    wsRef,
    isConnected,
    isInitialized,
    isConnecting,
    isClaudeThemeOutdated,
    connectToShell,
    disconnectFromShell,
  };
}
