import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * naru (docs/specs/computer-screen.md): the computer-screen skill — get this computer's
 * whole screen opening from the header's [Remote] button by setting up TailRemote on it,
 * and explain the steps for Mac and Windows in plain words. Claude loads the folder as a
 * plugin; the other AIs read the file.
 */
export const SCREEN_PLUGIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'screen-plugin');
export const SCREEN_SKILL_FILE = path.join(SCREEN_PLUGIN_DIR, 'skills', 'computer-screen', 'SKILL.md');

const ASK = 'seeing or setting up a computer\'s whole screen / [Remote] ("원격")';
export const SCREEN_INSTRUCTIONS_CLAUDE = `Remote computer screen (${ASK}): use the naru-screen:computer-screen skill. Never take or read pictures of that screen yourself.`;
export const SCREEN_INSTRUCTIONS_OTHER = `Remote computer screen (${ASK}): read ${SCREEN_SKILL_FILE} and follow it. Never take or read pictures of that screen yourself.`;
