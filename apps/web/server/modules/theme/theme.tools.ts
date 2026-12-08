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

import { tool } from '@anthropic-ai/claude-agent-sdk';
import sharp from 'sharp';
import { z } from 'zod';

import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { addOption, applyDraft, assetPath, createDraft, describeDraft, listDrafts, pickOption, readAsset, readDraft, storeAsset, updateDraftInfo } from './theme.drafts.js';
import type { AssetNote, Slot } from './theme.drafts.js';
import { download, find } from './theme.find.js';
import { generate, generationStatus, splitSheet } from './theme.generate.js';
import type { AspectRatio } from './theme.generate.js';
import { makeBoat, makeCharacter, makeChatBackdrop, makeLandscapeMask, makeLandscapePhoto, readPicture, sealMark } from './theme.images.js';
import type { PictureSlot } from './theme.images.js';
import { listPacks, themesDir } from './theme.packs.js';
import { FONT_CATALOG } from '../../../shared/fontCatalog.js';
import { themeDraftForCwd } from './theme.chat.js';

export const THEME_OPEN_TOOL = 'mcp__naru__theme_board_open';
export const THEME_TOOL_NAMES = [
  'mcp__naru__theme_list', 'mcp__naru__theme_board_read', 'mcp__naru__theme_board_add', 'mcp__naru__theme_draft',
  'mcp__naru__theme_asset', 'mcp__naru__theme_apply', 'mcp__naru__theme_undo',
];

export const THEME_OPEN_INSTRUCTIONS = [
  'naru themes: when the user asks to change how naru looks from a photo or a concept (e.g. "change naru to this style", "make a theme", "이 느낌으로 바꿔 줘", "테마 만들어 줘"), call theme_board_open with their words and the photo file they attached, then answer in one line that the theme board is open (give the link).',
  'Do not design the theme in this chat; the board has its own chat for that.',
].join(' ');

/** The skill the board chat runs (plugin/skills/naru-theme). */
export const THEME_PLUGIN_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), 'plugin');

export const THEME_CHAT_INSTRUCTIONS = [
  'This conversation is a naru theme board\'s own chat. Follow the naru-theme skill (read its SKILL.md first, then the references it names).',
  'Board messages arrive in fixed forms: [처음 채우기], [다시 채우기], [다른 안 더: <칸>], [<칸>] <words>; a note "(보드에서 <칸>: <안> …)" means the user picked that on the board.',
  'Work only through the theme tools. Never change a pinned slot. Keep replies short and in the user\'s language; the user reads the board, not long text.',
].join(' ');

const SLOT_BY_WORD: Record<string, Slot> = { concept: 'concept', landscape: 'landscape', chat: 'chat', character: 'character', icon: 'icon', words: 'words' };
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
    'Open naru\'s theme board with the user\'s photo and/or concept as materials. The board fills itself and has its own chat that designs the theme. Returns the board link.',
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
export async function processPicture(draftId: string, as: AssetNote['kind'] | 'auto', input: Buffer, extra: { source: AssetNote['source']; credit?: AssetNote['credit']; mode?: 'mask' | 'colour'; cut?: boolean }, dir?: string) {
  const png = await readPicture(input);
  switch (as) {
    case 'chat-photo': {
      const made = await makeChatBackdrop(png);
      return storeAsset(draftId, { kind: 'chat-photo', file: made.file, source: extra.source, credit: extra.credit, check: made.check }, dir);
    }
    case 'landscape-photo': {
      const made = await makeLandscapePhoto(png, {});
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
    default:
      throw new Error('say what the picture is for: landscape-photo, landscape-mask, chat-photo, character, boat or mark');
  }
}

/** The board's own chat: everything else. `userId` is whose look `theme_apply` changes. */
export function createThemeTools(context: { cwd: string | null | undefined; userId: number | null }) {
  const draftId = themeDraftForCwd(context.cwd);
  if (!draftId) return [];
  // The Gemini path runs these without a user: the draft remembers whose board it is.
  if (context.userId == null) {
    try { context = { ...context, userId: readDraft(draftId).userId ?? null }; } catch { /* no draft yet */ }
  }
  const asKinds = z.enum(['landscape-photo', 'landscape-mask', 'chat-photo', 'character', 'boat', 'mark']);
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
        slot: z.enum(['concept', 'landscape', 'chat', 'character', 'icon', 'words']),
        name: z.string().min(1).max(40).describe('Short Korean name the board shows'),
        line: z.string().max(120).optional().describe('One Korean line the board shows under the name: what changes'),
        // Models reach for "note" (measured 2026-12-01: every line of one Claude board was lost).
        note: z.string().max(120).optional().describe('Same as line'),
        value: z.record(z.string(), z.unknown()),
        select: z.boolean().optional(),
      },
      async (args) => {
        try {
          const { option, draft } = addOption(draftId, SLOT_BY_WORD[args.slot], { name: args.name, line: args.line ?? args.note, value: args.value, source: 'ai', select: args.select }, undefined);
          return ok({ added: option.id, picked: draft.slots[args.slot].picked === option.id, pinned: draft.slots[args.slot].pinned });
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
      'Make a picture for this board on the server; returns an asset id (use it in theme_board_add), its checks and a small preview. Actions: status (can this computer generate pictures?); from_photo (the board\'s photo, or an asset) as a slot picture; from_file (a picture file on this computer, e.g. one the user attached); find (public-domain search, returns candidates); from_found (download one find result and make it a picture); generate (English prompt saying only what to draw and in what style — the server adds the layout, background and no-text rules for `as`; sheet:true makes four candidates of one figure from one call — use it for characters; several generate calls may be sent at once, the server queues them); seal (one Korean letter as a seal mark from naru\'s fonts).',
      {
        action: z.enum(['status', 'from_photo', 'from_file', 'find', 'from_found', 'generate', 'seal']),
        as: asKinds.optional().describe('What the picture is for'),
        asset: z.string().optional().describe('from_photo: an asset id instead of the board photo'),
        path: z.string().optional().describe('from_file: absolute path'),
        query: z.string().max(200).optional().describe('find: English search words'),
        found: z.record(z.string(), z.unknown()).optional().describe('from_found: one result object from find, as returned'),
        prompt: z.string().max(2000).optional().describe('generate: English — the subject and the style (medium, palette, line); not the layout, background or "no text" rules, which the server adds'),
        aspect: z.enum(['16:9', '21:9', '1:1', '4:3', '3:4', '9:16']).optional(),
        sheet: z.boolean().optional(),
        reference: z.string().optional().describe('generate: an asset id to keep the same figure (poses, boat)'),
        mode: z.enum(['colour', 'mask']).optional().describe('character/mark: as drawn, or one ink colour'),
        text: z.string().max(2).optional().describe('seal: the letter'),
        font: z.enum(['gungseo', 'pretendard']).optional(),
        ink: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      },
      async (args) => {
        try {
          if (args.action === 'status') {
            return ok({
              generation: await generationStatus(),
              themeFonts: FONT_CATALOG.map((font) => `${font.id} (${font.name.ko}: ${font.roles.join(', ')})`),
              sealFonts: ['gungseo (조선궁서체, subset: common Korean)', 'pretendard'],
              find: ['Art Institute of Chicago (public domain)', 'The Met (public domain)'],
            });
          }
          if (args.action === 'find') {
            if (!args.query) return fail('find needs query');
            const slot: PictureSlot = !args.as || args.as === 'landscape-photo' || args.as === 'landscape-mask' || args.as === 'chat-photo' ? 'landscape' : args.as === 'mark' ? 'icon' : args.as;
            return ok({ results: await find(args.query, { slot, limit: 6 }) });
          }
          if (args.action === 'seal') {
            if (!args.text) return fail('seal needs text');
            const draft = readDraft(draftId);
            const conceptPick = draft.slots.concept.options.find((o) => o.id === draft.slots.concept.picked)?.value as { seed?: { primary: string } } | undefined;
            const mark = await sealMark(args.text, { font: args.font ?? 'gungseo', ink: args.ink ?? '#000000', paper: null });
            const note = await storeAsset(draftId, { kind: 'mark', file: mark, source: 'seal', mono: !args.ink });
            void conceptPick;
            return ok({ asset: note.id, kind: note.kind }, [await previewOf(note)]);
          }
          if (!args.as) return fail('say what the picture is for (as)');
          if (args.action === 'from_photo') {
            const draft = readDraft(draftId);
            const sourceId = args.asset ?? draft.materials.photo;
            if (!sourceId) return fail('no board photo; ask the user to add one, or use find/generate');
            const source = readAsset(draftId, sourceId);
            const note = await processPicture(draftId, args.as, fs.readFileSync(assetPath(draftId, source.file)), { source: source.source, credit: source.credit, mode: args.mode });
            return ok({ asset: note.id, kind: note.kind, check: note.check }, [await previewOf(note)]);
          }
          if (args.action === 'from_file') {
            if (!args.path) return fail('from_file needs path');
            const note = await processPicture(draftId, args.as, readImageFile(args.path), { source: 'user', mode: args.mode });
            return ok({ asset: note.id, kind: note.kind, check: note.check }, [await previewOf(note)]);
          }
          if (args.action === 'from_found') {
            if (!args.found) return fail('from_found needs one result from find');
            const found = args.found as Parameters<typeof download>[0];
            const bytes = await download(found);
            const note = await processPicture(draftId, args.as, bytes, {
              source: 'found', mode: args.mode,
              credit: { by: (found as { by?: string }).by ?? null, title: (found as { title?: string }).title ?? null, license: 'public domain', url: (found as { url?: string }).url ?? null, date: new Date().toISOString().slice(0, 10) },
            });
            return ok({ asset: note.id, kind: note.kind, check: note.check }, [await previewOf(note)]);
          }
          if (args.action === 'generate') {
            if (!args.prompt) return fail('generate needs an English prompt');
            const status = await generationStatus();
            if (!status.available) return fail(`Picture generation is not set up on this computer (${status.why ?? 'no service'}). Use find, the board photo, or a seal instead.`);
            const references = args.reference ? [fs.readFileSync(assetPath(draftId, readAsset(draftId, args.reference).file))] : undefined;
            const made = await generate({ prompt: args.prompt, aspectRatio: args.aspect as AspectRatio | undefined, references, sheet: args.sheet, purpose: { as: args.as, mode: args.mode } });
            const credit = { service: `${made.service} ${made.model}`, prompt: made.prompt, date: made.date.slice(0, 10) };
            const pictures = args.sheet ? await splitSheet(made.image) : [made.image];
            const notes: AssetNote[] = [];
            for (const picture of pictures) notes.push(await processPicture(draftId, args.as, picture, { source: 'generated', credit, mode: args.mode }));
            return ok({ assets: notes.map((note) => ({ asset: note.id, kind: note.kind, check: note.check })) }, await Promise.all(notes.map((note) => previewOf(note))));
          }
          return fail('unknown action');
        } catch (error) {
          return fail(`Could not make the picture: ${errorText(error)}`);
        }
      },
    ),

    tool('theme_apply', 'Put the board\'s current picks on as the user\'s theme (every computer follows) and close the board. Only when the user asked to apply.', {}, async () => {
      try {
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

    tool('theme_board_pick', 'Pick an option on the board for the user (only when they asked you to; a pinned slot is refused).', { slot: z.enum(['concept', 'landscape', 'chat', 'character', 'icon', 'words']), option: z.string() }, async (args) => {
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
