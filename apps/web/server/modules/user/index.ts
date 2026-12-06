// userRoutes: used by the server entrypoint to mount protected user-profile endpoints.
export { userRoutes } from './user.module.js';
export { createPreferenceSync, hubOrigin } from './preferences.sync.js';
export { resolveOwnerLanguage, resolveUserLanguage, type ResolveLanguageOptions } from './user-language.js';
