import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

import { DEFAULT_NOTIFICATION_SOUND_ID, findNotificationSound } from '@/shared/notificationSounds';
import type { LLMProvider, Project, ProjectSession, QuickSettingsTab, SlashCommand } from '@/shared/types';

//----------------- DEPLOYMENT MODE ------------

/**
 * Indicates whether the app runs in Platform mode (hosted) or OSS mode (self-hosted).
 * Read it to hide or gate features that only exist in one of the two deployments.
 */
export const IS_PLATFORM = import.meta.env?.VITE_IS_PLATFORM === 'true';

// ---------------------------

//----------------- CHAT PROVIDER CAPABILITIES ------------

/**
 * Only the `claude`, `codex` and `gemini` runtimes implement `steer` (see
 * provider-runtime.service.ts's `canSteer`, which checks for a
 * `runtime.steer` function on the resolved provider) — Codex/Cursor/OpenCode
 * reject every `chat.steer` frame with `STEER_UNSUPPORTED`. Used by the chat
 * composer (useChatComposerState, ComposerSendModeMenu, QueuedMessageCard) to
 * mirror that server-side check so the UI never offers a send mode the
 * server will always refuse.
 */
export function providerCanSteer(provider: LLMProvider): boolean {
  // naru (native-commands.md 단계 B · C): Codex through its app-server (`turn/steer`),
  // Gemini through agy's ACP server (a second prompt joins the work in progress).
  return provider === 'claude' || provider === 'codex' || provider === 'gemini';
}

// ---------------------------

//----------------- TAILWIND CLASS COMPOSITION ------------

/**
 * Merges conditional class names and resolves conflicting Tailwind utilities so the
 * last-specified utility wins. Use it for every className built from props or state.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------

//----------------- CLIPBOARD ------------

/**
 * Copies text with `document.execCommand`, the only path that works in browsers or
 * contexts where the async Clipboard API is unavailable. Private to `copyTextToClipboard`.
 */
function fallbackCopyToClipboard(text: string): boolean {
  if (!text || typeof document === 'undefined') {
    return false;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';

  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();

  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
  }

  return copied;
}

/**
 * Copies text to the clipboard, falling back to a hidden textarea when the Clipboard API
 * is blocked. Resolves to whether the copy succeeded so callers can show copied feedback.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) {
    return false;
  }

  let copied = false;

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    copied = false;
  }

  if (!copied) {
    copied = fallbackCopyToClipboard(text);
  }

  return copied;
}

// ---------------------------

//----------------- NOTIFICATION SOUND ------------

/** localStorage key holding the user's completion-sound preference. Private to the sound helpers. */
const NOTIFICATION_SOUND_ENABLED_STORAGE_KEY = 'notificationSoundEnabled';

/** localStorage key holding which sound the user picked. Private to the sound helpers. */
const NOTIFICATION_SOUND_ID_STORAGE_KEY = 'notificationSoundId';

/** Playback level for the bundled sound files, chosen to sit as quietly as the synthesized chime. */
const NOTIFICATION_SOUND_FILE_VOLUME = 0.7;

/** The browser's AudioContext constructor, including the webkit-prefixed fallback; undefined outside a browser. */
const AudioContextConstructor =
  typeof window !== 'undefined'
    ? window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    : undefined;

/** Lazily created and reused, because browsers cap how many AudioContexts a page may open. */
let audioContext: AudioContext | null = null;

/** Reports whether the user has left completion sounds on; defaults to on when unset. */
export const isNotificationSoundEnabled = (): boolean => {
  if (typeof localStorage === 'undefined') {
    return true;
  }

  return localStorage.getItem(NOTIFICATION_SOUND_ENABLED_STORAGE_KEY) !== 'false';
};

/** Persists the user's completion-sound preference; call it from settings toggles. */
export const setNotificationSoundEnabled = (enabled: boolean): void => {
  if (typeof localStorage === 'undefined') {
    return;
  }

  localStorage.setItem(NOTIFICATION_SOUND_ENABLED_STORAGE_KEY, String(enabled));
};

/** Returns the id of the sound the user picked, or the default chime when unset. */
export const getNotificationSoundId = (): string => {
  if (typeof localStorage === 'undefined') {
    return DEFAULT_NOTIFICATION_SOUND_ID;
  }

  return localStorage.getItem(NOTIFICATION_SOUND_ID_STORAGE_KEY) || DEFAULT_NOTIFICATION_SOUND_ID;
};

/**
 * Mirrors the server-stored sound choice into this browser, so the chat call sites can
 * play it without waiting for the settings dialog to load the preferences again.
 */
export const setNotificationSoundId = (soundId: string): void => {
  if (typeof localStorage === 'undefined') {
    return;
  }

  localStorage.setItem(NOTIFICATION_SOUND_ID_STORAGE_KEY, findNotificationSound(soundId).id);
};

/** Returns the shared AudioContext, creating it on first use. Private to the sound helpers. */
const getAudioContext = (): AudioContext | null => {
  if (!AudioContextConstructor) {
    return null;
  }

  if (!audioContext) {
    audioContext = new AudioContextConstructor();
  }

  return audioContext;
};

/** Schedules one synthesized sine tone on the shared context. Private to `playNotificationSound`. */
const playTone = (
  context: AudioContext,
  frequency: number,
  startsAt: number,
  duration: number,
  peakVolume: number,
): void => {
  const oscillator = context.createOscillator();
  const gain = context.createGain();

  oscillator.type = 'sine';
  oscillator.frequency.setValueAtTime(frequency, startsAt);

  // Shape the volume so the synthesized tone starts and stops cleanly.
  gain.gain.setValueAtTime(0.0001, startsAt);
  gain.gain.exponentialRampToValueAtTime(peakVolume, startsAt + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, startsAt + duration);

  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start(startsAt);
  oscillator.stop(startsAt + duration + 0.02);
};

/** Plays the synthesized two-tone chime. Private to `playNotificationSound`. */
const playSynthesizedChime = async (): Promise<void> => {
  const context = getAudioContext();
  if (!context) {
    return;
  }

  try {
    if (context.state === 'suspended') {
      await context.resume();
    }

    const now = context.currentTime;
    playTone(context, 740, now, 0.12, 0.075);
    playTone(context, 988, now + 0.11, 0.16, 0.06);
  } catch (error) {
    // Browsers may block audio until the page receives a user gesture.
    console.warn('Unable to play notification sound:', error);
  }
};

/** One reused element per file, because a fresh `Audio` refetches the sound on every run. */
const soundFileElements = new Map<string, HTMLAudioElement>();

/** Plays one of the bundled sound files; reports false when the browser would not play it. */
const playSoundFile = async (src: string): Promise<boolean> => {
  if (typeof Audio === 'undefined') {
    return false;
  }

  let element = soundFileElements.get(src);
  if (!element) {
    element = new Audio(src);
    element.preload = 'auto';
    soundFileElements.set(src, element);
  }

  try {
    element.volume = NOTIFICATION_SOUND_FILE_VOLUME;
    element.currentTime = 0;
    await element.play();
    return true;
  } catch (error) {
    // A blocked autoplay, a missing file or an unsupported codec all land here; the
    // caller falls back to the synthesized chime so the user still hears something.
    console.warn('Unable to play notification sound file:', error);
    return false;
  }
};

/**
 * Plays the notification sound, honouring the user's preference unless `force` is set
 * (settings previews pass `force` so the user can hear a sound while they are off).
 * `soundId` overrides the stored choice, which is how the settings tab previews a sound
 * the user has not picked yet.
 */
export const playNotificationSound = async (
  { force = false, soundId }: { force?: boolean; soundId?: string } = {},
): Promise<void> => {
  if (!force && !isNotificationSoundEnabled()) {
    return;
  }

  const sound = findNotificationSound(soundId ?? getNotificationSoundId());
  if (sound.src && (await playSoundFile(sound.src))) {
    return;
  }

  await playSynthesizedChime();
};

/** Plays the chime for a finished assistant turn; named for the chat call site it serves. */
export const playChatCompletionSound = (
  options: { force?: boolean; soundId?: string } = {},
): Promise<void> => playNotificationSound(options);

// ---------------------------

//----------------- DOCUMENT TITLE ------------

/** Browser tab title shown when no project or session is selected. Private to the title helpers. */
const DEFAULT_PAGE_TITLE = 'naru';

/**
 * Resolves the human-readable label for a session: the persisted `summary` (the custom
 * name the sessions API returns for every provider, Cursor included), else the `name` a
 * Cursor session object may carry locally, else the provider's placeholder. Reads the
 * same fields in the same order as the sidebar row, so the header, document title and
 * sidebar never disagree about a session's name.
 */
export const getSessionTitle = (session: ProjectSession): string => {
  const title = (session.summary as string) || (session.name as string);
  if (session.__provider === 'cursor') {
    return title || 'Untitled Session';
  }

  return title || 'New Session';
};

/**
 * Builds the browser tab title for the current selection: the session title when one is
 * open, otherwise the project name, otherwise the app name.
 */
export const getPageTitle = (
  selectedProject: Project | null,
  selectedSession: ProjectSession | null,
): string => {
  if (selectedSession) {
    return getSessionTitle(selectedSession);
  }

  const displayName = selectedProject?.displayName?.trim();
  return displayName ? `${displayName} - ${DEFAULT_PAGE_TITLE}` : DEFAULT_PAGE_TITLE;
};

// ---------------------------

//----------------- SLASH COMMANDS ------------

/**
 * Whether a slash command is a provider skill (as opposed to a built-in or a
 * custom `.md` command). Skills are mapped with `type: 'skill'`; the metadata
 * check catches entries that only carry the skill marker there. Used wherever
 * commands are grouped or executed differently by kind.
 */
export const isSkillCommand = (command: SlashCommand): boolean =>
  command.type === 'skill' || command.metadata?.type === 'skill';

// ---------------------------

//----------------- QUICK SETTINGS PANEL ------------

/** DOM id of a quick settings tab button; pairs with `getQuickSettingsTabPanelId` for aria-controls / aria-labelledby. */
export const getQuickSettingsTabId = (tab: QuickSettingsTab): string => `quick-settings-tab-${tab}`;

/** DOM id of the tabpanel a quick settings tab controls; pairs with `getQuickSettingsTabId`. */
export const getQuickSettingsTabPanelId = (tab: QuickSettingsTab): string => `quick-settings-tabpanel-${tab}`;
