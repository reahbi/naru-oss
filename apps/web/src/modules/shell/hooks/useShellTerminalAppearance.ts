import { useCallback, useSyncExternalStore } from 'react';

import { useTheme } from '@/shared/context/ThemeContext';
import { useIsSumuk, useThemePack } from '@/shared/context/UiStyleContext';
import { subscribeToUserPreferences } from '@/shared/userSettings';
import {
  getTerminalColors,
  isShellTerminalDark,
  nextShellTerminalLook,
  readShellTerminalLook,
  writeShellTerminalLook,
} from '@/modules/shell/utils/terminalColors';
import type { ShellTerminalLook, TerminalColorOptions } from '@/modules/shell/utils/terminalColors';

type ShellTerminalAppearance = {
  /** What the header's colour button is set to. */
  look: ShellTerminalLook;
  /** Whether the terminal is drawn dark right now: the app theme, or the pinned look. */
  isTerminalDark: boolean;
  /** One of a fixed set of palettes, so the reference only changes with the look. */
  colors: TerminalColorOptions;
  cycleLook: () => void;
};

/**
 * naru: the colours of the Shell tab's terminal, from the app theme, the app
 * look (수묵 has its own palettes) and the user's colour-button choice. The
 * terminal hook paints with it, the connection tells the CLI which scheme it is
 * drawn in, and the header shows the button.
 */
export function useShellTerminalAppearance(): ShellTerminalAppearance {
  const { isDarkMode } = useTheme();
  const isSumuk = useIsSumuk();
  const pack = useThemePack();
  const look = useSyncExternalStore(subscribeToUserPreferences, readShellTerminalLook);

  const cycleLook = useCallback(() => {
    writeShellTerminalLook(nextShellTerminalLook(readShellTerminalLook()));
  }, []);

  return {
    look,
    isTerminalDark: isShellTerminalDark(look, isDarkMode),
    colors: getTerminalColors({ isSumuk, pack: pack?.terminal ?? null, look, isDarkMode }),
    cycleLook,
  };
}
