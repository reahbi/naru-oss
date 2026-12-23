/**
 * naru (docs/specs/theming.md §3, P3): theme drafts — what the theme board edits.
 *
 * A draft lives on the hub in `<themes>/.drafts/<id>/`:
 *   draft.json     materials (concept text, photo), five slots of options, picks, pins, notes
 *   assets/        pictures made for it (processed by theme.images.ts), each with a .json note
 *   pack/<packId>/ the pack composed from the current picks (what the preview wears)
 *
 * The board picks options without calling an AI; the AI (the draft's own chat)
 * adds options through the theme tools. Every option is checked when it is added,
 * so any combination of picks makes a valid pack (§3.2 "적용은 실패하지 않는다").
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';

import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { BUILTIN_THEMES } from '../../../shared/builtinThemes.js';
import type { BuiltinLook, PackWords, Scenes, WordLanguage } from '../../../shared/themeSlots.js';
import { BUILTIN_LOOKS, SCENE_NAMES, isSceneValue } from '../../../shared/themeSlots.js';
import { computeThemeColors, contrast, fromHsl, isHex, toHsl } from './theme.colors.js';
import type { ThemeSeed } from './theme.colors.js';
import { isShippedPackId } from '../../../shared/shippedThemes.js';
import { THEME_ID, packFolder, readPack, readPackRaw, shippedPacks, themesDir, validatePack } from './theme.packs.js';
import { findFont } from '../../../shared/fontCatalog.js';
import type { ThemePack } from './theme.packs.js';

export const SLOTS = ['concept', 'landscape', 'chat', 'character', 'runner', 'icon', 'words'] as const;
export type Slot = (typeof SLOTS)[number];
export const SLOT_NAMES_KO: Record<Slot, string> = { concept: '컨셉', landscape: '첫 화면 그림', chat: '대화 배경', character: '캐릭터', runner: '토큰 러너', icon: '앱 아이콘', words: '말투' };

export type ConceptValue = { base: BuiltinLook; seed: ThemeSeed; scenes: Partial<Scenes>; fonts?: { heading?: string; brush?: string; body?: string }; colors?: 'base' };
export type LandscapeValue = { kind: 'none' } | { kind: 'base' } | { kind: 'asset'; assetId: string; mode: 'mask' | 'photo'; anchor?: string };
export type CharacterValue = { kind: 'current' } | { kind: 'asset'; assetId: string; mode: 'mask' | 'colour'; boatAssetId?: string };
export type RunnerValue = { kind: 'none' } | { kind: 'asset'; assetId: string; frames: number; frameWidth: number; frameHeight: number; inkMask?: boolean };
export type IconValue = { mark: 'current' } | { mark: 'character' | 'asset'; assetId?: string; tile: 'background' | 'primary' | string };
export type WordsValue = { kind: 'current' } | { kind: 'own'; words: Partial<Record<WordLanguage, PackWords>> };
/** The chat's backdrop: the first-screen picture (as before), nothing, or its own picture. */
export type ChatValue = { kind: 'landscape' } | { kind: 'none' } | { kind: 'asset'; assetId: string };
export type SlotValue = ConceptValue | LandscapeValue | ChatValue | CharacterValue | RunnerValue | IconValue | WordsValue;

export type DraftOption = {
  id: string;
  name: string;
  /** One line under the name: why this one. */
  line?: string;
  value: SlotValue;
  source: 'server' | 'ai' | 'user';
  createdAt: string;
};

export type DraftSlot = { options: DraftOption[]; picked: string | null; pinned: boolean };

export type AssetNote = {
  id: string;
  file: string;
  small?: string;
  kind: 'photo' | 'landscape-photo' | 'landscape-mask' | 'chat-photo' | 'character' | 'boat' | 'mark' | 'runner-sheet' | 'deck-strip' | 'deck-tile';
  width: number;
  height: number;
  source: 'user' | 'found' | 'generated' | 'seal' | 'server';
  /** One colour (a seal, an ink mark): painted at icon time in whatever reads on its tile. */
  mono?: boolean;
  /** Runner strip metadata (runner-sheet assets). */
  frames?: number;
  frameWidth?: number;
  frameHeight?: number;
  inkMask?: boolean;
  credit?: { by?: string | null; title?: string | null; license?: string | null; url?: string | null; service?: string | null; prompt?: string | null; date: string };
  check?: unknown;
};

export type DraftDeckConfig = {
  stripAssetId?: string | null;
  stripNightAssetId?: string | null;
  tileAssetIds?: string[] | null;
  idleBackground?: 'tiles' | 'mosaic' | 'solid';
  stripMode?: 'art' | 'count' | 'clock';
  keyCorners?: 'inherit' | 'square' | 'soft' | 'round';
  nightDark?: boolean;
};

/** The AIs that can run a board chat (theming §3.6; codex-parity G9): anything else is Claude. */
export type MakerProvider = 'claude' | 'gemini' | 'codex';
export function makerProvider(value: unknown): MakerProvider {
  return value === 'gemini' || value === 'codex' ? value : 'claude';
}

export type Draft = {
  id: string;
  name: { ko: string; en: string };
  /** The pack this draft becomes (or edits). */
  packId: string;
  basedOn: string | null;
  createdAt: string;
  updatedAt: string;
  /** photoForPictures: the board's switch beside the photo — may the photo go to the picture service as a reference (theme-pictures §3-3). Absent = yes. */
  materials: { concept: string; photo: string | null; photoForPictures?: boolean };
  model: string | null;
  /** Which AI the board chat runs on (the model is that provider's). */
  provider?: MakerProvider;
  /** Whose look theme_apply changes when the tool runs without a user (the Gemini path). */
  userId?: number | null;
  slots: Record<Slot, DraftSlot>;
  /** "보드에서 <칸>: <안>" picks made since the last chat message, folded into the next one (§3.4). */
  notes: string[];
  chatSessionId: string | null;
  /** Fonts picked on the board (2026-12-01): over the concept's, '' = the base look's. */
  fonts?: { body?: string; heading?: string; brush?: string };
  /** The built-in look a copy was made from ("내 수묵"), for the board's title. */
  from?: BuiltinLook | null;
  /** The theme in use when a new one was started (2026-12-02): its pieces came in as "쓰던 테마의 …". */
  startedFrom?: { id: string; name: { ko: string; en: string } } | null;
  /** The provider the chat was started on; another one starts a new chat (it reads the board first). */
  chatProvider?: MakerProvider;
  /**
   * Put on as a pack and kept as that pack's board (2026-12-02, the user: what was made while
   * creating it — the photo, the other options — should still be there when editing it later).
   * Not listed as a draft; [고치기] on the pack reopens it.
   */
  applied?: { packId: string; at: string } | null;
  /** When [고치기] last reopened the kept board (the create route then starts no AI turn). */
  reopened?: string | null;
  /** Optional custom deck assets & preferences (deck-universal §5.2, §5.4). */
  deck?: DraftDeckConfig | null;
};

const DRAFT_ID = /^d[0-9a-f]{10}$/;
const ASSET_ID = /^a[0-9a-f]{10}$/;
const OPTION_ID = /^o[0-9a-f]{8}$/;
const UNDO_LIMIT = 30;

export const draftsDir = (dir = themesDir()) => path.join(dir, '.drafts');
const draftFolder = (id: string, dir?: string) => {
  if (!DRAFT_ID.test(id)) throw Object.assign(new Error('bad draft id'), { statusCode: 404 });
  return path.join(draftsDir(dir), id);
};
const now = () => new Date().toISOString();
const hex = (bytes: number) => crypto.randomBytes(bytes).toString('hex');

function writeJsonAtomic(file: string, value: unknown) {
  const temp = `${file}.${hex(3)}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2));
  fs.renameSync(temp, file);
}

const pickName = (name: { ko: string; en: string }, lang: string) => (lang === 'ko' ? name.ko : name.en || name.ko);

export function defaultOptionFor(slot: 'landscape' | 'character' | 'icon' | 'words', lang = resolveOwnerLanguage()): { name: string; line: string } {
  const map = {
    landscape: ['theme.defaultLandscape', 'theme.defaultLandscapeLine'],
    character: ['theme.defaultCharacter', 'theme.defaultCharacterLine'],
    icon: ['theme.defaultIcon', 'theme.defaultIconLine'],
    words: ['theme.defaultWords', 'theme.defaultWordsLine'],
  } as const;
  const [nameKey, lineKey] = map[slot];
  return { name: tr(lang, nameKey), line: tr(lang, lineKey) };
}

export function readDraft(id: string, dir?: string): Draft {
  const file = path.join(draftFolder(id, dir), 'draft.json');
  try {
    const draft = JSON.parse(fs.readFileSync(file, 'utf8')) as Draft;
    const lang = resolveOwnerLanguage();
    // A board opened before the chat backdrop slot (2026-12-01) gets it, as it is now.
    if (!draft.slots.chat) {
      const option = { id: `o${hex(4)}`, name: tr(lang, 'theme.defaultChatLandscape'), line: tr(lang, 'theme.defaultChatLandscapeLine'), value: { kind: 'landscape' as const }, source: 'server' as const, createdAt: now() };
      draft.slots.chat = { options: [option, { id: `o${hex(4)}`, name: tr(lang, 'theme.defaultChatNone'), line: tr(lang, 'theme.defaultChatNoneLine'), value: { kind: 'none' }, source: 'server', createdAt: now() }], picked: option.id, pinned: false };
    }
    if (!draft.slots.runner) {
      const noneOpt = { id: `o${hex(4)}`, name: tr(lang, 'theme.defaultRunnerNone'), line: tr(lang, 'theme.defaultRunnerNoneLine'), value: { kind: 'none' as const }, source: 'server' as const, createdAt: now() };
      draft.slots.runner = { options: [noneOpt], picked: noneOpt.id, pinned: false };
    }
    renameDefaults(draft, lang);
    return draft;
  } catch {
    throw Object.assign(new Error('no such draft'), { statusCode: 404 });
  }
}

/**
 * What the board calls the base look's own pieces (2026-12-02: "지금 그대로" ("as it is now") showed
 * 수묵's 선비 while a cat theme was on — it is the default, not what is on now). Boards made
 * before keep their stored names, so they are renamed on read.
 */
export const DEFAULT_OPTION = {
  get landscape() { return defaultOptionFor('landscape'); },
  get character() { return defaultOptionFor('character'); },
  get icon() { return defaultOptionFor('icon'); },
  get words() { return defaultOptionFor('words'); },
};

function renameDefaults(draft: Draft, lang = resolveOwnerLanguage()) {
  const old = (option: DraftOption) => option.name === '지금 그대로' && option.source === 'server';
  for (const option of draft.slots.landscape.options) if (old(option) && (option.value as LandscapeValue).kind === 'base') Object.assign(option, defaultOptionFor('landscape', lang));
  for (const option of draft.slots.character.options) if (old(option) && (option.value as CharacterValue).kind === 'current') Object.assign(option, defaultOptionFor('character', lang));
  for (const option of draft.slots.icon.options) if (old(option) && (option.value as IconValue).mark === 'current') Object.assign(option, defaultOptionFor('icon', lang));
  for (const option of draft.slots.words.options) if (old(option) && (option.value as WordsValue).kind === 'current') Object.assign(option, defaultOptionFor('words', lang));
  for (const option of draft.slots.concept.options) if (old(option) && draft.basedOn) Object.assign(option, { name: tr(lang, 'theme.keepTheme'), line: tr(lang, 'theme.keepThemeLine') });
}

/** A pack's Korean and English name for the board and lists ("냥코딩 고치는 중", not the pack id). */
export function packName(id: string | null | undefined, dir?: string): { ko: string; en: string } | null {
  if (!id) return null;
  try { return readPack(id, dir).name; } catch { return null; }
}

/** Saves the draft; `undoable` keeps the previous picks for the board's undo. */
export function saveDraft(draft: Draft, { dir, undoable = false }: { dir?: string; undoable?: boolean } = {}) {
  const folder = draftFolder(draft.id, dir);
  fs.mkdirSync(folder, { recursive: true });
  if (undoable) {
    const undoFile = path.join(folder, 'undo.json');
    let stack: Draft[] = [];
    try { stack = JSON.parse(fs.readFileSync(undoFile, 'utf8')) as Draft[]; } catch { /* first */ }
    try { stack.push(JSON.parse(fs.readFileSync(path.join(folder, 'draft.json'), 'utf8')) as Draft); } catch { /* new */ }
    writeJsonAtomic(undoFile, stack.slice(-UNDO_LIMIT));
  }
  draft.updatedAt = now();
  writeJsonAtomic(path.join(folder, 'draft.json'), draft);
  composeDraftPack(draft, dir);
}

/** The board's undo: the draft as it was before the last change. False when there is none. */
export function undoDraft(id: string, dir?: string): Draft | null {
  const folder = draftFolder(id, dir);
  const undoFile = path.join(folder, 'undo.json');
  let stack: Draft[] = [];
  try { stack = JSON.parse(fs.readFileSync(undoFile, 'utf8')) as Draft[]; } catch { return null; }
  const previous = stack.pop();
  if (!previous) return null;
  writeJsonAtomic(undoFile, stack);
  const current = readDraft(id, dir);
  // The chat link and notes are not part of what undo restores.
  const restored: Draft = { ...previous, chatSessionId: current.chatSessionId, notes: current.notes, model: current.model };
  saveDraft(restored, { dir });
  return restored;
}

export function listDrafts(dir?: string): { id: string; name: { ko: string; en: string }; packId: string; basedOn: string | null; basedOnName: { ko: string; en: string } | null; from: BuiltinLook | null; filledSlots: number; totalSlots: number; photoFile: string | null; updatedAt: string }[] {
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(draftsDir(dir), { withFileTypes: true }); } catch { return []; }
  const drafts = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !DRAFT_ID.test(entry.name)) continue;
    try {
      const draft = readDraft(entry.name, dir);
      if (draft.applied) continue;
      const filledSlots = SLOTS.filter((slot) => draft.slots[slot].options.length > 0).length;
      let photoFile: string | null = null;
      if (draft.materials.photo) {
        try { photoFile = readAsset(draft.id, draft.materials.photo, dir).file; } catch { /* gone */ }
      }
      drafts.push({ id: draft.id, name: draft.name, packId: draft.packId, basedOn: draft.basedOn, basedOnName: packName(draft.basedOn, dir), from: draft.from ?? null, filledSlots, totalSlots: SLOTS.length, photoFile, updatedAt: draft.updatedAt });
    } catch { /* half-written: skip */ }
  }
  return drafts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function deleteDraft(id: string, dir?: string) {
  fs.rmSync(draftFolder(id, dir), { recursive: true, force: true });
}

/** Removes any applied kept board(s) attached to a deleted custom pack. */
export function deleteKeptBoardsForPack(packId: string, dir?: string): void {
  for (const seen = new Set<string>(); ;) {
    const board = keptBoard(packId, dir);
    if (!board || seen.has(board.id)) break;
    seen.add(board.id);
    deleteDraft(board.id, dir);
  }
}

// ── assets ────────────────────────────────────────────────────────────────

export function assetPath(draftId: string, file: string, dir?: string): string {
  if (!/^[a-z0-9][a-z0-9._-]{0,80}$/.test(file)) throw Object.assign(new Error('bad asset file'), { statusCode: 404 });
  return path.join(draftFolder(draftId, dir), 'assets', file);
}

export function readAsset(draftId: string, assetId: string, dir?: string): AssetNote {
  if (!ASSET_ID.test(assetId)) throw Object.assign(new Error('bad asset id'), { statusCode: 404 });
  try {
    return JSON.parse(fs.readFileSync(assetPath(draftId, `${assetId}.json`, dir), 'utf8')) as AssetNote;
  } catch {
    throw Object.assign(new Error(`no asset ${assetId}`), { statusCode: 404 });
  }
}

/** Stores processed picture bytes as a new asset of the draft. */
export async function storeAsset(
  draftId: string,
  input: {
    kind: AssetNote['kind'];
    file: Buffer;
    small?: Buffer;
    source: AssetNote['source'];
    credit?: AssetNote['credit'];
    check?: unknown;
    mono?: boolean;
    frames?: number;
    frameWidth?: number;
    frameHeight?: number;
    inkMask?: boolean;
  },
  dir?: string,
): Promise<AssetNote> {
  const id = `a${hex(5)}`;
  const folder = path.join(draftFolder(draftId, dir), 'assets');
  fs.mkdirSync(folder, { recursive: true });
  const meta = await sharp(input.file).metadata();
  const ext = meta.format === 'webp' ? 'webp' : 'png';
  const note: AssetNote = {
    id, file: `${id}.${ext}`, kind: input.kind, width: meta.width ?? 0, height: meta.height ?? 0, source: input.source,
    ...(input.credit ? { credit: input.credit } : {}), ...(input.check !== undefined ? { check: input.check } : {}),
    ...(input.mono ? { mono: true } : {}),
    ...(typeof input.frames === 'number' ? { frames: input.frames } : {}),
    ...(typeof input.frameWidth === 'number' ? { frameWidth: input.frameWidth } : {}),
    ...(typeof input.frameHeight === 'number' ? { frameHeight: input.frameHeight } : {}),
    ...(input.inkMask ? { inkMask: true } : {}),
  };
  fs.writeFileSync(path.join(folder, note.file), input.file);
  if (input.small) {
    note.small = `${id}-small.png`;
    fs.writeFileSync(path.join(folder, note.small), input.small);
  }
  writeJsonAtomic(path.join(folder, `${id}.json`), note);
  return note;
}

// ── options ───────────────────────────────────────────────────────────────

/**
 * Words the AI wrote, taken line by line (docs/specs/theme-pictures.md §4-E, 2026-12-10): a key or
 * a verse that breaks a limit is left out and named in `dropped`, the rest is kept, so one long
 * English line no longer throws away a whole option (the 2026-12-02 board lost all three).
 * Only a language left with nothing, or nothing at all, is refused.
 */
export function takeWords(raw: unknown, dropped: string[]): ThemePack['words'] {
  const check = (words: unknown) => validatePack({ id: 'words-check', name: { ko: 'x', en: 'x' }, base: 'sumuk', seed: BUILTIN_THEMES.sumuk.seed, words }).words;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return check(raw ?? {});
  const out: Record<string, PackWords> = {};
  for (const [language, entries] of Object.entries(raw as Record<string, unknown>)) {
    try {
      check({ [language]: entries && typeof entries === 'object' && !Array.isArray(entries) ? {} : entries });
    } catch (error) { dropped.push((error as Error).message); continue; }
    const kept: PackWords = {};
    for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
      if (key === 'verses' && Array.isArray(value)) {
        const verses: [string, string][] = [];
        value.forEach((verse, index) => {
          if (verses.length >= 6) { dropped.push(`words.${language}.verses[${index}]: at most 6 verses`); return; }
          try {
            const one = check({ [language]: { verses: [verse] } })[language as WordLanguage]?.verses?.[0];
            if (one) verses.push(one);
          } catch (error) { dropped.push((error as Error).message.replace('verses[0]', `verses[${index}]`)); }
        });
        if (verses.length) kept.verses = verses;
        continue;
      }
      try {
        Object.assign(kept, check({ [language]: { [key]: value } })[language as WordLanguage]);
      } catch (error) { dropped.push((error as Error).message); }
    }
    if (Object.keys(kept).length) out[language] = kept;
    else dropped.push(`words.${language}: nothing was left`);
  }
  if (!Object.keys(out).length) throw new Error(`no words were usable (${dropped.slice(0, 3).join('; ')})`);
  return check(out);
}

function checkValue(draft: Draft, slot: Slot, value: unknown, dir?: string, dropped: string[] | null = null): SlotValue {
  const v = value as Record<string, unknown>;
  if (!v || typeof v !== 'object') throw new Error(`${slot}: value must be an object`);
  const asset = (id: unknown, kinds: AssetNote['kind'][]) => {
    if (typeof id !== 'string') throw new Error(`${slot}: assetId missing`);
    const note = readAsset(draft.id, id, dir);
    if (!kinds.includes(note.kind)) throw new Error(`${slot}: asset ${id} is a ${note.kind}, not ${kinds.join(' or ')}`);
    return note;
  };
  switch (slot) {
    case 'concept': {
      const base = v.base as BuiltinLook;
      if (!(BUILTIN_LOOKS as readonly string[]).includes(base)) throw new Error('concept: base must be sumuk, warm or classic');
      // validatePack checks the seed, scenes and fonts the same way a pack is checked.
      const pack = validatePack({ id: 'concept-check', name: { ko: 'x', en: 'x' }, base, seed: v.seed, scenes: v.scenes ?? {}, ...(v.fonts ? { fonts: v.fonts } : {}), ...(v.colors === 'base' ? { colors: 'base' } : {}) });
      return { base, seed: pack.seed, scenes: pack.scenes, ...(Object.keys(pack.fonts).length ? { fonts: pack.fonts } : {}), ...(pack.colors ? { colors: pack.colors } : {}) };
    }
    case 'landscape': {
      if (v.kind === 'none' || v.kind === 'base') return { kind: v.kind };
      const note = asset(v.assetId, ['landscape-photo', 'landscape-mask']);
      return { kind: 'asset', assetId: note.id, mode: note.kind === 'landscape-mask' ? 'mask' : 'photo', ...(typeof v.anchor === 'string' ? { anchor: v.anchor } : {}) };
    }
    case 'chat': {
      if (v.kind === 'landscape' || v.kind === 'none') return { kind: v.kind };
      return { kind: 'asset', assetId: asset(v.assetId, ['chat-photo', 'landscape-photo', 'photo']).id };
    }
    case 'character': {
      if (v.kind === 'current') return { kind: 'current' };
      const note = asset(v.assetId, ['character']);
      const mode = v.mode === 'mask' ? 'mask' : 'colour';
      const boat = v.boatAssetId ? asset(v.boatAssetId, ['boat']).id : undefined;
      return { kind: 'asset', assetId: note.id, mode, ...(boat ? { boatAssetId: boat } : {}) };
    }
    case 'runner': {
      if (v.kind === 'none') return { kind: 'none' };
      const note = asset(v.assetId, ['runner-sheet']);
      const frames = Math.round(Number(v.frames ?? note.frames ?? 6));
      const frameWidth = Math.round(Number(v.frameWidth ?? note.frameWidth ?? 180));
      const frameHeight = Math.round(Number(v.frameHeight ?? note.frameHeight ?? 132));
      if (!Number.isInteger(frames) || frames < 1 || frames > 32) throw new Error('runner: frames must be 1-32');
      if (!Number.isInteger(frameWidth) || frameWidth < 16 || frameWidth > 1024) throw new Error('runner: frameWidth must be 16-1024');
      if (!Number.isInteger(frameHeight) || frameHeight < 16 || frameHeight > 1024) throw new Error('runner: frameHeight must be 16-1024');
      const inkMask = v.inkMask === true || note.inkMask === true;
      return { kind: 'asset', assetId: note.id, frames, frameWidth, frameHeight, ...(inkMask ? { inkMask: true } : {}) };
    }
    case 'icon': {
      if (v.mark === 'current') return { mark: 'current' };
      const tile = typeof v.tile === 'string' && (v.tile === 'background' || v.tile === 'primary' || isHex(v.tile)) ? v.tile : 'background';
      if (v.mark === 'character') return { mark: 'character', tile };
      const note = asset(v.assetId, ['mark', 'character']);
      return { mark: 'asset', assetId: note.id, tile };
    }
    case 'words': {
      if (v.kind === 'current') return { kind: 'current' };
      // The AI's words are taken line by line (`dropped` given); words the user typed are checked whole, so nothing they wrote vanishes quietly.
      if (dropped) return { kind: 'own', words: takeWords(v.words ?? {}, dropped) };
      return { kind: 'own', words: validatePack({ id: 'words-check', name: { ko: 'x', en: 'x' }, base: 'sumuk', seed: BUILTIN_THEMES.sumuk.seed, words: v.words ?? {} }).words };
    }
    default:
      throw new Error(`unknown slot ${String(slot)}`);
  }
}

/** Adds an option to a slot (checked now, so it always composes). `select` only takes on an unpinned slot. */
export function addOption(
  id: string,
  slot: Slot,
  input: { name: string; line?: string; value: unknown; source?: DraftOption['source']; select?: boolean; undoable?: boolean },
  dir?: string,
): { draft: Draft; option: DraftOption; dropped: string[] } {
  if (!SLOTS.includes(slot)) throw new Error(`unknown slot "${slot}"`);
  const draft = readDraft(id, dir);
  const name = String(input.name ?? '').trim().slice(0, 40);
  if (!name) throw new Error('an option needs a short name');
  const dropped: string[] = [];
  const option: DraftOption = {
    id: `o${hex(4)}`, name, ...(input.line ? { line: String(input.line).slice(0, 120) } : {}),
    value: checkValue(draft, slot, input.value, dir, (input.source ?? 'ai') === 'user' ? null : dropped), source: input.source ?? 'ai', createdAt: now(),
  };
  const target = draft.slots[slot];
  target.options.push(option);
  if (input.select && !target.pinned) target.picked = option.id;
  if (!target.picked) target.picked = option.id;
  // A picture arriving on its own (theme_asset `add`) is not an undo step: undoing the user's last change must not take it away.
  saveDraft(draft, { dir, undoable: input.undoable ?? true });
  return { draft, option, dropped };
}

/** The board picked an option: it goes on at once, the slot pins itself, and the chat gets a note. */
export function pickOption(id: string, slot: Slot, optionId: string, { by = 'user' }: { by?: 'user' | 'ai' } = {}, dir?: string): Draft {
  if (!OPTION_ID.test(optionId)) throw new Error('bad option id');
  const draft = readDraft(id, dir);
  const target = draft.slots[slot];
  const option = target?.options.find((entry) => entry.id === optionId);
  if (!option) throw Object.assign(new Error('no such option'), { statusCode: 404 });
  if (by === 'ai' && target.pinned) throw new Error(`${slot} is pinned by the user`);
  target.picked = optionId;
  if (by === 'user') {
    target.pinned = true;
    draft.notes = [...draft.notes.filter((note) => !note.startsWith(`보드에서 ${SLOT_NAMES_KO[slot]}:`)), `보드에서 ${SLOT_NAMES_KO[slot]}: ${option.name}`];
  }
  saveDraft(draft, { dir, undoable: true });
  return draft;
}

export function setPinned(id: string, slot: Slot, pinned: boolean, dir?: string): Draft {
  const draft = readDraft(id, dir);
  draft.slots[slot].pinned = pinned;
  saveDraft(draft, { dir, undoable: true });
  return draft;
}

export function updateDraftInfo(id: string, input: { name?: { ko?: string; en?: string }; concept?: string; model?: string | null; provider?: string | null; fonts?: Record<string, unknown>; photoForPictures?: boolean }, dir?: string): Draft {
  const draft = readDraft(id, dir);
  if (typeof input.photoForPictures === 'boolean') draft.materials.photoForPictures = input.photoForPictures;
  if (input.name?.ko) draft.name.ko = input.name.ko.trim().slice(0, 40);
  if (input.name?.en) draft.name.en = input.name.en.trim().slice(0, 40);
  if (typeof input.concept === 'string') draft.materials.concept = input.concept.trim().slice(0, 600);
  if (input.model !== undefined) draft.model = input.model ? String(input.model).slice(0, 80) : null;
  if (input.provider !== undefined) draft.provider = makerProvider(input.provider);
  if (input.fonts && typeof input.fonts === 'object') {
    const next = { ...(draft.fonts ?? {}) } as Record<string, string>;
    for (const role of ['body', 'heading', 'brush'] as const) {
      if (!(role in input.fonts)) continue;
      const id = input.fonts[role];
      if (id === '' || id === null) { next[role] = ''; continue; }
      const font = findFont(id);
      if (!font || !font.roles.includes(role)) throw new Error(`${role}: not a ${role} font from naru's list`);
      next[role] = font.id;
    }
    draft.fonts = next;
  }
  saveDraft(draft, { dir, undoable: Boolean(input.name || input.concept !== undefined || input.fonts) });
  return draft;
}

export const pickedOption = (draft: Draft, slot: Slot) => draft.slots[slot].options.find((option) => option.id === draft.slots[slot].picked) ?? null;

/** True once at least one slot has an option (a fresh blank board starts with none). */
export const draftHasOptions = (draft: Draft) => SLOTS.some((slot) => draft.slots[slot].options.length > 0);

// ── composing the pack ────────────────────────────────────────────────────

const packFolderOf = (draft: Draft, dir?: string) => path.join(draftFolder(draft.id, dir), 'pack');

/** The pack the current picks make, written to the draft's pack folder; returns its id. */
export function composeDraftPack(draft: Draft, dir?: string): string {
  const concept = (pickedOption(draft, 'concept')?.value ?? { base: 'sumuk', seed: BUILTIN_THEMES.sumuk.seed, scenes: {} }) as ConceptValue;
  const landscape = (pickedOption(draft, 'landscape')?.value ?? { kind: 'none' }) as LandscapeValue;
  const chat = (pickedOption(draft, 'chat')?.value ?? { kind: 'landscape' }) as ChatValue;
  const character = (pickedOption(draft, 'character')?.value ?? { kind: 'current' }) as CharacterValue;
  const runnerOption = pickedOption(draft, 'runner');
  const runner = (runnerOption?.value ?? { kind: 'none' }) as RunnerValue;
  const icon = (pickedOption(draft, 'icon')?.value ?? { mark: 'current' }) as IconValue;
  const words = (pickedOption(draft, 'words')?.value ?? { kind: 'current' }) as WordsValue;

  const root = packFolderOf(draft, dir);
  const temp = path.join(draftFolder(draft.id, dir), `.pack-${hex(3)}`);
  const folder = path.join(temp, draft.packId);
  fs.mkdirSync(path.join(folder, 'art'), { recursive: true });
  fs.mkdirSync(path.join(folder, 'icon'), { recursive: true });
  const copy = (assetFile: string, to: string) => {
    fs.copyFileSync(assetPath(draft.id, assetFile, dir), path.join(folder, to));
    return to;
  };

  // Fonts: the concept's, then what was picked on the board ('' = the base look's).
  const fonts: Record<string, string> = { ...(concept.fonts ?? {}) };
  for (const [role, id] of Object.entries(draft.fonts ?? {})) { if (id) fonts[role] = id; else delete fonts[role]; }
  const raw: Record<string, unknown> = {
    id: draft.packId, name: draft.name, base: concept.base, seed: concept.seed, scenes: concept.scenes,
    ...(Object.keys(fonts).length ? { fonts } : {}),
    ...(concept.colors === 'base' ? { colors: 'base' } : {}),
  };
  const art: Record<string, unknown> = {};
  const credits: unknown[] = [];
  const credit = (note: AssetNote, file: string) => {
    credits.push({ file, source: note.source, by: note.credit?.by ?? null, license: note.credit?.license ?? null, url: note.credit?.url ?? null,
      service: note.credit?.service ?? null, prompt: note.credit?.prompt ?? null, date: note.credit?.date ?? draft.createdAt.slice(0, 10) });
  };
  if (landscape.kind === 'asset') {
    // A picture picked for the first screen is shown: the landscape layout comes with it.
    raw.scenes = { ...(raw.scenes as object), firstScreen: 'landscape' };
    const note = readAsset(draft.id, landscape.assetId, dir);
    const file = copy(note.file, `art/landscape.${note.file.split('.').pop()}`);
    art.landscape = { file, mode: landscape.mode, ...(landscape.anchor ? { anchor: landscape.anchor } : {}) };
    credit(note, file);
  } else if (landscape.kind === 'base' && BUILTIN_THEMES[concept.base].art.landscape) {
    raw.scenes = { ...(raw.scenes as object), firstScreen: 'landscape' };
  } else if (landscape.kind === 'none') {
    // No picture: the first screen without one is the centred card (a landscape scene would show the base's art).
    raw.scenes = { ...(raw.scenes as object), firstScreen: 'centered' };
  }
  if (chat.kind === 'asset') {
    const note = readAsset(draft.id, chat.assetId, dir);
    const file = copy(note.file, `art/chat.${note.file.split('.').pop()}`);
    art.chat = { file };
    credit(note, file);
  } else if (chat.kind === 'none') {
    art.chat = { none: true };
  }
  if (character.kind === 'asset') {
    // A picked character is shown beside 나루: the brush wordmark comes with it (measured 2026-12-01: on a warm base it was hidden behind the logo tile).
    raw.scenes = { ...(raw.scenes as object), wordmark: 'brush' };
    const note = readAsset(draft.id, character.assetId, dir);
    const file = copy(note.file, 'art/character.png');
    raw.character = { file, mode: character.mode, ...(note.small ? { small: copy(note.small, 'art/character-small.png') } : {}) };
    credit(note, file);
    if (character.boatAssetId) {
      const boat = readAsset(draft.id, character.boatAssetId, dir);
      art.boat = { file: copy(boat.file, 'art/boat.png') };
    }
  }
  if (Object.keys(art).length) raw.art = art;
  if (icon.mark !== 'current') {
    if (icon.mark === 'asset' && icon.assetId) {
      const note = readAsset(draft.id, icon.assetId, dir);
      raw.icon = { mark: { file: copy(note.file, 'icon/mark.png'), ...(note.small ? { small: copy(note.small, 'icon/mark-small.png') } : {}), ...(note.mono ? { mono: true } : {}) }, tile: icon.tile };
    } else {
      raw.icon = { mark: 'character', tile: icon.tile };
    }
  }
  if (words.kind === 'own') raw.words = words.words;
  if (runnerOption && runner.kind === 'asset') {
    // Include ALL asset-backed runner options in the slot (up to 8, picked first) so
    // adding more runners on the board later builds a multi-style set in the theme pack.
    const assetOptions = draft.slots.runner.options.filter((opt) => (opt.value as RunnerValue).kind === 'asset');
    const ordered = [runnerOption, ...assetOptions.filter((opt) => opt.id !== runnerOption.id)].slice(0, 8);
    const variants: Record<string, unknown>[] = [];
    for (const opt of ordered) {
      const val = opt.value as Extract<RunnerValue, { kind: 'asset' }>;
      try {
        const note = readAsset(draft.id, val.assetId, dir);
        const ext = note.file.split('.').pop() || 'webp';
        const file = copy(note.file, `art/runner-${opt.id}.${ext}`);
        credit(note, file);
        const shortName = opt.name.trim().slice(0, 30) || 'Runner';
        variants.push({
          id: opt.id,
          label: { ko: shortName, en: shortName },
          run: { file, frames: val.frames, frameWidth: val.frameWidth, frameHeight: val.frameHeight },
          ...(val.inkMask ? { inkMask: true } : {}),
        });
      } catch { /* missing asset: skip */ }
    }
    if (variants.length) {
      raw.runner = { defaultVariant: runnerOption.id, variants };
    }
  }
  if (draft.deck) {
    const deckSection: Record<string, unknown> = {};
    if (draft.deck.stripAssetId) {
      const note = readAsset(draft.id, draft.deck.stripAssetId, dir);
      const file = copy(note.file, `art/deck-strip.${note.file.split('.').pop()}`);
      deckSection.stripArt = file;
      credit(note, file);
    }
    if (draft.deck.stripNightAssetId) {
      const note = readAsset(draft.id, draft.deck.stripNightAssetId, dir);
      const file = copy(note.file, `art/deck-strip-night.${note.file.split('.').pop()}`);
      deckSection.stripArtNight = file;
      credit(note, file);
    }
    if (Array.isArray(draft.deck.tileAssetIds) && draft.deck.tileAssetIds.length) {
      const tiles: string[] = [];
      draft.deck.tileAssetIds.slice(0, 4).forEach((assetId, idx) => {
        const note = readAsset(draft.id, assetId, dir);
        const file = copy(note.file, `art/deck-tile-${idx + 1}.${note.file.split('.').pop()}`);
        tiles.push(file);
        credit(note, file);
      });
      if (tiles.length) deckSection.idleTiles = tiles;
    }
    if (draft.deck.idleBackground) deckSection.idleBackground = draft.deck.idleBackground;
    if (draft.deck.stripMode) deckSection.stripMode = draft.deck.stripMode;
    if (draft.deck.keyCorners) deckSection.keyCorners = draft.deck.keyCorners;
    if (typeof draft.deck.nightDark === 'boolean') deckSection.nightDark = draft.deck.nightDark;
    if (Object.keys(deckSection).length) raw.deck = deckSection;
  }
  if (credits.length) raw.credits = credits;

  validatePack(raw, draft.packId);
  fs.writeFileSync(path.join(folder, 'theme.json'), JSON.stringify(raw, null, 2));
  const old = `${root}.old-${hex(3)}`;
  if (fs.existsSync(root)) fs.renameSync(root, old);
  fs.renameSync(temp, root);
  fs.rmSync(old, { recursive: true, force: true });
  return draft.packId;
}

/** The folder that holds the composed pack (as a themes folder of one), for the style and art answers. */
export const draftPackDir = (id: string, dir?: string) => path.join(draftFolder(id, dir), 'pack');

/** The board a pack was last put on from, kept for its [고치기] (null when there is none). */
export function keptBoard(packId: string, dir?: string): Draft | null {
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(draftsDir(dir), { withFileTypes: true }); } catch { return null; }
  let found: Draft | null = null;
  for (const entry of entries) {
    if (!entry.isDirectory() || !DRAFT_ID.test(entry.name)) continue;
    try {
      const draft = readDraft(entry.name, dir);
      if (draft.applied?.packId === packId && (!found || draft.applied.at > (found.applied?.at ?? ''))) found = draft;
    } catch { /* half-written: skip */ }
  }
  return found;
}

/**
 * [고치기] on a pack: its kept board, open again with everything made for it (photo, every
 * option, fonts, the AI chat) — when the pack is still what that board put on. A pack changed
 * since (another board applied over it, a copy from elsewhere) starts a fresh board instead.
 */
export function reopenKeptBoard(packId: string, dir = themesDir()): Draft | null {
  const draft = keptBoard(packId, dir);
  if (!draft) return null;
  const read = (file: string) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
  const put = read(path.join(dir, packId, 'theme.json'));
  const board = read(path.join(draftPackDir(draft.id, dir), packId, 'theme.json'));
  if (!put || put !== board) return null;
  draft.applied = null;
  draft.reopened = now();
  draft.basedOn = packId;
  draft.notes = [];
  saveDraft(draft, { dir });
  return draft;
}

/**
 * Puts the composed pack in the themes folder (replacing the pack it edits) and keeps the
 * draft as that pack's board (`applied`), for its [고치기]. Returns the pack id; the caller sets `uiStyle`.
 */
export function applyDraft(id: string, dir = themesDir()): string {
  const draft = readDraft(id, dir);
  // A new theme named on the board gets an id from its name (the one given at the start was a placeholder).
  if (!draft.basedOn && /^my-theme(-\d+)?$/.test(draft.packId) && draft.name.en && draft.name.en !== 'New theme') {
    const named = slugify(draft.name.en);
    if (named && named !== draft.packId) draft.packId = newPackId(draft.name.en, dir, draft.id);
  }
  const packId = composeDraftPack(draft, dir);
  const from = path.join(draftPackDir(id, dir), packId);
  readPack(packId, draftPackDir(id, dir));
  const target = path.join(dir, packId);
  const temp = path.join(dir, `.incoming-${packId}`);
  fs.rmSync(temp, { recursive: true, force: true });
  fs.cpSync(from, temp, { recursive: true });
  const old = path.join(dir, `.old-${packId}`);
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(target)) fs.renameSync(target, old);
  fs.renameSync(temp, target);
  fs.rmSync(old, { recursive: true, force: true });
  // One kept board per pack: an older one for the same pack goes.
  for (const gone = new Set<string>(); ;) {
    const older = keptBoard(packId, dir);
    if (!older || older.id === id || gone.has(older.id)) break;
    gone.add(older.id);
    deleteDraft(older.id, dir);
  }
  draft.applied = { packId, at: now() };
  draft.basedOn = packId;
  draft.from = null;
  draft.startedFrom = null;
  draft.notes = [];
  saveDraft(draft, { dir });
  return packId;
}

// ── a new draft and its first fill, with no AI (§3.3) ─────────────────────

type Rgb = [number, number, number];
const toHex = ([r, g, b]: Rgb) => `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
const lum = ([r, g, b]: Rgb) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const sat = ([r, g, b]: Rgb) => { const max = Math.max(r, g, b); const min = Math.min(r, g, b); return max === 0 ? 0 : (max - min) / max; };
const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** The photo's main colours: k-means on a 48×48 thumbnail, biggest first. */
export async function photoPalette(png: Buffer, k = 6): Promise<{ rgb: Rgb; share: number }[]> {
  const { data } = await sharp(png).resize(48, 48, { fit: 'cover' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixels: Rgb[] = [];
  for (let i = 0; i < data.length; i += 3) pixels.push([data[i], data[i + 1], data[i + 2]]);
  // Seeds spread over the brightness order, so the result does not depend on chance.
  const sorted = [...pixels].sort((a, b) => lum(a) - lum(b));
  let centers: Rgb[] = Array.from({ length: k }, (_, i) => sorted[Math.floor(((i + 0.5) / k) * sorted.length)]);
  let assign = new Array(pixels.length).fill(0);
  for (let round = 0; round < 12; round++) {
    assign = pixels.map((p) => {
      let best = 0; let bestD = Infinity;
      centers.forEach((c, j) => { const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2; if (d < bestD) { bestD = d; best = j; } });
      return best;
    });
    centers = centers.map((c, j) => {
      const members = pixels.filter((_, i) => assign[i] === j);
      if (!members.length) return c;
      return [0, 1, 2].map((ch) => members.reduce((s, m) => s + m[ch], 0) / members.length) as Rgb;
    });
  }
  const counts = centers.map((_, j) => assign.filter((a) => a === j).length);
  return centers.map((rgb, j) => ({ rgb, share: counts[j] / pixels.length })).filter((c) => c.share > 0).sort((a, b) => b.share - a.share);
}

/** Three concept seeds from a photo: close to it, calmer, deeper (§3.3). */
export function seedsFromPalette(palette: { rgb: Rgb; share: number }[], lang = resolveOwnerLanguage()): { name: string; line: string; value: ConceptValue }[] {
  const big = palette.slice(0, 4);
  const ground = big[0].rgb;
  const dark = lum(ground) < 0.45;
  const byContrast = [...palette].sort((a, b) => Math.abs(lum(b.rgb) - lum(ground)) - Math.abs(lum(a.rgb) - lum(ground)));
  const ink = byContrast[0].rgb;
  const vivid = [...palette].sort((a, b) => sat(b.rgb) * (0.4 + b.share) - sat(a.rgb) * (0.4 + a.share));
  const primary = vivid[0].rgb;
  const accent = (vivid.find((c) => c.rgb !== primary) ?? vivid[0]).rgb;
  const colourful = vivid[0] && sat(vivid[0].rgb) > 0.35;
  const base: BuiltinLook = colourful ? 'warm' : 'sumuk';
  const calm = (c: Rgb): Rgb => mixRgb(c, [lum(c) * 255, lum(c) * 255, lum(c) * 255], 0.45);
  const deep = (c: Rgb): Rgb => { const m = Math.max(...c, 1); return c.map((v) => Math.min(255, v * (255 / m) * 0.92)) as Rgb; };
  const seed = (g: Rgb, i: Rgb, p: Rgb, a: Rgb, first: 'light' | 'dark', corners: ThemeSeed['corners'], surface: ThemeSeed['surface']): ThemeSeed =>
    ({ ground: toHex(g), ink: toHex(i), primary: toHex(p), accent: toHex(a), first, corners, surface });
  const darkest = [...palette].sort((a, b) => lum(a.rgb) - lum(b.rgb))[0].rgb;
  return [
    { name: tr(lang, 'theme.seedPhotoClose'), line: tr(lang, 'theme.seedPhotoCloseLine'), value: { base, seed: seed(ground, ink, primary, accent, dark ? 'dark' : 'light', 'soft', 'paper'), scenes: { firstScreen: 'landscape' } } },
    { name: tr(lang, 'theme.seedPhotoCalm'), line: tr(lang, 'theme.seedPhotoCalmLine'), value: { base: 'sumuk', seed: seed(calm(ground), calm(ink), calm(primary), calm(accent), dark ? 'dark' : 'light', 'soft', 'paper'), scenes: { firstScreen: 'landscape' } } },
    { name: tr(lang, 'theme.seedPhotoDeep'), line: tr(lang, 'theme.seedPhotoDeepLine'), value: { base: 'warm', seed: seed(mixRgb(darkest, [0, 0, 0], 0.3), [236, 236, 240], deep(primary), deep(accent), 'dark', 'round', 'glass'), scenes: { firstScreen: 'landscape', tabs: 'pill' } } },
  ];
}

/** Without a photo, the built-in looks (and shipped dark pack) are the starting points. */
function seedsFromBuiltins(lang = resolveOwnerLanguage()): { name: string; line: string; value: ConceptValue }[] {
  const shipped = shippedPacks();
  const pick = (id: string) => shipped.find((pack) => pack.id === id);
  const fromPack = (pack: ThemePack | undefined, name: string, line: string) => pack ? [{ name, line, value: { base: pack.base, seed: pack.seed, scenes: pack.scenes } as ConceptValue }] : [];
  return [
    { name: tr(lang, 'theme.seedSumuk'), line: tr(lang, 'theme.seedSumukLine'), value: { base: 'sumuk', seed: { ...BUILTIN_THEMES.sumuk.seed }, scenes: {} } },
    ...fromPack(pick('deep-sea'), tr(lang, 'theme.seedDeepSea'), tr(lang, 'theme.seedDeepSeaLine')),
    { name: tr(lang, 'theme.seedWarm'), line: tr(lang, 'theme.seedWarmLine'), value: { base: 'warm', seed: { ...BUILTIN_THEMES.warm.seed }, scenes: {} } },
  ];
}

const slugify = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);

function newPackId(name: string, dir: string, except?: string): string {
  const base = slugify(name) || 'my-theme';
  const taken = (id: string) => (BUILTIN_LOOKS as readonly string[]).includes(id) || shippedPacks().some((pack) => pack.id === id) || fs.existsSync(path.join(dir, id))
    || listDrafts(dir).some((draft) => draft.packId === id && draft.id !== except);
  if (THEME_ID.test(base) && !taken(base)) return base;
  for (let n = 2; n < 100; n++) {
    const id = `${base}-${n}`.slice(0, 40);
    if (THEME_ID.test(id) && !taken(id)) return id;
  }
  return `theme-${hex(3)}`;
}

/**
 * A new draft from a photo and/or a concept line (at least one), filled at once
 * by the server alone: concept seeds, and in every other slot one option as it
 * is now (the board's AI adds the new ones). `photo` is a decoded PNG
 * (theme.images.ts readPicture); `extras` lets the caller add the photo it made
 * into a landscape — kept out of here so this file needs no picture tools.
 */
export async function createDraft(
  input: { concept?: string; photo?: Buffer | null; basedOn?: string | null; startFrom?: string | null; model?: string | null; provider?: string | null; userId?: number | null; name?: { ko: string; en: string } },
  extras: { landscapePhoto?: (photo: Buffer) => Promise<{ file: Buffer; check?: unknown }> } = {},
  dir = themesDir(),
): Promise<Draft> {
  const concept = (input.concept ?? '').trim().slice(0, 600);
  let based: ThemePack | null = null;
  // A built-in look (수묵 …) or bundled shipped pack (냥이 코딩 · 깊은 바다) is edited as a copy ("내 …"),
  // leaving the built-in original untouched.
  const from = input.basedOn && (BUILTIN_LOOKS as readonly string[]).includes(input.basedOn) ? input.basedOn as BuiltinLook : null;
  let shippedCopy: ThemePack | null = null;
  if (input.basedOn && !from) {
    if (isShippedPackId(input.basedOn) && !fs.existsSync(path.join(dir, input.basedOn, 'theme.json'))) {
      shippedCopy = readPack(input.basedOn, dir);
    } else {
      based = readPack(input.basedOn, dir);
      const kept = reopenKeptBoard(input.basedOn, dir);
      if (kept) return kept;
    }
  }
  // A new theme starts from the one in use (2026-12-02: not from 수묵's 선비): its pictures,
  // words and fonts come in as "쓰던 테마의 …", picked; the defaults stay beside them. Not saved over it.
  let started: ThemePack | null = null;
  if (!input.basedOn && input.startFrom && !(BUILTIN_LOOKS as readonly string[]).includes(input.startFrom)) {
    try { started = readPack(input.startFrom, dir); } catch { /* gone: start plain */ }
  }
  const lang = resolveOwnerLanguage();
  const own = based ?? shippedCopy ?? started;
  const ownWord = based
    ? tr(lang, 'theme.ownPrefixEditing')
    : shippedCopy
      ? tr(lang, 'theme.ownPrefixOrigin')
      : tr(lang, 'theme.ownPrefixCurrent');
  const ownDisplayName = own ? pickName(own.name, lang) : '';
  // Nothing at all is fine (2026-12-02): Settings opens an empty board and the photo and words go in there.
  const id = `d${hex(5)}`;
  const fromTheme = from ? BUILTIN_THEMES[from] : null;
  const name = input.name ?? (based ? based.name : shippedCopy ? { ko: `내 ${shippedCopy.name.ko}`, en: `My ${shippedCopy.name.en}` } : fromTheme ? { ko: `내 ${fromTheme.name.ko}`, en: `My ${fromTheme.name.en}` } : { ko: '새 테마', en: 'New theme' });
  const empty = (): DraftSlot => ({ options: [], picked: null, pinned: false });
  const draft: Draft = {
    id, name, packId: based ? based.id : newPackId(name.en === 'New theme' ? `my-theme` : name.en, dir), basedOn: based?.id ?? null, from,
    createdAt: now(), updatedAt: now(), materials: { concept, photo: null }, model: input.model ?? null,
    provider: makerProvider(input.provider), userId: input.userId ?? null,
    slots: { concept: empty(), landscape: empty(), chat: empty(), character: empty(), runner: empty(), icon: empty(), words: empty() }, notes: [], chatSessionId: null,
    ...(started ? { startedFrom: { id: started.id, name: started.name } } : shippedCopy ? { startedFrom: { id: shippedCopy.id, name: shippedCopy.name } } : {}),
  };
  fs.mkdirSync(path.join(draftFolder(id, dir), 'assets'), { recursive: true });
  const option = (value: SlotValue, name: string, line?: string): DraftOption => ({ id: `o${hex(4)}`, name, ...(line ? { line } : {}), value, source: 'server', createdAt: now() });

  // Fresh new themes start empty — no pre-filled sumuk/builtin cards until the user adds a photo,
  // picks by hand, or fills with AI. Editing or copying an existing/built-in theme keeps its pieces.
  const fresh = !own && !fromTheme;

  // Concept: the pack being edited first, then the photo's colours (or built-ins only when editing a look).
  if (own) {
    draft.slots.concept.options.push(option({ base: own.base, seed: own.seed, scenes: own.scenes, ...(Object.keys(own.fonts).length ? { fonts: own.fonts } : {}), ...(own.colors ? { colors: own.colors } : {}) },
      based ? tr(lang, 'theme.keepTheme') : tr(lang, 'theme.keepCurrentTheme'),
      based ? tr(lang, 'theme.keepThemeLine') : tr(lang, 'theme.keepCurrentThemeLine', { name: ownDisplayName })));
  }
  if (fromTheme && from) {
    const fromLabel = pickName(fromTheme.name, lang);
    draft.slots.concept.options.push(option({ base: from, seed: { ...fromTheme.seed }, scenes: {}, colors: 'base' }, tr(lang, 'theme.fromBuiltinName', { name: fromLabel }), tr(lang, 'theme.fromBuiltinLine', { name: fromLabel })));
    if (from !== 'sumuk') draft.slots.concept.options.push(option({ ...seedsFromBuiltins(lang)[0].value }, tr(lang, 'theme.seedSumuk'), tr(lang, 'theme.seedSumukLine')));
  }
  if (input.photo) {
    const photo = await storeAsset(id, { kind: 'photo', file: await sharp(input.photo).png().toBuffer(), source: 'user' }, dir);
    draft.materials.photo = photo.id;
    for (const seed of seedsFromPalette(await photoPalette(input.photo), lang)) draft.slots.concept.options.push(option(seed.value, seed.name, seed.line));
  } else if (!based && !fresh) {
    for (const seed of seedsFromBuiltins(lang)) draft.slots.concept.options.push(option(seed.value, seed.name, seed.line));
  }
  draft.slots.concept.picked = draft.slots.concept.options[0]?.id ?? null;

  // Editing a pack: its own pictures come in first and stay picked (2026-12-01: a draft made
  // from a pack started from the base's art, and applying it dropped the pack's pictures).
  const ownFile = (file: string | undefined) => { try { return own && file ? fs.readFileSync(path.join(packFolder(own.id, dir), file)) : null; } catch { return null; } };
  type OwnIcon = { mark?: unknown; tile?: unknown };
  const readOwnIcon = (packId: string): OwnIcon | null => {
    const raw = readPackRaw(packId, dir) as { icon?: OwnIcon } | null;
    return raw?.icon ?? null;
  };
  let ownLandscape = false;
  if (own) {
    const ownIcon = readOwnIcon(own.id);
    const land = own.art.landscape;
    const landBytes = ownFile(land?.file);
    if (land && landBytes) {
      const note = await storeAsset(id, { kind: land.mode === 'mask' ? 'landscape-mask' : 'landscape-photo', file: landBytes, source: 'server' }, dir);
      draft.slots.landscape.options.push(option({ kind: 'asset', assetId: note.id, mode: land.mode, anchor: land.anchor }, tr(lang, 'theme.ownPicture', { prefix: ownWord }), tr(lang, 'theme.ownPictureLine', { name: ownDisplayName })));
      ownLandscape = true;
    }
    const characterBytes = ownFile(own.character?.file);
    if (own.character && characterBytes) {
      const note = await storeAsset(id, { kind: 'character', file: characterBytes, small: ownFile(own.character.small) ?? undefined, source: 'server' }, dir);
      const boatBytes = ownFile(own.art.boat?.file);
      const boat = boatBytes ? await storeAsset(id, { kind: 'boat', file: boatBytes, source: 'server' }, dir) : null;
      draft.slots.character.options.push(option({ kind: 'asset', assetId: note.id, mode: own.character.mode, ...(boat ? { boatAssetId: boat.id } : {}) }, tr(lang, 'theme.ownCharacter', { prefix: ownWord }), tr(lang, 'theme.ownCharacterLine', { name: ownDisplayName })));
    }
    const tile = typeof ownIcon?.tile === 'string' ? ownIcon.tile : 'background';
    if (ownIcon?.mark === 'character') {
      draft.slots.icon.options.push(option({ mark: 'character', tile }, tr(lang, 'theme.ownIcon', { prefix: ownWord }), tr(lang, 'theme.ownIconLine', { name: ownDisplayName })));
    } else if (ownIcon?.mark && typeof ownIcon.mark === 'object') {
      const mark = ownIcon.mark as { file?: string; small?: string; mono?: boolean };
      const markBytes = ownFile(mark.file);
      if (markBytes) {
        const note = await storeAsset(id, { kind: 'mark', file: markBytes, small: ownFile(mark.small) ?? undefined, source: 'server', mono: mark.mono === true }, dir);
        draft.slots.icon.options.push(option({ mark: 'asset', assetId: note.id, tile }, tr(lang, 'theme.ownIcon', { prefix: ownWord }), tr(lang, 'theme.ownIconLine', { name: ownDisplayName })));
      }
    }
  }

  // One existing option per picture slot, "as it is now" (2026-12-01; requirement: only one existing
  // picture, the rest newly made); the board's AI fills the rest with new pictures.
  // The user's own photo is new material, not an existing picture.
  if (input.photo && extras.landscapePhoto) {
    const made = await extras.landscapePhoto(input.photo);
    const note = await storeAsset(id, { kind: 'landscape-photo', file: made.file, source: 'user', check: made.check }, dir);
    draft.slots.landscape.options.push(option({ kind: 'asset', assetId: note.id, mode: 'photo' }, tr(lang, 'theme.uploadedPhoto'), tr(lang, 'theme.uploadedPhotoLine')));
  }
  if (!fresh && (!ownLandscape || started)) {
    const def = defaultOptionFor('landscape', lang);
    draft.slots.landscape.options.push(option({ kind: 'base' }, def.name, def.line));
  }
  draft.slots.landscape.picked = draft.slots.landscape.options[0]?.id ?? null;

  // The chat's backdrop: only pre-filled when editing/copying an existing look; fresh themes start blank.
  const ownChat = own?.art.chat;
  const ownChatBytes = ownChat && 'file' in ownChat ? ownFile(ownChat.file) : null;
  if (ownChatBytes) {
    const note = await storeAsset(id, { kind: 'chat-photo', file: ownChatBytes, source: 'server' }, dir);
    draft.slots.chat.options.push(option({ kind: 'asset', assetId: note.id }, tr(lang, 'theme.ownChatBackdrop', { prefix: ownWord }), tr(lang, 'theme.ownChatBackdropLine', { name: ownDisplayName })));
  }
  if (!fresh) {
    draft.slots.chat.options.push(option({ kind: 'landscape' }, tr(lang, 'theme.defaultChatLandscape'), tr(lang, 'theme.defaultChatLandscapeLine')));
    draft.slots.chat.options.push(option({ kind: 'none' }, tr(lang, 'theme.defaultChatNone'), tr(lang, 'theme.defaultChatNoneLine')));
  }
  draft.slots.chat.picked = (ownChat && 'none' in ownChat ? draft.slots.chat.options.find((o) => (o.value as ChatValue).kind === 'none') : draft.slots.chat.options[0])?.id ?? null;

  // The base look's own pieces: only when editing/copying an existing look, never pre-populated in a fresh theme.
  const withDefault = (slot: DraftSlot) => !fresh && (!slot.options.length || Boolean(started));
  if (withDefault(draft.slots.character)) {
    const def = defaultOptionFor('character', lang);
    draft.slots.character.options.push(option({ kind: 'current' }, def.name, def.line));
  }
  draft.slots.character.picked = draft.slots.character.options[0]?.id ?? null;

  // Token runner: preserve any existing runner variants when editing/copying a theme pack,
  // and offer "speed badge only" beside them for non-fresh themes.
  let pickedRunnerId: string | null = null;
  if (own?.runner?.variants?.length) {
    for (const variant of own.runner.variants) {
      const stripBytes = ownFile(variant.run.file);
      if (!stripBytes) continue;
      const note = await storeAsset(id, {
        kind: 'runner-sheet',
        file: stripBytes,
        source: 'server',
        frames: variant.run.frames,
        frameWidth: variant.run.frameWidth,
        frameHeight: variant.run.frameHeight,
        inkMask: variant.inkMask === true,
      }, dir);
      const opt = option(
        {
          kind: 'asset',
          assetId: note.id,
          frames: variant.run.frames,
          frameWidth: variant.run.frameWidth,
          frameHeight: variant.run.frameHeight,
          ...(variant.inkMask ? { inkMask: true } : {}),
        },
        pickName(variant.label, lang),
        tr(lang, 'theme.ownRunnerLine', { name: ownDisplayName }),
      );
      draft.slots.runner.options.push(opt);
      if (variant.id === own.runner.defaultVariant || !pickedRunnerId) pickedRunnerId = opt.id;
    }
  }
  if (!fresh) {
    const noneRunner = option({ kind: 'none' }, tr(lang, 'theme.defaultRunnerNone'), tr(lang, 'theme.defaultRunnerNoneLine'));
    draft.slots.runner.options.push(noneRunner);
    draft.slots.runner.picked = pickedRunnerId ?? noneRunner.id;
  } else {
    draft.slots.runner.picked = null;
  }
  if (own && Object.keys(own.words).length) draft.slots.words.options.push(option({ kind: 'own', words: own.words }, tr(lang, 'theme.ownWords', { prefix: ownWord }), tr(lang, 'theme.ownWordsLine', { name: ownDisplayName })));
  if (withDefault(draft.slots.words)) {
    const def = defaultOptionFor('words', lang);
    draft.slots.words.options.push(option({ kind: 'current' }, def.name, def.line));
  }
  draft.slots.words.picked = draft.slots.words.options[0]?.id ?? null;

  if (withDefault(draft.slots.icon)) {
    const def = defaultOptionFor('icon', lang);
    draft.slots.icon.options.push(option({ mark: 'current' }, def.name, def.line));
  }
  draft.slots.icon.picked = draft.slots.icon.options[0]?.id ?? null;

  // Preserve optional custom deck assets & preferences when editing or copying a pack.
  if (own?.deck) {
    const deckCfg: DraftDeckConfig = {
      ...(own.deck.idleBackground ? { idleBackground: own.deck.idleBackground } : {}),
      ...(own.deck.stripMode ? { stripMode: own.deck.stripMode } : {}),
      ...(own.deck.keyCorners ? { keyCorners: own.deck.keyCorners } : {}),
      ...(typeof own.deck.nightDark === 'boolean' ? { nightDark: own.deck.nightDark } : {}),
    };
    const stripBytes = ownFile(own.deck.stripArt);
    if (stripBytes) {
      const note = await storeAsset(id, { kind: 'deck-strip', file: stripBytes, source: 'server' }, dir);
      deckCfg.stripAssetId = note.id;
    }
    const stripNightBytes = ownFile(own.deck.stripArtNight);
    if (stripNightBytes) {
      const note = await storeAsset(id, { kind: 'deck-strip', file: stripNightBytes, source: 'server' }, dir);
      deckCfg.stripNightAssetId = note.id;
    }
    if (own.deck.idleTiles?.length) {
      const tileIds: string[] = [];
      for (const tilePath of own.deck.idleTiles.slice(0, 4)) {
        const bytes = ownFile(tilePath);
        if (!bytes) continue;
        const note = await storeAsset(id, { kind: 'deck-tile', file: bytes, source: 'server' }, dir);
        tileIds.push(note.id);
      }
      if (tileIds.length) deckCfg.tileAssetIds = tileIds;
    }
    if (Object.keys(deckCfg).length) draft.deck = deckCfg;
  }

  saveDraft(draft, { dir });
  return draft;
}

/** Updates optional deck assets/preferences on a draft and recomposes the preview pack. */
export function updateDraftDeck(id: string, patch: Partial<DraftDeckConfig> | null, dir?: string): Draft {
  const draft = readDraft(id, dir);
  if (patch === null) {
    draft.deck = null;
  } else {
    const next: DraftDeckConfig = { ...(draft.deck ?? {}), ...patch };
    if (next.stripAssetId === null) delete next.stripAssetId;
    if (next.stripNightAssetId === null) delete next.stripNightAssetId;
    if (next.tileAssetIds === null || (Array.isArray(next.tileAssetIds) && next.tileAssetIds.length === 0)) delete next.tileAssetIds;
    draft.deck = Object.keys(next).length ? next : null;
  }
  saveDraft(draft, { dir, undoable: true });
  return draft;
}

/** Concept options again from changed materials, for unpinned slots only (§3.5 [이걸로 다시 채우기] — the server part). */
export async function refillConcept(id: string, photo: Buffer | null, dir?: string): Promise<Draft> {
  const draft = readDraft(id, dir);
  if (draft.slots.concept.pinned) return draft;
  // Never dump built-in Sumuk palettes into a fresh draft when there is no photo; AI refills from the concept words.
  if (!photo && !draft.basedOn && !draft.from && !draft.startedFrom) return draft;
  const seeds = photo ? seedsFromPalette(await photoPalette(photo)) : seedsFromBuiltins();
  const added = seeds.map((seed) => ({ id: `o${hex(4)}`, name: seed.name, line: seed.line, value: seed.value, source: 'server' as const, createdAt: now() }));
  draft.slots.concept.options.push(...added);
  draft.slots.concept.picked = added[0].id;
  saveDraft(draft, { dir, undoable: true });
  return draft;
}

/** Text the AI reads (theme_board read): the draft in words, with the picked options' values. */
export function describeDraft(draft: Draft): string {
  const lines = [`draft ${draft.id} → pack "${draft.packId}" (${draft.name.ko} / ${draft.name.en})${draft.basedOn ? `, editing ${draft.basedOn}` : ''}`,
    `materials: concept "${draft.materials.concept || '(none)'}", photo ${draft.materials.photo
      ? `${draft.materials.photo} (shown below) — ${draft.materials.photoForPictures === false ? 'the user turned OFF sending it to the picture service: colours and mood only, or from_photo with treat' : 'the user allows redrawing it: generate with reference = this id'}`
      : 'none'}`];
  for (const slot of SLOTS) {
    const s = draft.slots[slot];
    lines.push(`\n[${slot}${s.pinned ? ', pinned by the user — do not change' : ''}]`);
    if (!s.options.length) {
      lines.push('(empty — nothing added yet)');
      continue;
    }
    for (const option of s.options) {
      lines.push(`${option.id === s.picked ? '*' : '-'} ${option.id} "${option.name}"${option.line ? ` — ${option.line}` : ''} (${option.source}) ${JSON.stringify(option.value)}`);
    }
  }
  if (draft.notes.length) lines.push(`\nboard notes: ${draft.notes.join('; ')}`);
  return lines.join('\n');
}

// ── colour variants of a concept, made without an AI (2026-12-01) ────────

const HUE_KEYS: [number, string][] = [[15, 'red'], [40, 'orange'], [62, 'yellow'], [95, 'lime'], [150, 'green'], [190, 'teal'], [225, 'blue'], [255, 'indigo'], [290, 'purple'], [330, 'pink'], [361, 'red']];
const hueName = (hex: string, lang = resolveOwnerLanguage()) => {
  const [h, s] = toHsl(hex);
  if (s < 0.12) return tr(lang, 'theme.hue.ink');
  const key = HUE_KEYS.find(([limit]) => h < limit)?.[1] ?? 'red';
  return tr(lang, `theme.hue.${key}`);
};
const turn = (hex: string, degrees: number) => { const [h, s, l] = toHsl(hex); return fromHsl(h + degrees, Math.max(s, 0.35), l); };
const saturate = (hex: string, factor: number) => { const [h, s, l] = toHsl(hex); return fromHsl(h, Math.min(1, s * factor), l); };

/**
 * Six other colourings of one concept, so the board always offers more than a
 * handful of colours (2026-12-01; requirement: several colours by default): the accent
 * turned to its neighbours and its opposite, a calmer and a deeper version, and the
 * other side (day ↔ night) first. Same layout, same fonts; the server fixes contrast
 * as for any seed, so every variant is readable.
 */
export function colorVariants(value: ConceptValue, lang = resolveOwnerLanguage()): { name: string; line: string; value: ConceptValue }[] {
  const { seed } = value;
  // A changed colour leaves the base look's own colours: the pack computes its own from then on.
  const withSeed = (next: Partial<ThemeSeed>): ConceptValue => { const { colors: _colors, ...rest } = value; return { ...rest, seed: { ...seed, ...next } }; };
  const variants: { name: string; line: string; value: ConceptValue }[] = [];
  for (const degrees of [35, -35, 180]) {
    const primary = turn(seed.primary, degrees);
    const accent = turn(seed.accent, degrees);
    const hue = hueName(primary, lang);
    variants.push({ name: tr(lang, 'theme.variantAccent', { hue }), line: degrees === 180 ? tr(lang, 'theme.variantOppositeLine') : tr(lang, 'theme.variantAccentLine', { hue }), value: withSeed({ primary, accent }) });
  }
  const [gh, gs, gl] = toHsl(seed.ground);
  variants.push({ name: tr(lang, 'theme.variantCalmer'), line: tr(lang, 'theme.variantCalmerLine'), value: withSeed({ primary: saturate(seed.primary, 0.55), accent: saturate(seed.accent, 0.55), ground: fromHsl(gh, gs * 0.5, gl) }) });
  variants.push({ name: tr(lang, 'theme.variantDeeper'), line: tr(lang, 'theme.variantDeeperLine'), value: withSeed({ primary: saturate(seed.primary, 1.6), accent: saturate(seed.accent, 1.6) }) });
  variants.push({ name: seed.first === 'dark' ? tr(lang, 'theme.variantDayFirst') : tr(lang, 'theme.variantNightFirst'), line: seed.first === 'dark' ? tr(lang, 'theme.variantDayFirstLine') : tr(lang, 'theme.variantNightFirstLine'), value: withSeed({ first: seed.first === 'dark' ? 'light' : 'dark' }) });
  return variants;
}

/** Contrast of the picked concept, for the board's colour chips. */
export function conceptSummary(value: ConceptValue) {
  const colors = computeThemeColors(value.seed);
  const side = colors[value.seed.first];
  return {
    background: side.tokens.background, foreground: side.tokens.foreground, primary: side.tokens.primary, accent: side.river,
    readable: contrast(side.tokens.foreground, side.tokens.background) >= 7,
    scenes: Object.fromEntries(SCENE_NAMES.map((name) => [name, isSceneValue(name, value.scenes[name]) ? value.scenes[name] : BUILTIN_THEMES[value.base].scenes[name]])),
  };
}
