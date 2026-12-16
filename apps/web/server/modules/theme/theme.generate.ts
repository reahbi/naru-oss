/**
 * naru (docs/specs/theming.md §4.3, §6.3 — P2): picture generation the server calls
 * itself (the key never enters a conversation).
 *
 * Which service (docs/specs/theme-pictures.md §3-1, 2026-12-10): Antigravity (`agy`, the
 * user's own Antigravity sign-in; theme.generate.agy.ts) first, then Vertex below; with
 * neither, the board's AI draws (`theme_asset draw`) and treats the photo. Fixed with
 * `NARU_THEME_IMAGE_SERVICE=agy|vertex|off`.
 *
 * The Vertex path measured on 2026-11-30: Vertex AI `gemini-3.1-flash-image` through the
 * global endpoint of v1beta1 (v1 and the regional endpoints answer 404 for this
 * model), authorised with the user's own `gcloud` login. The access token comes
 * from `gcloud auth print-access-token` and is never logged or returned.
 *
 * Prompts are English; the server adds the slot's layout and background (`recipeFor`)
 * and always ends with the common "no text, no logo …" clause (images.md §3).
 * Same-figure candidates come as one 2×2 sheet; `splitSheet` cuts it into four
 * trimmed pictures.
 */
import { execFile } from 'node:child_process';

import sharp from 'sharp';

import { agyPictureStatus, generateWithAgy } from './theme.generate.agy.js';
import type { AgyPictureRequest } from './theme.generate.agy.js';

export type ExecLike = (command: string, args: string[]) => Promise<{ stdout: string }>;
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export type GenerateDeps = {
  exec?: ExecLike;
  fetchImpl?: FetchLike;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Antigravity: whether it can make pictures here, and one picture (tests replace both). */
  agyStatus?: () => Promise<{ ok: boolean; why?: string }>;
  agyGenerate?: (request: AgyPictureRequest) => Promise<Buffer>;
};

export const DEFAULT_IMAGE_MODEL = 'gemini-3.1-flash-image';
export const ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

/** images.md §3: every prompt ends with this. "single image" is dropped for a sheet. */
export const NEGATIVE_CLAUSE = 'no text, no letters, no logo, no watermark, no signature, no border, no drop shadow, no ground shadow, no gradient background';
const SINGLE = 'single image, no collage, no grid';
const SHEET = 'Four separate figures arranged two by two on the same background, each centred in its own quarter with wide empty space around it; no grid, no panels, no lines, frames, boxes, dividers or numbers anywhere.';

/** What the picture is for (theme_asset `as`) and how it is painted. */
export type Purpose = { as: 'landscape-photo' | 'landscape-mask' | 'chat-photo' | 'character' | 'boat' | 'mark' | 'runner-sheet' | 'deck-strip' | 'deck-idle-tiles'; mode?: 'colour' | 'mask' };

const GREEN = 'on a flat, bright pure green (#00ff00) background — the same bright green everywhere, whatever the style or mood; no green and no shadow on the subject';
const INK = 'black ink only on plain white paper, open line work, no colour, no grey wash in the background, no red seal stamp, no calligraphy';
/**
 * images.md §3 as presets (2026-12-01): the model writes what to draw and in what style; the
 * server adds the layout each slot needs, the background the cutter expects and the rules,
 * so a prompt cannot forget them (the 2026-12-01 board's first sheet came back with grid lines).
 */
export function recipeFor(purpose: Purpose | undefined): string {
  if (!purpose) return '';
  const mask = purpose.mode === 'mask';
  switch (purpose.as) {
    case 'landscape-photo':
      return 'Wide scene filling the whole frame edge to edge. Everything sits in the lower right third; the upper-left two thirds is open and quiet within the same scene (plain sky, a bare wall, mist or still water) with no clouds, birds, sun, moon or patterns, and no blank paper, panel or border. Any signs, screens or shop fronts are blank, with no lettering.';
    case 'landscape-mask':
      return `Wide scene. Everything sits in the lower right third; the upper-left two thirds is blank paper. ${INK}.`;
    case 'chat-photo':
      return 'A calm, soft, low-detail picture that will lie blurred and faint behind chat text: large gentle shapes and soft colour spread evenly across the whole frame edge to edge, no single focal subject, nothing small or sharp, no strong contrast.';
    case 'character':
      return `One character, compact pose that fits a square (head and upper body large; no long limbs or thin props), two or three big shapes, thick even outlines, flat colours, centred with empty margin, ${mask ? INK : GREEN}.`;
    case 'boat':
      return `One small boat or vehicle seen from the side, two or three big shapes, thick even outlines, flat colours, readable when tiny, centred with empty margin, ${mask ? INK : GREEN}.`;
    case 'mark':
      return `One subject, centred with empty margin, two or three big shapes, thick even outlines, flat colours, readable when tiny, ${mask ? INK : GREEN}.`;
    case 'runner-sheet':
      return `Animation sprite sheet of six sequential frames showing one character running, trotting, or gliding to the right in a seamless looping cycle, arranged in a clean 3 columns by 2 rows grid (top row frames 1-3 left-to-right, bottom row frames 4-6 left-to-right). Keep identical character size, proportions, style, and ground baseline height in every frame; side profile facing right; generous empty margin around every single figure so frames never touch each other; no grid lines, no boxes, no panels, no dividers, no numbers, no ground shadow, ${mask ? INK : GREEN}.`;
    case 'deck-strip':
      return 'Ultra-wide 21:9 panoramic scene filling the frame edge to edge. Place all main subjects and story elements evenly across the middle horizontal third (vertical center 33% band) from left to right so an 8:1 center horizontal crop captures every subject cleanly; leave the upper and lower thirds as calm matching sky, mist, water or ground extension. Keep the left quarter slightly calmer for a small status badge.';
    case 'deck-idle-tiles':
      return 'Four filled square scenes arranged in a strict 2x2 quadrant grid edge to edge with zero gaps, no borders, no lines, no frames, no dividers and no text: three close-up scenes of the character (filling 65% of each quadrant, readable at 72px) and one cozy themed prop scene, each with its own soft filled background matching the theme palette.';
    default:
      return '';
  }
}

/**
 * The size worth asking for (measured 2026-12-01: 2K is 2752×1536 at 16:9 and 2048 square in
 * ~15 s). A first-screen picture and a sheet (four figures, each cut out and enlarged) need 2K;
 * one small figure or mark ends at 1024 anyway, so 1K.
 */
const sizeOf = (env: NodeJS.ProcessEnv, request: { sheet?: boolean; purpose?: Purpose }) => {
  const set = (env.NARU_THEME_IMAGE_SIZE ?? '').trim().toUpperCase();
  if (set === 'OFF') return null;
  if (['1K', '2K', '4K'].includes(set)) return set;
  const small = !request.sheet && request.purpose && request.purpose.as !== 'landscape-photo' && request.purpose.as !== 'landscape-mask' && request.purpose.as !== 'runner-sheet' && request.purpose.as !== 'deck-strip' && request.purpose.as !== 'deck-idle-tiles';
  return small ? '1K' : '2K';
};

// The service answers 429 when several pictures are asked at once (measured: two of four
// parallel calls refused, free again ~15 s later). Two at a time, and a refused one waits and tries again.
// Antigravity: its own agy process per picture; the image tool takes ~10 s but each run spends a
// minute or more on its helper (measured 2026-12-10: ~1 picture a minute at two at a time, and the
// image service answered "server capacity" to two at once now and then), so two at a time;
// `NARU_THEME_AGY_AT_ONCE` (1–6) changes it.
const MAX_AT_ONCE = 2;
const AGY_AT_ONCE = Math.min(6, Math.max(1, Number(process.env.NARU_THEME_AGY_AT_ONCE) || 2));
function queue(limit = MAX_AT_ONCE) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (running >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    running += 1;
    try {
      return await run();
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}
const slot = queue();
const agySlot = queue(AGY_AT_ONCE);
const RETRY_WAITS = [12_000, 25_000, 45_000];
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const STATUS_TTL = 5 * 60_000;
const TOKEN_TTL = 30 * 60_000;

const defaultExec: ExecLike = (command, args) => new Promise((resolve, reject) => {
  // gcloud is a .cmd on Windows, which execFile only starts through a shell; the arguments are fixed strings.
  const windows = process.platform === 'win32';
  execFile(windows ? `${command}.cmd` : command, args, { timeout: 30_000, windowsHide: true, shell: windows, encoding: 'utf8' }, (error, stdout) => {
    if (error) reject(error);
    else resolve({ stdout: String(stdout) });
  });
});

type Credentials = { token: string; project: string; at: number };
let credentials: Credentials | null = null;
let status: { at: number; value: GenerationStatus } | null = null;
/** Antigravity failed twice in a row on one picture: rest it until then, so each picture does not pay two failed runs first. */
let agyRestUntil = 0;

/** Forgets the cached token and status (tests, or after the user logs in again). */
export function resetGenerationCache(): void {
  credentials = null;
  status = null;
  agyRestUntil = 0;
}

const modelOf = (env: NodeJS.ProcessEnv) => (env.NARU_THEME_IMAGE_MODEL || DEFAULT_IMAGE_MODEL).trim();

/** A failure from gcloud, in plain words, without echoing its output (which could hold a token). */
function gcloudReason(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  if (code === 'ENOENT') return 'gcloud (Google Cloud CLI) is not installed on this computer';
  const text = String((error as { stderr?: unknown })?.stderr ?? (error as Error)?.message ?? '');
  if (/login|credential|auth|reauthenticat/i.test(text)) return 'gcloud is not logged in (run: gcloud auth login)';
  return 'gcloud could not give an access token';
}

async function getCredentials(deps: GenerateDeps): Promise<Credentials> {
  const now = (deps.now ?? Date.now)();
  if (credentials && now - credentials.at < TOKEN_TTL) return credentials;
  const exec = deps.exec ?? defaultExec;
  const env = deps.env ?? process.env;
  let project = (env.NARU_THEME_VERTEX_PROJECT ?? '').trim();
  if (!project) {
    try {
      project = (await exec('gcloud', ['config', 'get-value', 'project'])).stdout.trim();
    } catch (error) {
      throw new Error(gcloudReason(error));
    }
  }
  if (!project || project === '(unset)' || !/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(project)) {
    throw new Error('no Google Cloud project is set (NARU_THEME_VERTEX_PROJECT, or: gcloud config set project …)');
  }
  let token: string;
  try {
    token = (await exec('gcloud', ['auth', 'print-access-token'])).stdout.trim();
  } catch (error) {
    throw new Error(gcloudReason(error));
  }
  if (!token || /\s/.test(token)) throw new Error('gcloud is not logged in (run: gcloud auth login)');
  credentials = { token, project, at: now };
  return credentials;
}

export type ImageService = 'agy' | 'vertex';
export type GenerationStatus = { available: boolean; service: ImageService | null; model: string; label?: string; why?: string };

const SERVICE_LABEL: Record<ImageService, string> = { agy: 'Antigravity', vertex: 'Google Vertex' };
const AGY_MODEL = 'antigravity';

/** `NARU_THEME_IMAGE_SERVICE`: a fixed service, 'off', or null for "first one that works". */
function fixedService(env: NodeJS.ProcessEnv): ImageService | 'off' | null {
  const value = (env.NARU_THEME_IMAGE_SERVICE ?? '').trim().toLowerCase();
  return value === 'agy' || value === 'vertex' || value === 'off' ? value : null;
}

async function vertexStatus(deps: GenerateDeps, model: string): Promise<GenerationStatus> {
  try {
    await getCredentials(deps);
    return { available: true, service: 'vertex', model, label: SERVICE_LABEL.vertex };
  } catch (error) {
    return { available: false, service: null, model, why: error instanceof Error ? error.message : String(error) };
  }
}

async function agyStatusOf(deps: GenerateDeps): Promise<GenerationStatus> {
  if ((deps.now ?? Date.now)() < agyRestUntil) return { available: false, service: null, model: AGY_MODEL, why: 'Antigravity did not return pictures just now; resting for a few minutes' };
  const state = await (deps.agyStatus ?? (() => agyPictureStatus()))().catch(() => ({ ok: false, why: 'could not check Antigravity' }));
  return state.ok
    ? { available: true, service: 'agy', model: AGY_MODEL, label: SERVICE_LABEL.agy }
    : { available: false, service: null, model: AGY_MODEL, why: state.why };
}

/**
 * Whether this computer can generate pictures, and with what (cached for five minutes).
 * Antigravity first, then Vertex. Does not call either service.
 */
export async function generationStatus(deps: GenerateDeps = {}): Promise<GenerationStatus> {
  const now = (deps.now ?? Date.now)();
  if (status && now - status.at < STATUS_TTL) return status.value;
  const env = deps.env ?? process.env;
  const model = modelOf(env);
  const fixed = fixedService(env);
  let value: GenerationStatus;
  if (fixed === 'off') {
    value = { available: false, service: null, model, why: 'picture generation is turned off on this computer (NARU_THEME_IMAGE_SERVICE=off)' };
  } else if (fixed === 'vertex') {
    value = await vertexStatus(deps, model);
  } else if (fixed === 'agy') {
    value = await agyStatusOf(deps);
  } else {
    const agy = await agyStatusOf(deps);
    if (agy.available) value = agy;
    else {
      const vertex = await vertexStatus(deps, model);
      value = vertex.available ? vertex : { available: false, service: null, model, why: `${agy.why ?? 'no Antigravity'}; ${vertex.why ?? 'no Vertex'}` };
    }
  }
  status = { at: now, value };
  return value;
}

/** The prompt as sent: the request, the sheet layout when asked, and the common negative clause. */
export function buildPrompt(prompt: string, sheet = false, purpose?: Purpose): string {
  const body = prompt.trim().replace(/\s+/g, ' ').replace(/[.\s]+$/, '');
  const recipe = recipeFor(purpose);
  const head = recipe ? `${body}. ${recipe.replace(/[.\s]+$/, '')}` : body;
  const isMultiFrame = sheet || purpose?.as === 'runner-sheet' || purpose?.as === 'deck-idle-tiles';
  return sheet
    ? `${head}. ${SHEET} ${NEGATIVE_CLAUSE}.`
    : isMultiFrame
      ? `${head}. ${NEGATIVE_CLAUSE}.`
      : `${head}. ${NEGATIVE_CLAUSE}, ${SINGLE}.`;
}

export type GenerateRequest = { prompt: string; aspectRatio?: AspectRatio; references?: Buffer[]; sheet?: boolean; purpose?: Purpose };
export type Generated = { image: Buffer; service: ImageService; model: string; label: string; prompt: string; date: string };

/**
 * One picture from the service (PNG, re-encoded without metadata). `references` are
 * sent as reference images (the chosen character, for poses); `sheet` asks for a
 * 2×2 sheet of the same figure.
 */
export async function generate(request: GenerateRequest, deps: GenerateDeps = {}): Promise<Generated> {
  const text = (request.prompt ?? '').trim();
  if (!text) throw new Error('say what to draw');
  if (text.length > 4000) throw new Error('the prompt is too long (at most 4000 characters)');
  if (request.aspectRatio && !(ASPECT_RATIOS as readonly string[]).includes(request.aspectRatio)) {
    throw new Error(`aspect ratio must be one of ${ASPECT_RATIOS.join(', ')}`);
  }
  const references = request.references ?? [];
  if (references.length > 3) throw new Error('at most three reference pictures');
  const chosen = await generationStatus(deps);
  if (!chosen.available) throw new Error(`picture generation is not set up on this computer (${chosen.why ?? 'no service'})`);
  if (chosen.service === 'agy') {
    try {
      return await generateAgy(request, text, references, deps);
    } catch (error) {
      // Antigravity failed twice: Vertex, when this computer has it and nothing fixed the service.
      if (fixedService(deps.env ?? process.env) === 'agy' || !(await vertexStatus(deps, modelOf(deps.env ?? process.env))).available) throw error;
    }
  }
  return generateVertex(request, text, references, deps);
}

/** Antigravity: one run, and one more when it brought nothing back. */
async function generateAgy(request: GenerateRequest, text: string, references: Buffer[], deps: GenerateDeps): Promise<Generated> {
  const prompt = buildPrompt(text, request.sheet, request.purpose);
  const refs = await Promise.all(references.map((reference) => sharp(reference, { limitInputPixels: 60_000_000 }).rotate().resize(1536, 1536, { fit: 'inside', withoutEnlargement: true }).png().toBuffer()));
  const run = deps.agyGenerate ?? ((agyRequest: AgyPictureRequest) => generateWithAgy(agyRequest));
  const agyRequest: AgyPictureRequest = { prompt, aspectRatio: request.aspectRatio ?? null, references: refs };
  // A busy image service ("server capacity", measured 2026-12-10) passes: wait and try again, up to three
  // runs, without resting Antigravity. Anything else gets one more run, then Antigravity rests a while.
  const passing = (error: unknown) => /capacity|overload|unavailable|temporar|try again|rate limit|quota|429|503/i.test(error instanceof Error ? error.message : String(error));
  const sleep = deps.sleep ?? defaultSleep;
  let image: Buffer | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3 && !image; attempt++) {
    try {
      image = await agySlot(() => run(agyRequest));
    } catch (error) {
      lastError = error;
      if (attempt === 1 && !passing(error)) break;
      if (attempt < 2 && passing(error)) await sleep(15_000 * (attempt + 1));
    }
  }
  if (!image) {
    if (!passing(lastError)) {
      agyRestUntil = (deps.now ?? Date.now)() + STATUS_TTL;
      status = null;
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
  return { image, service: 'agy', model: AGY_MODEL, label: SERVICE_LABEL.agy, prompt, date: new Date((deps.now ?? Date.now)()).toISOString() };
}

async function generateVertex(request: GenerateRequest, text: string, references: Buffer[], deps: GenerateDeps): Promise<Generated> {
  const env = deps.env ?? process.env;
  const model = modelOf(env);
  if (!/^[a-z0-9][a-z0-9.-]{0,80}$/i.test(model)) throw new Error('NARU_THEME_IMAGE_MODEL is not a model name');
  const { token, project } = await getCredentials(deps);
  const prompt = buildPrompt(text, request.sheet, request.purpose);

  const parts: Record<string, unknown>[] = [];
  for (const reference of references) {
    const png = await sharp(reference, { limitInputPixels: 60_000_000 }).rotate().resize(1536, 1536, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    parts.push({ inlineData: { mimeType: 'image/png', data: png.toString('base64') } });
  }
  parts.push({ text: prompt });
  const generationConfig: Record<string, unknown> = { responseModalities: ['IMAGE'] };
  const imageSize = sizeOf(env, request);
  const imageConfig = { ...(request.aspectRatio ? { aspectRatio: request.aspectRatio } : {}), ...(imageSize ? { imageSize } : {}) };
  if (Object.keys(imageConfig).length) generationConfig.imageConfig = imageConfig;

  const url = `https://aiplatform.googleapis.com/v1beta1/projects/${encodeURIComponent(project)}/locations/global/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const call = () => slot(async () => {
    try {
      return await fetchImpl(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig }),
        signal: AbortSignal.timeout(180_000),
      });
    } catch (error) {
      throw new Error(`the picture service could not be reached (${error instanceof Error ? error.name : 'error'})`);
    }
  });
  let response = await call();
  for (const wait of RETRY_WAITS) {
    if (response.status !== 429 && response.status !== 503) break;
    await response.body?.cancel().catch(() => undefined);
    await sleep(wait);
    response = await call();
  }
  const body = await response.json().catch(() => null) as {
    error?: { message?: string; status?: string };
    candidates?: { finishReason?: string; content?: { parts?: { text?: string; inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } }[] } }[];
    promptFeedback?: { blockReason?: string };
  } | null;
  if (!response.ok) {
    if (response.status === 401) credentials = null;
    const message = (body?.error?.message ?? '').replaceAll(token, '[token]').slice(0, 300);
    throw new Error(`the picture service answered ${response.status}${body?.error?.status ? ` ${body.error.status}` : ''}${message ? `: ${message}` : ''}`);
  }
  const candidate = body?.candidates?.[0];
  const picture = candidate?.content?.parts?.map((part) => part.inlineData?.data ?? part.inline_data?.data).find(Boolean);
  if (!picture) {
    const reason = body?.promptFeedback?.blockReason ?? candidate?.finishReason ?? 'no picture in the answer';
    const said = candidate?.content?.parts?.map((part) => part.text).filter(Boolean).join(' ').slice(0, 200);
    throw new Error(`the picture service returned no picture (${reason})${said ? `: ${said}` : ''}`);
  }
  let image: Buffer;
  try {
    image = await sharp(Buffer.from(picture, 'base64'), { limitInputPixels: 60_000_000 }).png().toBuffer();
  } catch {
    throw new Error('the picture service returned something that is not a picture');
  }
  return { image, service: 'vertex', model, label: SERVICE_LABEL.vertex, prompt, date: new Date((deps.now ?? Date.now)()).toISOString() };
}

/**
 * Cuts a 2×2 sheet into four pictures. The gutters are found where the fewest
 * pixels differ from the sheet's background (near the middle), so cells that are
 * not exactly quarters still come apart; each cell is trimmed to its content with
 * a small margin.
 */
export async function splitSheet(image: Buffer): Promise<Buffer[]> {
  const { data, info } = await sharp(image, { limitInputPixels: 60_000_000 }).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width, h = info.height, c = info.channels;
  const at = (x: number, y: number) => (y * w + x) * c;
  const corners = [[1, 1], [w - 2, 1], [1, h - 2], [w - 2, h - 2]].map(([x, y]) => at(x, y));
  const bg = [0, 1, 2].map((k) => corners.map((i) => data[i + k]).sort((a, b) => a - b)[1]);
  const busy = (x: number, y: number) => {
    const i = at(x, y);
    return Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2])) > 28;
  };
  /** The quietest line between 30 % and 70 % of `length`, preferring the middle. */
  const gutter = (length: number, count: (t: number) => number) => {
    let best = Math.round(length / 2), bestScore = Infinity;
    for (let t = Math.round(length * 0.3); t <= Math.round(length * 0.7); t++) {
      const score = count(t) + Math.abs(t - length / 2) / length;
      if (score < bestScore) { bestScore = score; best = t; }
    }
    return best;
  };
  const splitX = gutter(w, (x) => { let n = 0; for (let y = 0; y < h; y += 2) if (busy(x, y)) n++; return n; });
  const halves: [number, number][] = [[0, splitX], [splitX, w]];
  const cells: { left: number; top: number; width: number; height: number }[] = [];
  for (const [x0, x1] of halves) {
    const splitY = gutter(h, (y) => { let n = 0; for (let x = x0; x < x1; x += 2) if (busy(x, y)) n++; return n; });
    cells.push({ left: x0, top: 0, width: x1 - x0, height: splitY }, { left: x0, top: splitY, width: x1 - x0, height: h - splitY });
  }
  // Reading order: top-left, top-right, bottom-left, bottom-right.
  const ordered = [cells[0], cells[2], cells[1], cells[3]];
  return Promise.all(ordered.map(async (cell) => {
    let x0 = cell.left + cell.width, y0 = cell.top + cell.height, x1 = -1, y1 = -1;
    for (let y = cell.top; y < cell.top + cell.height; y++) for (let x = cell.left; x < cell.left + cell.width; x++) {
      if (busy(x, y)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    let box = cell;
    if (x1 >= 0) {
      const margin = Math.round(Math.max(x1 - x0, y1 - y0) * 0.06);
      const left = Math.max(cell.left, x0 - margin), top = Math.max(cell.top, y0 - margin);
      box = { left, top, width: Math.min(cell.left + cell.width, x1 + 1 + margin) - left, height: Math.min(cell.top + cell.height, y1 + 1 + margin) - top };
    }
    return sharp(image).rotate().extract(box).png().toBuffer();
  }));
}

/**
 * D3 (deck-universal §5.4): extracts an 8:1 panoramic deck strip from a 21:9 image
 * using a fixed vertical center crop and saves it as 1600x200 WebP (no .jpg in packs).
 */
export async function cropDeckStrip(image: Buffer): Promise<Buffer> {
  const meta = await sharp(image, { limitInputPixels: 60_000_000 }).rotate().metadata();
  const w = meta.width ?? 1600;
  const h = meta.height ?? 686;
  const targetH = Math.max(1, Math.min(h, Math.round(w / 8)));
  const top = Math.max(0, Math.floor((h - targetH) / 2));
  return sharp(image, { limitInputPixels: 60_000_000 })
    .rotate()
    .extract({ left: 0, top, width: w, height: targetH })
    .resize(1600, 200, { fit: 'cover', position: 'centre' })
    .webp({ quality: 86 })
    .toBuffer();
}

/**
 * D3 (deck-universal §5.4): splits a filled-background 2x2 tile sheet into four 512x512 WebP
 * key tiles using fixed quadrant geometry + 3% inner safety inset (never runs background removal
 * or blank-gutter trimming, which would destroy filled-background tiles).
 */
export async function splitDeckTiles(image: Buffer): Promise<Buffer[]> {
  const meta = await sharp(image, { limitInputPixels: 60_000_000 }).rotate().metadata();
  const w = meta.width ?? 1024;
  const h = meta.height ?? 1024;
  const halfW = Math.floor(w / 2);
  const halfH = Math.floor(h / 2);
  const insetX = Math.max(0, Math.round(halfW * 0.03));
  const insetY = Math.max(0, Math.round(halfH * 0.03));
  const quadrants = [
    { left: insetX, top: insetY, width: Math.max(1, halfW - insetX * 2), height: Math.max(1, halfH - insetY * 2) },
    { left: halfW + insetX, top: insetY, width: Math.max(1, w - halfW - insetX * 2), height: Math.max(1, halfH - insetY * 2) },
    { left: insetX, top: halfH + insetY, width: Math.max(1, halfW - insetX * 2), height: Math.max(1, h - halfH - insetY * 2) },
    { left: halfW + insetX, top: halfH + insetY, width: Math.max(1, w - halfW - insetX * 2), height: Math.max(1, h - halfH - insetY * 2) },
  ];
  return Promise.all(
    quadrants.map((box) =>
      sharp(image, { limitInputPixels: 60_000_000 })
        .rotate()
        .extract(box)
        .resize(512, 512, { fit: 'cover', position: 'centre' })
        .webp({ quality: 86 })
        .toBuffer(),
    ),
  );
}
