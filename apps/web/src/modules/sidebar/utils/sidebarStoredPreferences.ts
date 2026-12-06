import type { ProjectSortOrder } from '@/shared/types';
import { readUserPreference } from '@/shared/userSettings';
import { computerScopedKey } from '@/shared/naruComputer';

export const readProjectSortOrder = (): ProjectSortOrder => (
  readUserPreference<ProjectSortOrder>('projectSortOrder', 'name') === 'date' ? 'date' : 'name'
);

const LEGACY_STARRED_PROJECTS_STORAGE_KEY = 'starredProjects';

/**
 * Reads legacy project stars from localStorage (used only for one-time migration to backend).
 */
export const readLegacyStarredProjectIds = (): string[] => {
  try {
    const saved = localStorage.getItem(LEGACY_STARRED_PROJECTS_STORAGE_KEY);
    if (!saved) {
      return [];
    }

    const parsed = JSON.parse(saved) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map((value) => String(value).trim())
      .filter((value) => value.length > 0);
  } catch {
    return [];
  }
};

/**
 * Clears the legacy localStorage stars key after migration to backend completes.
 */
export const clearLegacyStarredProjectIds = () => {
  try {
    localStorage.removeItem(LEGACY_STARRED_PROJECTS_STORAGE_KEY);
  } catch {
    // Keep UI responsive even if storage is unavailable.
  }
};

// naru (M3): which sidebar sections are folded, per computer.
const COLLAPSED_SECTIONS_KEY = computerScopedKey('collapsedSections');

export const readCollapsedSections = (): Set<string> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(COLLAPSED_SECTIONS_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(parsed) ? parsed.map(String) : []);
  } catch {
    return new Set();
  }
};

export const writeCollapsedSections = (sections: Set<string>): void => {
  try {
    localStorage.setItem(COLLAPSED_SECTIONS_KEY, JSON.stringify([...sections]));
  } catch {
    // storage full or blocked: the sections just open again next time
  }
};

// naru: whether the sidebar's "Finished" group is open (default open), per computer.
const FINISHED_OPEN_KEY = computerScopedKey('finishedOpen');

export const readFinishedOpen = (): boolean => {
  try {
    return localStorage.getItem(FINISHED_OPEN_KEY) !== 'false';
  } catch {
    return true;
  }
};

export const writeFinishedOpen = (open: boolean): void => {
  try {
    localStorage.setItem(FINISHED_OPEN_KEY, String(open));
  } catch {
    // Keep UI responsive even if storage is unavailable.
  }
};

// naru: whether the sidebar's "Working now" group is open (default open), per
// computer. It sits above the projects, so on a busy day it pushed the project
// list off the screen with no way to fold it.
const WORKING_NOW_OPEN_KEY = computerScopedKey('workingNowOpen');

export const readWorkingNowOpen = (): boolean => {
  try {
    return localStorage.getItem(WORKING_NOW_OPEN_KEY) !== 'false';
  } catch {
    return true;
  }
};

export const writeWorkingNowOpen = (open: boolean): void => {
  try {
    localStorage.setItem(WORKING_NOW_OPEN_KEY, String(open));
  } catch {
    // Keep UI responsive even if storage is unavailable.
  }
};

// naru (2026-11-27): the project rail — which project the panel shows, and the
// projects work lifted from below the fold to just under the stars (newest
// first), per computer.
const PROJECT_RAIL_KEY = computerScopedKey('projectRailSelected');
const PROJECT_RAIL_RAISED_KEY = computerScopedKey('projectRailRaised');

export const readProjectRailSelected = (): string | null => {
  try {
    return localStorage.getItem(PROJECT_RAIL_KEY);
  } catch {
    return null;
  }
};

export const writeProjectRailSelected = (key: string): void => {
  try {
    localStorage.setItem(PROJECT_RAIL_KEY, key);
  } catch {
    // Keep UI responsive even if storage is unavailable.
  }
};

export const readProjectRailRaised = (): string[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(PROJECT_RAIL_RAISED_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};

export const writeProjectRailRaised = (raised: readonly string[]): void => {
  try {
    localStorage.setItem(PROJECT_RAIL_RAISED_KEY, JSON.stringify(raised));
  } catch {
    // Keep UI responsive even if storage is unavailable.
  }
};
