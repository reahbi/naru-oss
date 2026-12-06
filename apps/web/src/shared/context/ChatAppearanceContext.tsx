import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

import {
  applyChatAppearance,
  readChatAppearance,
  writeChatAppearance,
} from '@/shared/chatAppearance';
import type { ChatAppearance } from '@/shared/chatAppearance';
import { subscribeToUserPreferences } from '@/shared/userSettings';

type ChatAppearanceContextValue = {
  chatAppearance: ChatAppearance;
  setChatAppearance: (appearance: ChatAppearance) => void;
};

const ChatAppearanceContext = createContext<ChatAppearanceContextValue | null>(null);

/**
 * Mounted once by App; owns the chat column's width and text size and keeps the
 * matching custom properties on `<html>`.
 *
 * One owner rather than a hook per call site: the settings select and the
 * document write have to agree, and the value also arrives from the preference
 * store when another tab or another device changes it.
 */
export const ChatAppearanceProvider = ({ children }: { children: ReactNode }) => {
  // Read synchronously from the preference mirror so the first paint is already
  // the user's own width rather than the stylesheet's default.
  const [chatAppearance, setChatAppearanceState] = useState<ChatAppearance>(readChatAppearance);

  // Before paint, not after: applying from a passive effect shows one frame of
  // the stock width on every load.
  useLayoutEffect(() => {
    applyChatAppearance(chatAppearance);
  }, [chatAppearance]);

  useLayoutEffect(() => subscribeToUserPreferences(() => {
    const stored = readChatAppearance();
    // The store notifies its own writer too, so comparing by content keeps a
    // local change from re-applying the identical values.
    setChatAppearanceState((current) => (
      current.widthId === stored.widthId && current.fontSize === stored.fontSize
        ? current
        : stored
    ));
  }), []);

  const setChatAppearance = useCallback((appearance: ChatAppearance) => {
    setChatAppearanceState(appearance);
    writeChatAppearance(appearance);
  }, []);

  const value = useMemo<ChatAppearanceContextValue>(
    () => ({ chatAppearance, setChatAppearance }),
    [chatAppearance, setChatAppearance],
  );

  return (
    <ChatAppearanceContext.Provider value={value}>
      {children}
    </ChatAppearanceContext.Provider>
  );
};

/** Reads the chat column's width and text size, and the setter for both. */
export const useChatAppearance = (): ChatAppearanceContextValue => {
  const context = useContext(ChatAppearanceContext);
  if (!context) {
    throw new Error('useChatAppearance must be used within a ChatAppearanceProvider');
  }
  return context;
};
