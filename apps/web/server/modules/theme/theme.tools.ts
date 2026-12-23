/**
 * naru (docs/specs/theming.md §6.2, P3): the theme tools in naru's SDK MCP server.
 *
 * Two sets:
 *  - every chat on the hub gets `theme_board_open` only (§3.1): "이 느낌으로 바꿔 줘"
 *    opens a board with the user's words and photo as its materials, and the
 *    chat says so in one line;
 *  - the board's own chat (a chat running in a draft folder) gets the rest:
 *    read the board, add options, make pictures, name the draft, apply, undo.
 * Pixels never pass through the model: pictures are made, cut and checked by
 * the server (theme.images.ts), and the tools hand back ids, checks and a small
 * preview to look at.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { tool } from '@anthropic-ai/claude-agent-sdk';
import sharp from 'sharp';
import { z } from 'zod';

import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { addOption, applyDraft, assetPath, createDraft, describeDraft, draftHasOptions, listDrafts, pickOption, readAsset, readDraft, storeAsset, updateDraftInfo } from './theme.drafts.js';
import type { AssetNote, Slot } from './theme.drafts.js';
import { download, find } from './theme.find.js';
import { generate, generationStatus, splitSheet } from './theme.generate.js';
import type { AspectRatio } from './theme.generate.js';
import { PHOTO_TREATMENTS, makeBoat, makeCharacter, makeChatBackdrop, makeLandscapeMask, makeLandscapePhoto, makeRunnerStrip, readPicture, renderModelSvg, sealMark, treatPhoto } from './theme.images.js';
import type { PictureSlot, TreatColours } from './theme.images.js';
import { notePictureFailure, runningPictures, startPictureJob } from './theme.jobs.js';
import { LANDSCAPE_ANCHORS } from '../../../shared/themeSlots.js';
import type { LandscapeAnchor } from '../../../shared/themeSlots.js';
import { listPacks, themesDir } from './theme.packs.js';
import { FONT_CATALOG } from '../../../shared/fontCatalog.js';
import { themeDraftForCwd } from './theme.chat.js';

export const THEME_OPEN_TOOL = 'mcp__naru__theme_board_open';
export const THEME_TOOL_NAMES = [
  'mcp__naru__theme_list', 'mcp__naru__theme_board_read', 'mcp__naru__theme_board_add', 'mcp__naru__theme_draft',
  'mcp__naru__theme_asset', 'mcp__naru__theme_apply', 'mcp__naru__theme_undo',
];

export const THEME_OPEN_INSTRUCTIONS = 'Themes ("테마 만들어 줘", change naru look): call `theme_board_open` with the user\'s words and attached photo, then reply with the board link in one line — do not design the theme here.';

/** The skill the board chat runs (plugin/skills/naru-theme). */
export const THEME_PLUGIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'plugin');
export const THEME_SKILL_FILE = path.join(THEME_PLUGIN_DIR, 'skills', 'naru-theme', 'SKILL.md');

export const THEME_CHAT_INSTRUCTIONS = [
  'This conversation is a naru theme board\'s own chat. Follow the naru-theme skill (read its SKILL.md first, then the references it names).',
  'Board messages arrive in fixed forms: [처음 채우기], [다시 채우기], [다른 안 더: <칸>], [<칸>] <words>; a note "(보드에서 <칸>: <안> …)" means the user picked that on the board.',
  'Work only through the theme tools. Never change a pinned slot. Keep replies short and in the user\'s language; the user reads the board, not long text.',
].join(' ');

const SLOT_BY_WORD: Record<string, Slot> = { concept: 'concept', landscape: 'landscape', chat: 'chat', character: 'character', runner: 'runner', icon: 'icon', words: 'words' };
const ok = (value: unknown, images: Buffer[] = []) => ({
  content: [
    { type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) },
    ...images.map((data) => ({ type: 'image' as const, data: data.toString('base64'), mimeType: 'image/png' })),
  ],
});
const fail = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const thumb = (buffer: Buffer, size = 384) => sharp(buffer).resize(size, size, { fit: 'inside' }).flatten({ background: '#f4f0e7' }).png().toBuffer();

const ALLOWED_FILE = /\.(png|jpe?g|webp|heic|heif|gif|tiff?)$/i;
const MAX_FILE = 40 * 1024 * 1024;
function readImageFile(file: string): Buffer {
  const full = path.resolve(file);
  if (!ALLOWED_FILE.test(full)) throw new Error('only picture files (png, jpg, webp, heic)');
  const stat = fs.statSync(full);
  if (!stat.isFile() || stat.size > MAX_FILE) throw new Error('not a picture file, or larger than 40 MB');
  return fs.readFileSync(full);
}

/** Every chat on the hub: open a board. */
export function createThemeOpenTool(options: { publicBase?: () => string; language?: string } = {}) {
  return tool(
    'theme_board_open',
    'Open naru\'s theme board with the user\'s photo and/or concept when they ask to change how naru looks or make a theme. Do not design the theme in this chat — call this tool and reply in one line with the returned board link.',
    {
      concept: z.string().max(600).optional().describe('The user\'s concept in their own words (any language).'),
      photo_path: z.string().optional().describe('Absolute path of a photo the user attached in this chat, if any.'),
    },
    async (args) => {
      try {
        const photo = args.photo_path ? await readPicture(readImageFile(args.photo_path), args.photo_path) : null;
        const draft = await createDraft({ concept: args.concept, photo }, boardExtras());
        const link = `${options.publicBase?.() ?? ''}/theme-board/${draft.id}`;
        const say = options.language === 'ko'
          ? `테마 보드를 열었어요: ${link}`
          : `Opened the theme board: ${link}`;
        return ok({ draft: draft.id, link, say });
      } catch (error) {
        return fail(`Could not open the board: ${errorText(error)}`);
      }
    },
  );
}

/** The server's own picture step for a new draft: the photo as a landscape. */
export function boardExtras() {
  return {
    landscapePhoto: async (photo: Buffer) => { const made = await makeLandscapePhoto(photo, {}); return { file: made.file, check: made.check }; },
  };
}

/** A picture made fit for what it is for (the AI's tools and the board's own uploads). */
export async function processPicture(draftId: string, as: AssetNote['kind'] | 'auto', input: Buffer, extra: { source: AssetNote['source']; credit?: AssetNote['credit']; mode?: 'mask' | 'colour'; cut?: boolean; anchor?: LandscapeAnchor }, dir?: string) {
  const png = await readPicture(input);
  switch (as) {
    case 'chat-photo': {
      const made = await makeChatBackdrop(png);
      return storeAsset(draftId, { kind: 'chat-photo', file: made.file, source: extra.source, credit: extra.credit, check: made.check }, dir);
    }
    case 'landscape-photo': {
      const made = await makeLandscapePhoto(png, { anchor: extra.anchor });
      return storeAsset(draftId, { kind: 'landscape-photo', file: made.file, source: extra.source, credit: extra.credit, check: made.check }, dir);
    }
    case 'landscape-mask': {
      const made = await makeLandscapeMask(png);
      return storeAsset(draftId, { kind: 'landscape-mask', file: made.file, source: extra.source, credit: extra.credit, check: made.check }, dir);
    }
    case 'character': {
      const made = await makeCharacter(png, extra.mode ?? 'colour');
      return storeAsset(draftId, { kind: 'character', file: made.file, small: made.small, source: extra.source, credit: extra.credit, check: made.check }, dir);
    }
    case 'boat': {
      const made = await makeBoat(png);
      return storeAsset(draftId, { kind: 'boat', file: made.file, source: extra.source, credit: extra.credit, check: made.check }, dir);
    }
    case 'mark': {
      const made = await makeCharacter(png, extra.mode ?? 'colour');
      return storeAsset(draftId, { kind: 'mark', file: made.file, small: made.small, source: extra.source, credit: extra.credit, check: made.check }, dir);
    }
    case 'runner-sheet': {
      const made = await makeRunnerStrip(png, extra.mode ?? 'colour');
      return storeAsset(draftId, {
        kind: 'runner-sheet',
        file: made.file,
        source: extra.source,
        credit: extra.credit,
        check: made.check,
        frames: made.frames,
        frameWidth: made.frameWidth,
        frameHeight: made.frameHeight,
        inkMask: made.inkMask,
      }, dir);
    }
    default:
      throw new Error('say what the picture is for: landscape-photo, landscape-mask, chat-photo, character, boat, mark or runner-sheet');
  }
}

/** Which pictures each slot can take (theme_asset `add`). */
const SLOT_TAKES: Record<'landscape' | 'chat' | 'character' | 'runner' | 'icon', string[]> = {
  landscape: ['landscape-photo', 'landscape-mask'],
  chat: ['chat-photo', 'landscape-photo'],
  character: ['character'],
  runner: ['runner-sheet'],
  icon: ['mark', 'character'],
};

/** The option value a finished picture becomes in its slot (theme_asset `add`). */
export function optionValueFor(slot: 'landscape' | 'chat' | 'character' | 'runner' | 'icon', note: AssetNote, mode?: 'colour' | 'mask', tile?: string): Record<string, unknown> {
  switch (slot) {
    case 'landscape': return { kind: 'asset', assetId: note.id };
    case 'chat': return { kind: 'asset', assetId: note.id };
    case 'character': return { kind: 'asset', assetId: note.id, mode: mode === 'mask' ? 'mask' : 'colour' };
    case 'runner': return {
      kind: 'asset',
      assetId: note.id,
      frames: note.frames ?? 6,
      frameWidth: note.frameWidth ?? 180,
      frameHeight: note.frameHeight ?? 132,
      ...(mode === 'mask' || note.inkMask ? { inkMask: true } : {}),
    };
    case 'icon': return { mark: 'asset', assetId: note.id, tile: tile ?? 'background' };
    default: throw new Error(`pictures do not go in ${String(slot)}`);
  }
}

/** The picked concept's colours, for photo treatments (the built-in look's when none is picked). */
function treatColours(draft: ReturnType<typeof readDraft>): TreatColours {
  const picked = draft.slots.concept.options.find((option) => option.id === draft.slots.concept.picked)?.value as { seed?: Partial<TreatColours> } | undefined;
  const seed = picked?.seed ?? {};
  return { ink: seed.ink ?? '#2b2622', ground: seed.ground ?? '#f4efe6', primary: seed.primary ?? '#3b5b7a', accent: seed.accent ?? '#b5543c' };
}

/** The board's own chat: everything else. `userId` is whose look `theme_apply` changes. */
export function createThemeTools(context: { cwd: string | null | undefined; userId: number | null }) {
  const draftId = themeDraftForCwd(context.cwd);
  if (!draftId) return [];
  // The Gemini path runs these without a user: the draft remembers whose board it is.
  if (context.userId == null) {
    try { context = { ...context, userId: readDraft(draftId).userId ?? null }; } catch { /* no draft yet */ }
  }
  const asKinds = z.enum(['landscape-photo', 'landscape-mask', 'chat-photo', 'character', 'boat', 'mark', 'runner-sheet']);
  const previewOf = async (note: AssetNote) => thumb(fs.readFileSync(assetPath(draftId, note.file)));

  return [
    tool('theme_list', 'naru\'s themes: the one in use, built-in, shipped, the user\'s own packs, open drafts.', {}, async () => {
      const listing = listPacks(themesDir());
      return ok({ packs: listing.packs.map((p) => ({ id: p.id, name: p.name, base: p.base, shipped: Boolean(p.shipped) })), drafts: listDrafts(), problems: listing.problems });
    }),

    tool('theme_board_read', 'This board\'s draft: materials (the photo comes back as a picture), the five slots with their options (* = picked), pins and the user\'s board notes.', {}, async () => {
      try {
        const draft = readDraft(draftId);
        const images: Buffer[] = [];
        if (draft.materials.photo) {
          const note = readAsset(draftId, draft.materials.photo);
          images.push(await thumb(fs.readFileSync(assetPath(draftId, note.file)), 768));
        }
        return ok(describeDraft(draft), images);
      } catch (error) {
        return fail(errorText(error));
      }
    }),

    tool(
      'theme_board_add',
      'Add one option to a board slot (checked now; a bad value is refused with why). value: concept {base, seed:{ground,ink,primary,accent,first,corners,surface}, scenes, fonts?}; landscape {kind:"asset", assetId} | {kind:"base"} | {kind:"none"}; character {kind:"asset", assetId, mode:"colour"|"mask", boatAssetId?}; icon {mark:"asset", assetId, tile:"background"|"primary"|"#hex"} | {mark:"character", tile}; words {kind:"own", words:{ko:{...}, en:{...}}}. select:true puts it on unless the user pinned the slot.',
      {
        slot: z.enum(['concept', 'landscape', 'chat', 'character', 'runner', 'icon', 'words']),
        name: z.string().min(1).max(40).describe('Short Korean name the board shows'),
        line: z.string().max(120).optional().describe('One Korean line the board shows under the name: what changes'),
        // Models reach for "note" (measured 2026-12-01: every line of one Claude board was lost).
        note: z.string().max(120).optional().describe('Same as line'),
        value: z.record(z.string(), z.unknown()),
        select: z.boolean().optional(),
      },
      async (args) => {
        try {
          const { option, draft, dropped } = addOption(draftId, SLOT_BY_WORD[args.slot], { name: args.name, line: args.line ?? args.note, value: args.value, source: 'ai', select: args.select }, undefined);
          return ok({
            added: option.id, picked: draft.slots[args.slot].picked === option.id, pinned: draft.slots[args.slot].pinned,
            // Words past a limit were left out; the rest of the option is on the board.
            ...(dropped.length ? { dropped, fix: 'These lines were left out (the base look\'s words show in their place); the rest of the option is on the board. Keep within the limits in slots.md next time.' } : {}),
          });
        } catch (error) {
          return fail(`Refused: ${errorText(error)}`);
        }
      },
    ),

    tool(
      'theme_draft',
      'Things on the board that are not options: the theme\'s name (ko and en) and the one-line concept text in the materials row. To change a slot, add an option instead.',
      { name_ko: z.string().max(40).optional(), name_en: z.string().max(40).optional(), concept: z.string().max(600).optional() },
      async (args) => {
        try {
          const draft = updateDraftInfo(draftId, { name: { ko: args.name_ko, en: args.name_en }, concept: args.concept });
          return ok({ name: draft.name, concept: draft.materials.concept });
        } catch (error) {
          return fail(errorText(error));
        }
      },
    ),

    tool(
      'theme_asset',
      'Make a picture for this board on the server; returns an asset id (use it in theme_board_add), its checks and a small preview. Actions: status (which picture service this computer has, if any); generate (English prompt saying only what to draw and in what style — the server adds the layout, background and no-text rules for `as`; reference = an asset id, e.g. the board photo, to redraw from; sheet:true makes four candidates of one figure from one call; send several at once, the server queues them); draw (when status has no service: you write an SVG and the server renders it — layered flat landscapes, bold-outline characters, one- or two-shape marks); from_photo (the board photo or an asset as a slot picture; anchor = where to cut for the first screen; treat = duotone|poster|paper|ink|soft makes it read as a picture in the theme colours); from_file (a picture file on this computer); find (public-domain search) → from_found (one result); seal (one Korean letter as a seal mark). With `add`, each finished picture goes on the board at once as an option of that slot (the user sees it while the rest are still being made) and the reply says which option ids were added.',
      {
        action: z.enum(['status', 'from_photo', 'from_file', 'find', 'from_found', 'generate', 'draw', 'seal']),
        as: asKinds.optional().describe('What the picture is for'),
        asset: z.string().optional().describe('from_photo: an asset id instead of the board photo'),
        path: z.string().optional().describe('from_file: absolute path'),
        query: z.string().max(200).optional().describe('find: English search words'),
        found: z.record(z.string(), z.unknown()).optional().describe('from_found: one result object from find, as returned'),
        prompt: z.string().max(2000).optional().describe('generate: English — the subject and the style (medium, palette, line); not the layout, background or "no text" rules, which the server adds'),
        aspect: z.enum(['16:9', '21:9', '1:1', '4:3', '3:2', '3:4', '9:16']).optional(),
        sheet: z.boolean().optional(),
        reference: z.string().optional().describe('generate: what to redraw from — "photo" for the board photo (when the user allows it; theme_board_read says), or an asset id of a figure to keep (poses, boat)'),
        svg: z.string().max(200_000).optional().describe('draw: one complete <svg> with a viewBox (16:9 for landscape-photo/chat-photo, square otherwise); shapes, paths, gradients and filters only — no <image>, no outside links, no text'),
        anchor: z.enum(LANDSCAPE_ANCHORS).optional().describe('from_photo as landscape-photo: which part of the photo to keep when cutting to 16:9 (default bottom-right)'),
        treat: z.enum(PHOTO_TREATMENTS).optional().describe('from_photo: duotone (ink→ground colours), poster (few flat colours), paper (soft colours on grain), ink (ink lines on the ground), soft (blurred, for chat-photo)'),
        add: z.object({
          slot: z.enum(['landscape', 'chat', 'character', 'runner', 'icon']),
          name: z.string().min(1).max(40).describe('Short name in the user\'s language'),
          names: z.array(z.string().min(1).max(40)).max(4).optional().describe('sheet: one name per figure, in reading order'),
          line: z.string().max(120).optional().describe('One plain line under the name'),
          select: z.boolean().optional().describe('Put the (first) picture on, unless the user pinned the slot'),
          tile: z.string().optional().describe('icon: "background", "primary" or "#hex"'),
        }).optional(),
        mode: z.enum(['colour', 'mask']).optional().describe('character/mark: as drawn, or one ink colour'),
        text: z.string().max(2).optional().describe('seal: the letter'),
        font: z.enum(['gungseo', 'pretendard']).optional(),
        ink: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      },
      async (args) => {
        const makesPicture = ['from_photo', 'from_file', 'from_found', 'generate', 'draw'].includes(args.action);
        // A slot that cannot hold this kind of picture is said before any time is spent.
        if (args.add && args.as && !SLOT_TAKES[args.add.slot].includes(args.as)) {
          return fail(`add.slot ${args.add.slot} takes ${SLOT_TAKES[args.add.slot].join(' or ')}, not ${args.as}`);
        }
        const pickedAtStart = args.add ? (() => { try { return readDraft(draftId).slots[args.add!.slot].picked; } catch { return null; } })() : null;
        /** Puts finished pictures on the board (theme_asset `add`): not on a board applied meanwhile, select only if nobody changed the pick since. */
        const putOnBoard = (notes: AssetNote[]) => {
          const added: { asset: string; option?: string; refused?: string }[] = [];
          if (!args.add) return added;
          const add = args.add;
          notes.forEach((note, index) => {
            const name = add.names?.[index] ?? (notes.length > 1 ? `${add.name} ${index + 1}` : add.name);
            try {
              const draft = readDraft(draftId);
              if (draft.applied) throw new Error('the board was applied meanwhile');
              const select = Boolean(add.select) && index === 0 && !draft.slots[add.slot].pinned && (draft.slots[add.slot].picked === pickedAtStart || pickedAtStart === null);
              const { option } = addOption(draftId, add.slot, { name, line: add.line, value: optionValueFor(add.slot, note, args.mode, add.tile), source: 'ai', select, undoable: false });
              added.push({ asset: note.id, option: option.id });
            } catch (error) {
              added.push({ asset: note.id, refused: errorText(error) });
            }
          });
          return added;
        };
        /** Makes the picture(s): the slow part. */
        const make = async (): Promise<AssetNote[]> => {
          if (!args.as) throw new Error('say what the picture is for (as)');
          if (args.action === 'from_photo') {
            const draft = readDraft(draftId);
            const sourceId = args.asset ?? draft.materials.photo;
            if (!sourceId) throw new Error('no board photo; ask the user to add one, or use find/generate/draw');
            const source = readAsset(draftId, sourceId);
            let bytes: Buffer = fs.readFileSync(assetPath(draftId, source.file));
            if (args.treat) bytes = await treatPhoto(await readPicture(bytes), args.treat, treatColours(draft));
            return [await processPicture(draftId, args.as, bytes, { source: source.source, credit: source.credit, mode: args.mode, anchor: args.anchor })];
          }
          if (args.action === 'from_file') {
            if (!args.path) throw new Error('from_file needs path');
            return [await processPicture(draftId, args.as, readImageFile(args.path), { source: 'user', mode: args.mode, anchor: args.anchor })];
          }
          if (args.action === 'from_found') {
            if (!args.found) throw new Error('from_found needs one result from find');
            const found = args.found as Parameters<typeof download>[0];
            const bytes = await download(found);
            return [await processPicture(draftId, args.as, bytes, {
              source: 'found', mode: args.mode, anchor: args.anchor,
              credit: { by: (found as { by?: string }).by ?? null, title: (found as { title?: string }).title ?? null, license: 'public domain', url: (found as { url?: string }).url ?? null, date: new Date().toISOString().slice(0, 10) },
            })];
          }
          if (args.action === 'draw') {
            if (!args.svg) throw new Error('draw needs svg');
            const png = await renderModelSvg(args.svg, args.as);
            return [await processPicture(draftId, args.as, png, { source: 'generated', credit: { service: 'Claude (SVG)', prompt: null, date: new Date().toISOString().slice(0, 10) }, mode: args.mode, anchor: args.anchor })];
          }
          // generate
          if (!args.prompt) throw new Error('generate needs an English prompt');
          const draft = readDraft(draftId);
          const referenceId = args.reference === 'photo' ? draft.materials.photo : args.reference;
          if (args.reference && !referenceId) throw new Error('there is no board photo to redraw');
          if (referenceId && referenceId === draft.materials.photo && draft.materials.photoForPictures === false) {
            throw new Error('the user turned off sending the board photo to the picture service (the switch beside the photo): read colours and mood only, or use from_photo with treat');
          }
          const references = referenceId ? [fs.readFileSync(assetPath(draftId, readAsset(draftId, referenceId).file))] : undefined;
          const made = await generate({ prompt: args.prompt, aspectRatio: args.aspect as AspectRatio | undefined, references, sheet: args.sheet, purpose: { as: args.as, mode: args.mode } });
          const credit = { service: `${made.label} (${made.model})`, prompt: made.prompt, date: made.date.slice(0, 10) };
          const pictures = args.sheet ? await splitSheet(made.image) : [made.image];
          const notes: AssetNote[] = [];
          for (const picture of pictures) notes.push(await processPicture(draftId, args.as, picture, { source: 'generated', credit, mode: args.mode, anchor: args.anchor }));
          return notes;
        };
        try {
          if (args.action === 'status') {
            const generation = await generationStatus();
            const draft = readDraft(draftId);
            return ok({
              generation,
              pictures: generation.available
                ? `Pictures are drawn by ${generation.label}.${generation.service === 'agy' ? ' Antigravity makes about one megapixel: one figure per generate call (no sheet).' : ''} Redraw the board photo with reference: "photo" when photoForPictures is true.`
                : 'No picture service on this computer: you cannot output pixels yourself, so use draw (SVG) for characters, marks and simple scenes, and from_photo with treat for the photo. Say so to the user in one line.',
              photoForPictures: draft.materials.photoForPictures !== false,
              themeFonts: FONT_CATALOG.map((font) => `${font.id} (${font.name.ko}: ${font.roles.join(', ')})`),
              sealFonts: ['gungseo (조선궁서체, subset: common Korean)', 'pretendard'],
              find: ['Art Institute of Chicago (public domain)', 'The Met (public domain)'],
            });
          }
          if (args.action === 'find') {
            if (!args.query) return fail('find needs query');
            const slot: PictureSlot = !args.as || args.as === 'landscape-photo' || args.as === 'landscape-mask' || args.as === 'chat-photo' ? 'landscape' : args.as === 'mark' ? 'icon' : args.as === 'runner-sheet' ? 'runner' : args.as;
            return ok({ results: await find(args.query, { slot, limit: 6 }) });
          }
          if (args.action === 'seal') {
            if (!args.text) return fail('seal needs text');
            const mark = await sealMark(args.text, { font: args.font ?? 'gungseo', ink: args.ink ?? '#000000', paper: null });
            const note = await storeAsset(draftId, { kind: 'mark', file: mark, source: 'seal', mono: !args.ink });
            const added = putOnBoard([note]);
            return ok({ asset: note.id, kind: note.kind, ...(args.add ? { added } : {}) }, [await previewOf(note)]);
          }
          if (!makesPicture) return fail('unknown action');
          if (args.action === 'generate') {
            const state = await generationStatus();
            if (!state.available) return fail(`No picture service on this computer (${state.why ?? 'none'}). Use draw (SVG), from_photo with treat, find, or a seal instead.`);
          }
          if (args.add && (args.action === 'generate' || args.action === 'from_found')) {
            // Slow pictures with `add` are made in the background: the reply comes at once, the board fills
            // as each finishes, a failure is named on the board with one-click retry. (A Gemini board's tool calls end after 300 s.)
            const targetSlot = args.add.slot;
            const targetName = args.add.name;
            const launch = () => {
              const endJob = startPictureJob(draftId, { slot: targetSlot, name: targetName });
              void make()
                .then((notes) => {
                  for (const entry of putOnBoard(notes)) {
                    if (entry.refused) notePictureFailure(draftId, targetName, entry.refused, { slot: targetSlot });
                  }
                })
                .catch((error) => notePictureFailure(draftId, targetName, errorText(error), { slot: targetSlot, retry: launch }))
                .finally(endJob);
            };
            launch();
            return ok({ queued: true, say: 'Being made now; it goes on the board by itself when ready (the board shows how many are in progress). Do not wait for it or add it again.' });
          }
          const endJob = startPictureJob(draftId, args.add ? { slot: args.add.slot, name: args.add.name } : undefined);
          try {
            const notes = await make();
            const added = putOnBoard(notes);
            return ok({ assets: notes.map((note) => ({ asset: note.id, kind: note.kind, check: note.check })), ...(args.add ? { added } : {}) }, await Promise.all(notes.map((note) => previewOf(note))));
          } finally {
            endJob();
          }
        } catch (error) {
          return fail(`Could not make the picture: ${errorText(error)}`);
        }
      },
    ),

    tool('theme_apply', 'Put the board\'s current picks on as the user\'s theme (every computer follows) and close the board. Only when the user asked to apply.', {}, async () => {
      try {
        if (!draftHasOptions(readDraft(draftId))) return fail('The board has no options yet. Fill the slots before applying.');
        // theme-pictures §3-4: not while pictures for this board are still being made.
        const running = runningPictures(draftId);
        if (running > 0) return fail(`${running} picture(s) are still being made. Tell the user it can be applied once they are on the board (the board's [이대로 바꾸기] opens then), and do not apply now.`);
        const packId = applyDraft(draftId);
        if (context.userId != null) await setUserLook(context.userId, packId);
        return ok({ applied: packId, say: tr(resolveOwnerLanguage(), 'theme.applied') });
      } catch (error) {
        return fail(errorText(error));
      }
    }),

    tool('theme_undo', 'Back to the theme worn before the last change (not the board\'s own undo).', {}, async () => {
      try {
        if (context.userId == null) return fail('no user');
        const back = await undoUserLook(context.userId);
        return back ? ok({ back }) : fail('there is no earlier theme');
      } catch (error) {
        return fail(errorText(error));
      }
    }),

    tool('theme_board_pick', 'Pick an option on the board for the user (only when they asked you to; a pinned slot is refused).', { slot: z.enum(['concept', 'landscape', 'chat', 'character', 'runner', 'icon', 'words']), option: z.string() }, async (args) => {
      try {
        pickOption(draftId, args.slot, args.option, { by: 'ai' });
        return ok({ picked: args.option });
      } catch (error) {
        return fail(errorText(error));
      }
    }),
  ];
}

/** The look and its history, written as the client writes them (shared preferences on the hub). */
export async function setUserLook(userId: number, id: string): Promise<void> {
  const { userPreferencesDb } = await import('@/modules/database/index.js');
  const { noteDeckThemeChanged } = await import('@/modules/deck/deck.service.js');
  const prefs = userPreferencesDb.getPreferences(userId) as { uiStyle?: string; themeHistory?: { id: string; at: string }[] };
  const current = typeof prefs.uiStyle === 'string' ? prefs.uiStyle : 'sumuk';
  if (current === id) return;
  const history = [{ id: current, at: new Date().toISOString() }, ...(Array.isArray(prefs.themeHistory) ? prefs.themeHistory : []).filter((entry) => entry.id !== current)].slice(0, 10);
  userPreferencesDb.savePreferences(userId, { uiStyle: id, themeHistory: history });
  noteDeckThemeChanged(id);
}

export async function undoUserLook(userId: number): Promise<string | null> {
  const { userPreferencesDb } = await import('@/modules/database/index.js');
  const { noteDeckThemeChanged } = await import('@/modules/deck/deck.service.js');
  const prefs = userPreferencesDb.getPreferences(userId) as { themeHistory?: { id: string; at: string }[] };
  const [previous, ...rest] = Array.isArray(prefs.themeHistory) ? prefs.themeHistory : [];
  if (!previous) return null;
  userPreferencesDb.savePreferences(userId, { uiStyle: previous.id, themeHistory: rest });
  noteDeckThemeChanged(previous.id);
  return previous.id;
}
