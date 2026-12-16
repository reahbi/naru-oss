import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * naru (M17, docs/specs/side-view.md §15.13): the test-server skill — start a project's
 * dev server, asking which one with a choice card when there are several, and show it in
 * the side browser. Claude loads the folder as a plugin; the other AIs read the file.
 */
export const PREVIEW_PLUGIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'plugin');
export const PREVIEW_SKILL_FILE = path.join(PREVIEW_PLUGIN_DIR, 'skills', 'test-server', 'SKILL.md');

const ASK = 'starting a project\'s test server and showing it in the side browser (the user asks to run the server or site, or presses [Start server & open here] / [서버 켜고 여기 띄우기])';
export const PREVIEW_INSTRUCTIONS_CLAUDE = `For ${ASK}, use the naru-preview:test-server skill: it asks which one with a choice card when the project has several.`;
export const PREVIEW_INSTRUCTIONS_OTHER = `For ${ASK}, read ${PREVIEW_SKILL_FILE} and follow it: it asks which one with a choice card when the project has several.`;
