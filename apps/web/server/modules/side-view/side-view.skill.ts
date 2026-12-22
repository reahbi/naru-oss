import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * naru (M17, docs/specs/side-view.md §15.13): the test-server skill — start a project's
 * dev server, asking which one with a choice card when there are several, and show it in
 * the side browser. Claude loads the folder as a plugin; the other AIs read the file.
 */
export const PREVIEW_PLUGIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'plugin');
export const PREVIEW_SKILL_FILE = path.join(PREVIEW_PLUGIN_DIR, 'skills', 'test-server', 'SKILL.md');

const ASK = 'starting a project test server in the side browser ("서버 켜고 여기 띄우기")';
export const PREVIEW_INSTRUCTIONS_CLAUDE = `Test server preview (${ASK}): use the naru-preview:test-server skill.`;
export const PREVIEW_INSTRUCTIONS_OTHER = `Test server preview (${ASK}): read ${PREVIEW_SKILL_FILE} and follow it.`;
