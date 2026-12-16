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

const ASK = 'opening a computer\'s whole screen from naru (the user asks to see or set up a computer\'s screen or "remote" ("원격"), or asks how the [Remote] / [원격] screen is connected, set up or typed in)';
export const SCREEN_INSTRUCTIONS_CLAUDE = `For ${ASK}, use the naru-screen:computer-screen skill. Never take or read pictures of that screen yourself.`;
export const SCREEN_INSTRUCTIONS_OTHER = `For ${ASK}, read ${SCREEN_SKILL_FILE} and follow it. Never take or read pictures of that screen yourself.`;
