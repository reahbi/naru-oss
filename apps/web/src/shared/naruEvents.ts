/** naru (2026-11-28): window events between modules that do not import each other. */

/** Ask the sidebar to open its folder picker (the project wizard) — fired by the first screen's first-steps card. */
export const OPEN_NEW_PROJECT_EVENT = 'naru:open-new-project';

/** One-shot sessionStorage marker set on onboarding completion so naru's install project opens first even when extra projects were imported. */
export const PREFER_INSTALL_PROJECT_ONCE_KEY = 'naru:prefer-install-project-once';
