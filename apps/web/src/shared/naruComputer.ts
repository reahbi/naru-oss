/**
 * naru (M3 → M7, docs/specs/multi-machine.md §8): UI state that belongs to one
 * computer is stored under that computer's id. Until the Mac hub shows several
 * computers in one window (M7) there is only the local one.
 */
export const LOCAL_COMPUTER_ID = 'local';

export const computerScopedKey = (key: string, computerId: string = LOCAL_COMPUTER_ID): string =>
  `naru:${computerId}:${key}`;

/** naru: fired after a project's sidebar display changed; the projects state refetches. */
export const PROJECTS_CHANGED_EVENT = 'naru:projects-changed';
