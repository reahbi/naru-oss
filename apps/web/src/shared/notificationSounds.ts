/**
 * The completion sounds offered in Settings → Notifications.
 *
 * `chime` is the two-tone the app synthesizes in `utils.ts` and stays the default, so the
 * sound keeps working when the audio files cannot be fetched. The rest are AOSP notification
 * sounds (Apache-2.0, see `NOTICE`) converted to mono mp3 in `public/sounds/` and level
 * matched, so switching between them does not change how loud naru is.
 */
export type NotificationSoundOption = {
  id: string;
  /** English name, also the i18n fallback for `notifications.sound.options.<id>`. */
  label: string;
  /** Path of the audio file, or null for the synthesized chime. */
  src: string | null;
};

/** Played when the user has never chosen a sound, and whenever a stored choice no longer exists. */
export const DEFAULT_NOTIFICATION_SOUND_ID = 'chime';

/** The first entry is the default; the order is the order the settings tab lists them in. */
export const NOTIFICATION_SOUND_OPTIONS: readonly NotificationSoundOption[] = [
  { id: 'chime', label: 'Chime (built-in)', src: null },
  { id: 'argon', label: 'Argon', src: '/sounds/argon.mp3' },
  { id: 'krypton', label: 'Krypton', src: '/sounds/krypton.mp3' },
  { id: 'proxima', label: 'Proxima', src: '/sounds/proxima.mp3' },
  { id: 'selenium', label: 'Selenium', src: '/sounds/selenium.mp3' },
  { id: 'tethys', label: 'Tethys', src: '/sounds/tethys.mp3' },
  { id: 'zirconium', label: 'Zirconium', src: '/sounds/zirconium.mp3' },
];

/** Resolves a stored id to an option, falling back to the default for unknown or missing ids. */
export const findNotificationSound = (soundId?: string | null): NotificationSoundOption =>
  NOTIFICATION_SOUND_OPTIONS.find((option) => option.id === soundId) ?? NOTIFICATION_SOUND_OPTIONS[0];
