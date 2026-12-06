import { Moon, Palette, RotateCcw, Shield, ShieldOff, Sun, SunMoon, X } from 'lucide-react';

import { Button } from '@/shared/ui';
import type { ShellTerminalLook } from '@/modules/shell/utils/terminalColors';

type ShellHeaderProps = {
  isConnected: boolean;
  isInitialized: boolean;
  isRestarting: boolean;
  hasSession: boolean;
  sessionDisplayNameShort: string | null;
  projectName: string;
  onDisconnect: () => void;
  onRestart: () => void;
  statusConnectedText: string;
  statusDisconnectedText: string;
  statusNewSessionText: string;
  statusInitializingText: string;
  statusRestartingText: string;
  showThemeRestartHint: boolean;
  themeRestartHintText: string;
  disconnectLabel: string;
  disconnectTitle: string;
  restartLabel: string;
  restartTitle: string;
  disableRestart: boolean;
  showBypassToggle: boolean;
  bypassEnabled: boolean;
  onToggleBypass: () => void;
  bypassLabel: string;
  bypassTitle: string;
  terminalLook: ShellTerminalLook;
  onCycleTerminalLook: () => void;
  terminalLookLabel: string;
  terminalLookTitle: string;
};

// naru: the header's actions are quiet text buttons, so the terminal below is
// what the tab shows first. Only a state worth noticing (bypass on) is tinted.
const ACTION_BUTTON = 'h-8 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground [&_svg]:size-3.5';

const TERMINAL_LOOK_ICONS = { auto: SunMoon, black: Moon, paper: Sun } as const;

/** Rendered by Shell above the terminal to show what is running where, the colour/bypass/restart/disconnect actions and the theme restart hint. */
export default function ShellHeader({
  isConnected,
  isInitialized,
  isRestarting,
  hasSession,
  sessionDisplayNameShort,
  projectName,
  onDisconnect,
  onRestart,
  statusConnectedText,
  statusDisconnectedText,
  statusNewSessionText,
  statusInitializingText,
  statusRestartingText,
  showThemeRestartHint,
  themeRestartHintText,
  disconnectLabel,
  disconnectTitle,
  restartLabel,
  restartTitle,
  disableRestart,
  showBypassToggle,
  bypassEnabled,
  onToggleBypass,
  bypassLabel,
  bypassTitle,
  terminalLook,
  onCycleTerminalLook,
  terminalLookLabel,
  terminalLookTitle,
}: ShellHeaderProps) {
  const TerminalLookIcon = TERMINAL_LOOK_ICONS[terminalLook];

  return (
    <div className="flex-shrink-0 border-b border-border bg-card px-4 py-1.5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <div
            className={`h-2 w-2 flex-shrink-0 rounded-full ${isConnected ? 'bg-green-500' : 'bg-red-500'}`}
            aria-hidden="true"
          />

          <span className="flex-shrink-0 font-medium text-foreground">
            {isConnected ? statusConnectedText : statusDisconnectedText}
          </span>

          <span className="min-w-0 truncate text-muted-foreground" data-naru="shell-where">
            {projectName}
            {' · '}
            {hasSession && sessionDisplayNameShort ? sessionDisplayNameShort : statusNewSessionText}
          </span>

          {!isInitialized && (
            <span className="flex-shrink-0 text-yellow-700 dark:text-yellow-400">{statusInitializingText}</span>
          )}

          {isRestarting && (
            <span className="flex-shrink-0 text-blue-600 dark:text-blue-400">{statusRestartingText}</span>
          )}
        </div>

        <div className="flex flex-shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onCycleTerminalLook}
            className={ACTION_BUTTON}
            title={terminalLookTitle}
            data-naru="shell-terminal-look"
            data-look={terminalLook}
          >
            <TerminalLookIcon aria-hidden="true" />
            <span>{terminalLookLabel}</span>
          </Button>

          {showBypassToggle && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onToggleBypass}
              aria-pressed={bypassEnabled}
              className={`${ACTION_BUTTON} ${
                bypassEnabled
                  ? 'border border-amber-600/50 bg-amber-500/10 text-amber-800 hover:bg-amber-500/20 hover:text-amber-900 dark:border-amber-400/40 dark:text-amber-300 dark:hover:text-amber-200'
                  : ''
              }`}
              title={bypassTitle}
            >
              {bypassEnabled ? <ShieldOff aria-hidden="true" /> : <Shield aria-hidden="true" />}
              <span>{bypassLabel}</span>
            </Button>
          )}

          {isConnected && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onDisconnect}
              className={`${ACTION_BUTTON} hover:bg-red-500/10 hover:text-red-700 dark:hover:text-red-300`}
              title={disconnectTitle}
            >
              <X aria-hidden="true" />
              <span>{disconnectLabel}</span>
            </Button>
          )}

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onRestart}
            disabled={disableRestart}
            className={ACTION_BUTTON}
            title={restartTitle}
          >
            <RotateCcw className={isRestarting ? 'animate-spin' : ''} aria-hidden="true" />
            <span>{restartLabel}</span>
          </Button>
        </div>
      </div>

      {/* A running Claude CLI keeps the colours it was launched in; Restart applies the new ones. */}
      {showThemeRestartHint && (
        <p role="status" className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Palette className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
          <span>{themeRestartHintText}</span>
        </p>
      )}
    </div>
  );
}
