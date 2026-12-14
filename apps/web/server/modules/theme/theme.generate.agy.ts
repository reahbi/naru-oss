/**
 * naru (docs/specs/theme-pictures.md §4-A, 2026-12-10): theme pictures from Antigravity.
 *
 * Measured on 2026-12-10: one `agy acp` run with a text prompt makes one picture in about
 * 40 s through agy's own image-generator helper, without asking for any permission, and
 * leaves it in `~/.gemini/antigravity-cli/brain/<conversation id>/<name>_<time>.jpg`
 * (1344×756 for 16:9). A reference picture named by its path in the prompt is read and
 * redrawn (about 48 s). The run here: a fresh temporary folder, naru's "pictures only"
 * instructions in agy's system-prompt slot, every permission request refused (no shell,
 * no files, no browser), the reference pictures copied into the folder, then the newest
 * picture in that conversation's folder (or one of its helpers' folders) is read back.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import sharp from 'sharp';

import type { AcpRun, AcpRunOptions } from '@/modules/providers/list/gemini/gemini-acp.run.js';

export type AgyPictureRequest = {
  /** The full picture prompt (subject, style, the slot's layout rules and the no-text clause). */
  prompt: string;
  /** The picture's shape, e.g. "16:9"; null leaves it to agy. */
  aspectRatio: string | null;
  references: Buffer[];
};

export type AgyDeps = {
  cliPath?: string | null;
  start?: (options: AcpRunOptions) => Promise<AcpRun>;
  brainDir?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  timeoutMs?: number;
};

const TIMEOUT_MS = 4 * 60_000;

/**
 * A tool call agy may make in a picture run: its image-generator helper, the image tool itself,
 * or reading the reference picture. Anything else (a browser, a shell, a skill that sends it to
 * Google Flow) ends the run at once.
 */
export function pictureToolAllowed(update: Record<string, any>): boolean { // eslint-disable-line @typescript-eslint/no-explicit-any
  const name = String(update?.name ?? update?.title ?? '').toLowerCase();
  const args = update?.args ?? update?.rawInput ?? {};
  if (name.includes('invoke_subagent') || name.includes('subagent')) {
    const kind = `${args?.TypeName ?? ''} ${args?.Role ?? ''}`.toLowerCase();
    return /image|picture|illustrat|art/.test(kind) && !/browser|research|web/.test(kind);
  }
  return /image|picture|view_file|read_file|read file|view file/.test(name) && !/browser|command|shell|write|edit|delete/.test(name);
}
const IMAGE_FILE = /\.(png|jpe?g|webp)$/i;
const SESSION_ID = /^[A-Za-z0-9_-]{6,80}$/;

/** Where agy keeps one folder per conversation (the same path on Mac and Windows). */
export const agyBrainDir = (home = os.homedir()) => path.join(home, '.gemini', 'antigravity-cli', 'brain');

const ASPECT_WORDS: Record<string, string> = {
  '16:9': 'wide 16:9 landscape format',
  '21:9': 'ultra-wide 21:9 panorama format',
  '1:1': 'square 1:1 format',
  '4:3': '4:3 landscape format',
  '3:4': '3:4 portrait format',
  '9:16': 'tall 9:16 portrait format',
  '3:2': '3:2 landscape format',
  '2:3': '2:3 portrait format',
};

/** naru's instructions for the picture-making conversation (agy's system-prompt slot). */
export const AGY_PICTURE_SYSTEM = [
  'You make one picture for naru\'s theme board and nothing else.',
  'Use only your built-in image generation tool, exactly once.',
  'Never open a browser, never run shell commands, never use skills, Google Flow, Aside or any other tool, and never ask questions.',
  'When the picture is made, reply with its saved file path only.',
].join(' ');

/** The one user message of a picture run. */
export function agyPictureText(request: AgyPictureRequest, referencePaths: string[]): string {
  const lines: string[] = [];
  if (referencePaths.length) {
    lines.push(`Reference picture${referencePaths.length > 1 ? 's' : ''}: ${referencePaths.join(', ')}`);
    lines.push('Redraw from the reference: keep the subject, its markings, colours of fur or material, and its identity; change only what the picture description asks for.');
  }
  lines.push(`Picture: ${request.prompt}`);
  const shape = request.aspectRatio ? ASPECT_WORDS[request.aspectRatio] ?? `${request.aspectRatio} format` : null;
  if (shape) lines.push(`Shape: ${shape}.`);
  lines.push('Make it with your image generation tool now, then reply with the saved file path only.');
  return lines.join('\n');
}

/**
 * Pictures written for one agy conversation at or after `since`, newest first: its own
 * folder, then the folders of the helpers it started (`.system_generated/subagents/<id>.json`).
 */
export function findAgyPictures(brainDir: string, sessionId: string, since: number): string[] {
  if (!SESSION_ID.test(sessionId)) return [];
  const folders = [path.join(brainDir, sessionId)];
  try {
    for (const name of fs.readdirSync(path.join(brainDir, sessionId, '.system_generated', 'subagents'))) {
      const helper = name.replace(/\.json$/i, '');
      if (helper !== name && SESSION_ID.test(helper)) folders.push(path.join(brainDir, helper));
    }
  } catch {
    // No helpers.
  }
  const found: { file: string; at: number }[] = [];
  for (const folder of folders) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !IMAGE_FILE.test(entry.name)) continue;
      const file = path.join(folder, entry.name);
      try {
        const at = fs.statSync(file).mtimeMs;
        if (at >= since - 2000) found.push({ file, at });
      } catch {
        // Gone meanwhile.
      }
    }
  }
  return found.sort((a, b) => b.at - a.at).map((entry) => entry.file);
}

/** A picture path agy wrote in its reply: only inside this run's folders, and made since the run began. */
export function pictureFromReply(reply: string, allowedRoots: string[], since = 0): string | null {
  const candidates = reply.match(/(?:[A-Za-z]:\\|\/)[^\n`'"<>|*?]+?\.(?:png|jpe?g|webp)/gi) ?? [];
  const norm = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);
  for (const candidate of candidates) {
    const full = path.resolve(candidate.trim());
    if (!allowedRoots.some((root) => norm(full).startsWith(norm(path.resolve(root)) + path.sep))) continue;
    try {
      const stat = fs.statSync(full);
      if (stat.isFile() && stat.mtimeMs >= since - 2000) return full;
    } catch {
      // Not there.
    }
  }
  return null;
}

/** One picture from Antigravity, as PNG. Throws a plain reason when none comes back. */
export async function generateWithAgy(request: AgyPictureRequest, deps: AgyDeps = {}): Promise<Buffer> {
  const { resolveGeminiCliPath } = await import('@/shared/gemini-cli-path.js');
  const cliPath = deps.cliPath === undefined ? resolveGeminiCliPath() : deps.cliPath;
  if (!cliPath) throw new Error('Antigravity (agy) is not installed on this computer');
  const start = deps.start ?? (await import('@/modules/providers/list/gemini/gemini-acp.run.js')).startAcpRun;
  const brainDir = deps.brainDir ?? agyBrainDir();
  const now = deps.now ?? Date.now;
  const room = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-theme-agy-'));
  const since = now();
  try {
    const referencePaths = request.references.map((buffer, index) => {
      const file = path.join(room, `reference-${index + 1}.png`);
      fs.writeFileSync(file, buffer);
      return file;
    });
    let reply = '';
    let strayTool: string | null = null;
    let stopForStray: (() => void) | null = null;
    // naru's own MCP settings are not this run's business.
    const env = Object.fromEntries(Object.entries(deps.env ?? process.env).filter(([key]) => !key.startsWith('NARU_MCP_')));
    const run = await start({
      cliPath,
      env,
      cwd: room,
      resumeId: null,
      mcpServers: [],
      systemAppend: AGY_PICTURE_SYSTEM,
      modeId: null,
      modelIds: [],
      prompt: [{ type: 'text', text: agyPictureText(request, referencePaths) }],
      onUpdate: (update) => {
        if (update?.sessionUpdate === 'agent_message_chunk' && typeof update?.content?.text === 'string') reply += update.content.text;
        if (update?.sessionUpdate === 'tool_call' && !strayTool && !pictureToolAllowed(update)) {
          strayTool = String(update?.name ?? update?.title ?? 'a tool');
          stopForStray?.();
        }
      },
      // Only the picture itself may be approved: no shell, no file writes, no browser.
      onPermission: async (request) => {
        if (!pictureToolAllowed(request.toolCall)) return null;
        return request.options.find((option) => option.kind === 'allow_once')?.optionId ?? null;
      },
    });
    let timer: NodeJS.Timeout | null = null;
    try {
      await Promise.race([
        run.done,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Antigravity took longer than four minutes for one picture')), deps.timeoutMs ?? TIMEOUT_MS);
          stopForStray = () => reject(new Error(`Antigravity tried to use ${strayTool} instead of its picture tool; stopped`));
          if (strayTool) stopForStray();
        }),
      ]);
    } catch (error) {
      await run.cancel().catch(() => undefined);
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      run.close();
    }
    const folders = [path.join(brainDir, run.sessionId), room];
    const file = findAgyPictures(brainDir, run.sessionId, since)[0] ?? pictureFromReply(reply, folders, since);
    if (!file) {
      const said = reply.replace(/\s+/g, ' ').trim().slice(0, 160);
      throw new Error(`Antigravity did not return a picture${said ? `: ${said}` : ''}`);
    }
    try {
      return await sharp(fs.readFileSync(file), { limitInputPixels: 60_000_000 }).png().toBuffer();
    } catch {
      throw new Error('Antigravity returned something that is not a picture');
    }
  } finally {
    removeRoom(room);
  }
}

/** The run folder goes; on Windows a process that is still closing may hold it a moment, which never spoils a result. */
function removeRoom(room: string): void {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.rmSync(room, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      return;
    } catch {
      // Try again, then leave it to the system's temporary-file cleanup.
    }
  }
}

/** Whether Antigravity can make pictures here: installed and signed in. Never starts a run. */
export async function agyPictureStatus(deps: { cliPath?: string | null; signedIn?: () => Promise<boolean> } = {}): Promise<{ ok: boolean; why?: string }> {
  const { resolveGeminiCliPath } = await import('@/shared/gemini-cli-path.js');
  const cliPath = deps.cliPath === undefined ? resolveGeminiCliPath() : deps.cliPath;
  if (!cliPath) return { ok: false, why: 'Antigravity (agy) is not installed on this computer' };
  try {
    const signedIn = deps.signedIn ?? (async () => {
      const { GeminiProviderAuth } = await import('@/modules/providers/list/gemini/gemini-auth.provider.js');
      return Boolean((await new GeminiProviderAuth().getStatus()).authenticated);
    });
    return (await signedIn()) ? { ok: true } : { ok: false, why: 'Antigravity is not signed in on this computer' };
  } catch {
    return { ok: false, why: 'could not check the Antigravity sign-in' };
  }
}
