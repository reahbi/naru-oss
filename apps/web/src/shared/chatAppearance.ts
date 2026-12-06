import { readUserPreference, writeUserPreference } from '@/shared/userSettings';

/**
 * How wide the chat column is and how large its text reads — Settings → Appearance.
 *
 * CloudCLI pins the transcript and the composer to one width (`54.25rem`), which
 * leaves a wide window mostly empty, and renders a message at `prose-sm`, which
 * is 14px no matter the screen. Both are CSS custom properties now, so a change
 * is one style write on `<html>` rather than a re-render of the transcript:
 * `--naru-chat-width` feeds the `max-w-[var(--naru-chat-width)]` of every
 * element in the chat column, and `--naru-chat-font-scale` multiplies the type
 * sizes scoped to `.chat-messages-pane` in `index.css`.
 *
 * The pair is stored as one `chatAppearance` preference in `auth.db`, so the
 * phone and every computer agree on it.
 */

export type ChatWidthId = 'narrow' | 'default' | 'wide' | 'wider' | 'full';

export type ChatWidthOption = {
  id: ChatWidthId;
  /** English name, also the i18n fallback for `appearanceSettings.chat.width.options.<id>`. */
  label: string;
  /** The CSS length `--naru-chat-width` is set to. */
  value: string;
};

export type ChatAppearance = {
  widthId: ChatWidthId;
  /** Size of the message body in pixels; the rest of the transcript scales with it. */
  fontSize: number;
};

/** What a message body renders at in stock CloudCLI (`prose-sm`), and the scale's 1.0 point. */
export const DEFAULT_CHAT_FONT_SIZE = 14;

/** Offered in the settings select, in the order it lists them. */
export const CHAT_FONT_SIZES: readonly number[] = [12, 13, 14, 15, 16, 18, 20];

/** The width stock CloudCLI pins the chat column to. */
const DEFAULT_CHAT_WIDTH: ChatWidthOption = { id: 'default', label: 'Default', value: '54.25rem' };

/** The rest trade side margin for line length, in the order the settings select lists them. */
export const CHAT_WIDTH_OPTIONS: readonly ChatWidthOption[] = [
  { id: 'narrow', label: 'Narrow', value: '44rem' },
  DEFAULT_CHAT_WIDTH,
  { id: 'wide', label: 'Wide', value: '68rem' },
  { id: 'wider', label: 'Wider', value: '82rem' },
  { id: 'full', label: 'Full width', value: '100%' },
];

export const DEFAULT_CHAT_APPEARANCE: ChatAppearance = {
  widthId: DEFAULT_CHAT_WIDTH.id,
  fontSize: DEFAULT_CHAT_FONT_SIZE,
};

/** Resolves a stored id to an option, falling back to the default for unknown or missing ids. */
export const findChatWidth = (widthId?: string | null): ChatWidthOption =>
  CHAT_WIDTH_OPTIONS.find((option) => option.id === widthId) ?? DEFAULT_CHAT_WIDTH;

/**
 * Reads the stored pair, filling in a default for anything the user has never
 * chosen. Reading must never write: this runs on the first render, and a write
 * here would push this device's defaults over a choice made on another one
 * before the server's copy had arrived.
 */
export const readChatAppearance = (): ChatAppearance => {
  const stored = readUserPreference<Partial<Record<keyof ChatAppearance, unknown>>>(
    'chatAppearance',
    {},
  );

  const fontSize = typeof stored.fontSize === 'number' ? stored.fontSize : Number(stored.fontSize);

  return {
    widthId: findChatWidth(typeof stored.widthId === 'string' ? stored.widthId : null).id,
    fontSize: CHAT_FONT_SIZES.includes(fontSize) ? fontSize : DEFAULT_CHAT_APPEARANCE.fontSize,
  };
};

/** Writes both values as one preference. Called only from a user edit. */
export const writeChatAppearance = (appearance: ChatAppearance): void => {
  writeUserPreference('chatAppearance', {
    widthId: appearance.widthId,
    fontSize: appearance.fontSize,
  });
};

/**
 * Puts the pair on the document as custom properties. `index.css` carries the
 * same defaults on `:root`, so the stylesheet still renders stock CloudCLI
 * widths if this never runs.
 */
export const applyChatAppearance = (
  appearance: ChatAppearance,
  root: HTMLElement = document.documentElement,
): void => {
  root.style.setProperty('--naru-chat-width', findChatWidth(appearance.widthId).value);
  root.style.setProperty(
    '--naru-chat-font-scale',
    String(appearance.fontSize / DEFAULT_CHAT_FONT_SIZE),
  );
};
