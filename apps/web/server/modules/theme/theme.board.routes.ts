import fs from 'node:fs';
import path from 'node:path';

import express from 'express';

import { normalizePreviewDevice, normalizePreviewState, renderDeckPreview, resolveDeckThemeOfPack } from '@/modules/deck/deck.theme.js';
import { deckStatus, noteDeckThemeChanged, writeDeckSettings } from '@/modules/deck/deck.service.js';
import { resolveOwnerLanguage, resolveUserLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { APP_ICON_FILES, appIconFor } from './theme.appicon.js';
import type { AppIconFile } from './theme.appicon.js';
import { artPath, runnerAssetPath } from './theme.art.js';
import { readBoardChat, sendBoardMessage } from './theme.chat.js';
import type { BoardMessage } from './theme.chat.js';
import {
  SLOTS, addOption, applyDraft, assetPath, colorVariants, conceptSummary, createDraft, deleteDraft, deleteKeptBoardsForPack, draftHasOptions, draftPackDir, listDrafts, pickOption, readAsset, readDraft,
  packName, photoPalette, refillConcept, seedsFromPalette, setPinned, storeAsset, undoDraft, updateDraftDeck, updateDraftInfo,
} from './theme.drafts.js';
import type { CharacterValue, ConceptValue, Draft, Slot } from './theme.drafts.js';
import { cropDeckStrip, generate, generationStatus, splitDeckTiles } from './theme.generate.js';
import { recentPictureFailures, retryPictureFailure, runningPictureJobs, runningPictures } from './theme.jobs.js';
import { readPicture, sealMark } from './theme.images.js';
import { deleteCustomPack, readPack, themesDir } from './theme.packs.js';
import { packStyleAnswer } from './theme.routes.js';
import { boardExtras, processPicture } from './theme.tools.js';
import { ART_SLOTS } from '../../../shared/themeSlots.js';
import type { ArtSlot } from '../../../shared/themeSlots.js';

/**
 * naru (docs/specs/theming.md §3, P3 · P4): the theme board's routes, mounted at /api/theme.
 *
 * Drafts live on the hub (§3.7). On another computer `forward` passes every
 * /drafts and /generation request to the hub as it is; the app icon is made
 * here, from this computer's copy of the pack.
 *
 *   GET    /drafts                       open drafts
 *   POST   /drafts                       { concept?, photo? (base64), basedOn?, startFrom?, model?, ai? } → new draft, filled by the server
 *   GET    /drafts/:id                   the draft + concept colour chips + its pictures + chat link
 *   PATCH  /drafts/:id                   { name?, concept?, model? }
 *   POST   /drafts/:id/pick | /pin | /undo | /photo | /refill | /more | /ask | /chat
 *   POST   /drafts/:id/own | /upload | /seal   the user's own option, picture or seal, made without the AI (picked and pinned)
 *   GET    /drafts/:id/chat              the side chat as the board shows it
 *   GET    /drafts/:id/style, /art/:slot the composed pack, like a pack's (the preview wears it)
 *   GET    /drafts/:id/assets/:file      a picture of the draft (option thumbnails)
 *   POST   /drafts/:id/apply             composed pack → themes folder; returns its id (the page sets the look)
 *   DELETE /drafts/:id
 *   GET    /generation                   can this hub make pictures
 *   GET    /app-icon, /app-icon/:file    the icon of the theme in use (desktop app)
 */
export function createThemeBoardRouter(options: {
  dir?: () => string;
  /** The look in use for this request's user (shared preferences), for the app icon. */
  currentLook: (request: express.Request) => Promise<string | null>;
  userIdOf: (request: express.Request) => number | null;
  /** Not the hub: send this request to the hub and answer with its reply. Returns false on the hub. */
  forward?: (request: express.Request, response: express.Response) => Promise<boolean>;
}): express.Router {
  const router = express.Router();
  const dir = options.dir ?? (() => themesDir());
  const fail = (response: express.Response, error: unknown) => {
    const status = (error as { statusCode?: number })?.statusCode ?? 400;
    response.status(status).json({ error: error instanceof Error ? error.message : String(error) });
  };
  const slotOf = (value: unknown): Slot => {
    if (!SLOTS.includes(value as Slot)) throw new Error('unknown slot');
    return value as Slot;
  };
  const decodePhoto = (value: unknown): Buffer | null => {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'string') throw new Error('photo must be base64');
    const base64 = value.replace(/^data:[^;]+;base64,/, '');
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length > 40 * 1024 * 1024) throw new Error('photo larger than 40 MB');
    return bytes;
  };

  /** The draft as the board shows it. */
  const view = (draft: Draft) => {
    const assets: Record<string, unknown> = {};
    for (const slot of SLOTS) {
      for (const option of draft.slots[slot].options) {
        const value = option.value as { assetId?: string; boatAssetId?: string };
        for (const id of [value.assetId, value.boatAssetId]) {
          if (id && !assets[id]) { try { assets[id] = readAsset(draft.id, id, dir()); } catch { /* gone */ } }
        }
      }
    }
    if (draft.materials.photo) { try { assets[draft.materials.photo] = readAsset(draft.id, draft.materials.photo, dir()); } catch { /* gone */ } }
    const concepts = Object.fromEntries(draft.slots.concept.options.map((option) => [option.id, conceptSummary(option.value as ConceptValue)]));
    // Six other colourings of the picked concept, ready to press (no AI).
    const picked = draft.slots.concept.options.find((option) => option.id === draft.slots.concept.picked);
    const variants = picked ? colorVariants(picked.value as ConceptValue).map((variant, index) => ({ index, name: variant.name, line: variant.line, chip: conceptSummary(variant.value) })) : [];
    // theme-pictures §4-D/F: pictures being made now (per-slot jobs + total count) and who draws them.
    return { draft, assets, concepts, variants, basedOnName: packName(draft.basedOn, dir()), pictures: { running: runningPictures(draft.id), jobs: runningPictureJobs(draft.id), failed: recentPictureFailures(draft.id), service: pictureService } };
  };
  // Which picture service the board names ("그림은 Antigravity가 그려요"); refreshed in the background, never blocking a view.
  let pictureService: { service: string | null; label: string | null } = { service: null, label: null };
  const refreshPictureService = () => { void generationStatus().then((state) => { pictureService = { service: state.available ? state.service : null, label: state.available ? state.label ?? null : null }; }).catch(() => undefined); };
  refreshPictureService();
  setInterval(refreshPictureService, 5 * 60_000).unref?.();

  // Not the hub: drafts, generation and custom-pack deletion live there.
  router.use(['/drafts', '/generation'], async (request, response, next) => {
    if (options.forward && await options.forward(request, response)) return;
    next();
  });

  router.delete('/packs/:id', async (request, response) => {
    try {
      if (options.forward && await options.forward(request, response)) return;
      const id = String(request.params.id);
      deleteCustomPack(id, dir());
      deleteKeptBoardsForPack(id, dir());
      const activeLook = await options.currentLook(request);
      const switchedTo = activeLook === id ? 'sumuk' : null;
      if (switchedTo) {
        noteDeckThemeChanged(switchedTo);
      }
      response.json({ deleted: true, switchedTo });
    } catch (error) {
      fail(response, error);
    }
  });

  router.get('/drafts', (_request, response) => {
    response.json({ drafts: listDrafts(dir()) });
  });

  router.post('/drafts', async (request, response) => {
    try {
      const body = request.body ?? {};
      const raw = decodePhoto(body.photo);
      const photo = raw ? await readPicture(raw, typeof body.photoName === 'string' ? body.photoName : undefined) : null;
      const userId = options.userIdOf(request);
      const draft = await createDraft({
        concept: typeof body.concept === 'string' ? body.concept : '', photo, basedOn: typeof body.basedOn === 'string' ? body.basedOn : null,
        startFrom: typeof body.startFrom === 'string' ? body.startFrom : null,
        model: typeof body.model === 'string' ? body.model : null, provider: typeof body.provider === 'string' ? body.provider : null, userId,
      }, boardExtras(), dir());
      if (body.ai !== false && draft.model && !draft.reopened && userId != null) await sendBoardMessage(draft.id, userId, { kind: 'first' }, dir());
      response.status(201).json(view(readDraft(draft.id, dir())));
    } catch (error) {
      fail(response, error);
    }
  });

  router.get('/drafts/:id', (request, response) => {
    try {
      response.json(view(readDraft(String(request.params.id), dir())));
    } catch (error) {
      fail(response, error);
    }
  });

  router.patch('/drafts/:id', (request, response) => {
    try {
      const body = request.body ?? {};
      response.json(view(updateDraftInfo(String(request.params.id), { name: body.name, concept: body.concept, model: body.model, provider: body.provider, fonts: body.fonts, photoForPictures: typeof body.photoForPictures === 'boolean' ? body.photoForPictures : undefined }, dir())));
    } catch (error) {
      fail(response, error);
    }
  });

  router.post('/drafts/:id/pick', (request, response) => {
    try {
      response.json(view(pickOption(String(request.params.id), slotOf(request.body?.slot), String(request.body?.option ?? ''), { by: 'user' }, dir())));
    } catch (error) {
      fail(response, error);
    }
  });

  /** A colour variant of the picked concept becomes an option and goes on (like a pick: pinned, noted for the chat). */
  router.post('/drafts/:id/variant', (request, response) => {
    try {
      const id = String(request.params.id);
      const draft = readDraft(id, dir());
      const picked = draft.slots.concept.options.find((option) => option.id === draft.slots.concept.picked);
      const variant = picked ? colorVariants(picked.value as ConceptValue)[Number(request.body?.index)] : undefined;
      if (!picked || !variant) throw Object.assign(new Error('no such variant'), { statusCode: 404 });
      const { option } = addOption(id, 'concept', { name: `${picked.name} · ${variant.name}`.slice(0, 40), line: variant.line, value: variant.value, source: 'server' }, dir());
      response.json(view(pickOption(id, 'concept', option.id, { by: 'user' }, dir())));
    } catch (error) {
      fail(response, error);
    }
  });

  router.post('/drafts/:id/pin', (request, response) => {
    try {
      response.json(view(setPinned(String(request.params.id), slotOf(request.body?.slot), Boolean(request.body?.pinned), dir())));
    } catch (error) {
      fail(response, error);
    }
  });

  router.post('/drafts/:id/undo', (request, response) => {
    try {
      const draft = undoDraft(String(request.params.id), dir());
      if (!draft) { response.status(409).json({ error: 'nothing to undo' }); return; }
      response.json(view(draft));
    } catch (error) {
      fail(response, error);
    }
  });

  /** Materials row: put in, change or take out the photo. Taking it out drops the "올린 사진" landscape pick (§3.5). */
  router.post('/drafts/:id/photo', async (request, response) => {
    try {
      const id = String(request.params.id);
      const raw = decodePhoto(request.body?.photo);
      const draft = readDraft(id, dir());
      const lang = resolveUserLanguage(options.userIdOf(request));
      const uploadedNames = new Set(['올린 사진', 'Uploaded photo', tr(lang, 'theme.uploadedPhoto')]);
      const photoSeedNames = new Set([
        '사진에 가깝게', '차분하게', '진하게',
        'Close to photo', 'Calmer', 'Deeper',
        tr(lang, 'theme.seedPhotoClose'), tr(lang, 'theme.seedPhotoCalm'), tr(lang, 'theme.seedPhotoDeep'),
      ]);
      if (!raw) {
        draft.materials.photo = null;
        const landscape = draft.slots.landscape;
        const current = landscape.options.find((option) => option.id === landscape.picked);
        landscape.options = landscape.options.filter((option) => !uploadedNames.has(option.name));
        if (current && (current.value as { kind?: string }).kind === 'asset' && uploadedNames.has(current.name)) {
          landscape.picked = landscape.options.find((option) => (option.value as { kind?: string }).kind === 'base')?.id ?? landscape.options[0]?.id ?? null;
        }
        // On a fresh board before AI starts, removing the photo clears the server-extracted photo palettes too.
        if (!draft.basedOn && !draft.from && !draft.startedFrom && !draft.chatSessionId && !draft.slots.concept.pinned) {
          draft.slots.concept.options = draft.slots.concept.options.filter((option) => !(option.source === 'server' && photoSeedNames.has(option.name)));
          if (!draft.slots.concept.options.some((option) => option.id === draft.slots.concept.picked)) {
            draft.slots.concept.picked = draft.slots.concept.options[0]?.id ?? null;
          }
        }
      } else {
        const png = await readPicture(raw);
        const note = await storeAsset(id, { kind: 'photo', file: png, source: 'user' }, dir());
        draft.materials.photo = note.id;
        const made = await boardExtras().landscapePhoto(png);
        const landscapeNote = await storeAsset(id, { kind: 'landscape-photo', file: made.file, source: 'user', check: made.check }, dir());
        draft.slots.landscape.options = draft.slots.landscape.options.filter((option) => !uploadedNames.has(option.name));
        const uploadedOpt = { id: `o${landscapeNote.id.slice(1, 9)}`, name: tr(lang, 'theme.uploadedPhoto'), line: tr(lang, 'theme.uploadedPhotoLine'), value: { kind: 'asset' as const, assetId: landscapeNote.id, mode: 'photo' as const }, source: 'server' as const, createdAt: new Date().toISOString() };
        draft.slots.landscape.options.unshift(uploadedOpt);
        if (!draft.slots.landscape.pinned) draft.slots.landscape.picked = uploadedOpt.id;
        // The photo's own colours too, unless the user pinned the colours (an empty board gets its photo here).
        if (!draft.slots.concept.pinned) {
          draft.slots.concept.options = draft.slots.concept.options.filter((option) => !(option.source === 'server' && photoSeedNames.has(option.name)));
          const added = seedsFromPalette(await photoPalette(png), lang).map((seed, index) => ({ id: `o${landscapeNote.id.slice(1, 8)}${index}`, name: seed.name, line: seed.line, value: seed.value, source: 'server' as const, createdAt: new Date().toISOString() }));
          draft.slots.concept.options.push(...added);
          if (added[0]) draft.slots.concept.picked = added[0].id;
        }
      }
      const { saveDraft } = await import('./theme.drafts.js');
      saveDraft(draft, { dir: dir(), undoable: true });
      response.json(view(readDraft(id, dir())));
    } catch (error) {
      fail(response, error);
    }
  });

  // ── Editing a slot by hand (2026-12-01; requirement: most of a theme can be changed in its own edit slots) ──
  // Each makes an option of the user's own, puts it on and pins the slot (like a pick), so the AI keeps it.
  const putOn = (id: string, slot: Slot, input: { name: string; line?: string; value: unknown }) => {
    const { option } = addOption(id, slot, { ...input, source: 'user' }, dir());
    return view(pickOption(id, slot, option.id, { by: 'user' }, dir()));
  };

  /** A value written on the board: the concept's colours, the words, an icon's tile, "그림 없이". */
  router.post('/drafts/:id/own', (request, response) => {
    try {
      const body = request.body ?? {};
      const slot = slotOf(body.slot);
      const name = String(body.name ?? '').trim().slice(0, 40) || tr(resolveUserLanguage(options.userIdOf(request)), 'theme.customEdit');
      response.json(putOn(String(request.params.id), slot, { name, line: typeof body.line === 'string' ? body.line.slice(0, 120) : undefined, value: body.value }));
    } catch (error) {
      fail(response, error);
    }
  });

  /** The user's own picture for a picture slot, made fit for it by the server. */
  const uploadMeta = (slot: Slot, lang: string): { as: 'landscape-photo' | 'chat-photo' | 'character' | 'runner-sheet' | 'mark'; name: string; line: string } | undefined => {
    switch (slot) {
      case 'landscape': return { as: 'landscape-photo', name: tr(lang, 'theme.myPhoto'), line: tr(lang, 'theme.myPhotoLandscapeLine') };
      case 'chat': return { as: 'chat-photo', name: tr(lang, 'theme.myPhoto'), line: tr(lang, 'theme.myPhotoChatLine') };
      case 'character': return { as: 'character', name: tr(lang, 'theme.myDrawing'), line: tr(lang, 'theme.myDrawingCharacterLine') };
      case 'runner': return { as: 'runner-sheet', name: tr(lang, 'theme.myDrawing'), line: tr(lang, 'theme.myRunnerLine') };
      case 'icon': return { as: 'mark', name: tr(lang, 'theme.myDrawing'), line: tr(lang, 'theme.myDrawingIconLine') };
      default: return undefined;
    }
  };
  router.post('/drafts/:id/upload', async (request, response) => {
    try {
      const id = String(request.params.id);
      const slot = slotOf(request.body?.slot);
      const kind = uploadMeta(slot, resolveUserLanguage(options.userIdOf(request)));
      if (!kind) throw new Error('this slot takes no picture');
      const raw = decodePhoto(request.body?.photo);
      if (!raw) throw new Error('a picture to put in');
      const note = await processPicture(id, kind.as, raw, { source: 'user', mode: 'colour' }, dir());
      const value = slot === 'landscape' ? { kind: 'asset', assetId: note.id, mode: 'photo' }
        : slot === 'chat' ? { kind: 'asset', assetId: note.id }
          : slot === 'character' ? { kind: 'asset', assetId: note.id, mode: 'colour' }
            : slot === 'runner' ? { kind: 'asset', assetId: note.id, frames: note.frames ?? 6, frameWidth: note.frameWidth ?? 180, frameHeight: note.frameHeight ?? 132 }
              : { mark: 'asset', assetId: note.id, tile: 'background' };
      response.json(putOn(id, slot, { name: kind.name, line: kind.line, value }));
    } catch (error) {
      fail(response, error);
    }
  });

  /** A seal of one or two letters for the icon, drawn by naru from its brush font. */
  router.post('/drafts/:id/seal', async (request, response) => {
    try {
      const id = String(request.params.id);
      const text = String(request.body?.text ?? '').trim();
      if (!text || [...text].length > 2) throw new Error('one or two letters');
      const mark = await sealMark(text, { font: 'gungseo', ink: '#000000', paper: null });
      const note = await storeAsset(id, { kind: 'mark', file: mark, source: 'seal', mono: true }, dir());
      const lang = resolveUserLanguage(options.userIdOf(request));
      response.json(putOn(id, 'icon', { name: tr(lang, 'theme.sealName', { text }), line: tr(lang, 'theme.sealLine'), value: { mark: 'asset', assetId: note.id, tile: 'background' } }));
    } catch (error) {
      fail(response, error);
    }
  });

  /** [이걸로 다시 채우기]: the server refills what it can at once, then the chat does the rest. */
  router.post('/drafts/:id/refill', async (request, response) => {
    try {
      const id = String(request.params.id);
      const draft = readDraft(id, dir());
      const photo = draft.materials.photo ? fs.readFileSync(assetPath(id, readAsset(id, draft.materials.photo, dir()).file, dir())) : null;
      await refillConcept(id, photo, dir());
      const userId = options.userIdOf(request);
      if (draft.model && userId != null) await sendBoardMessage(id, userId, { kind: 'refill' }, dir());
      response.json(view(readDraft(id, dir())));
    } catch (error) {
      fail(response, error);
    }
  });

  const chatRoute = (make: (body: Record<string, unknown>) => BoardMessage) => async (request: express.Request, response: express.Response) => {
    try {
      const id = String(request.params.id);
      const draft = readDraft(id, dir());
      const lang = resolveUserLanguage(options.userIdOf(request));
      if (!draft.model) { response.status(409).json({ error: tr(lang, 'theme.selectAiFirst') }); return; }
      const userId = options.userIdOf(request);
      if (userId == null) { response.status(401).json({ error: 'no user' }); return; }
      await sendBoardMessage(id, userId, make(request.body ?? {}), dir());
      response.json(view(readDraft(id, dir())));
    } catch (error) {
      fail(response, error);
    }
  };
  router.post('/drafts/:id/first', chatRoute(() => ({ kind: 'first' })));
  router.post('/drafts/:id/more', chatRoute((body) => ({ kind: 'more', slot: slotOf(body.slot) })));
  router.post('/drafts/:id/ask', chatRoute((body) => ({ kind: 'ask', slot: slotOf(body.slot), text: String(body.text ?? '') })));
  router.post('/drafts/:id/chat', chatRoute((body) => ({ kind: 'free', text: String(body.text ?? '') })));

  router.get('/drafts/:id/chat', async (request, response) => {
    try {
      response.json(await readBoardChat(String(request.params.id), dir()));
    } catch (error) {
      fail(response, error);
    }
  });

  router.get('/drafts/:id/style', async (request, response) => {
    try {
      const draft = readDraft(String(request.params.id), dir());
      const packDir = draftPackDir(draft.id, dir());
      // The preview wears the draft under its own id, so it never mixes with an installed pack of the same name.
      const answer = await packStyleAnswer(packDir, readPack(draft.packId, packDir));
      response.json({ ...answer, draft: draft.id });
    } catch (error) {
      fail(response, error);
    }
  });

  router.get('/drafts/:id/art/:slot', (request, response) => {
    try {
      const slot = String(request.params.slot);
      if (!(ART_SLOTS as readonly string[]).includes(slot)) throw Object.assign(new Error('unknown picture slot'), { statusCode: 404 });
      const draft = readDraft(String(request.params.id), dir());
      const packDir = draftPackDir(draft.id, dir());
      const full = artPath(packDir, readPack(draft.packId, packDir), slot as ArtSlot);
      response.type(full.endsWith('.png') ? 'image/png' : 'image/webp');
      response.setHeader('Cache-Control', 'no-store');
      response.sendFile(full);
    } catch (error) {
      fail(response, error);
    }
  });

  router.get('/drafts/:id/runner-asset', (request, response) => {
    try {
      const file = typeof request.query.path === 'string' ? request.query.path : '';
      const draft = readDraft(String(request.params.id), dir());
      const packDir = draftPackDir(draft.id, dir());
      const full = runnerAssetPath(packDir, readPack(draft.packId, packDir), file);
      response.type(full.endsWith('.png') ? 'image/png' : 'image/webp');
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.sendFile(full);
    } catch (error) {
      fail(response, error);
    }
  });

  router.get('/drafts/:id/icon', async (request, response) => {
    try {
      const draft = readDraft(String(request.params.id), dir());
      const packDir = draftPackDir(draft.id, dir());
      const icon = await appIconFor(draft.packId, packDir);
      if (!icon) throw Object.assign(new Error('the theme uses naru\'s own icon'), { statusCode: 404 });
      response.type('image/png');
      response.setHeader('Cache-Control', 'no-store');
      response.sendFile(path.join(icon.folder, 'png-256.png'));
    } catch (error) {
      fail(response, error);
    }
  });

  router.get('/drafts/:id/assets/:file', (request, response) => {
    try {
      const file = String(request.params.file);
      if (!/^a[0-9a-f]{10}(-small)?\.(png|webp)$/.test(file)) throw Object.assign(new Error('not a picture of this draft'), { statusCode: 404 });
      const full = assetPath(String(request.params.id), file, dir());
      if (!fs.existsSync(full)) throw Object.assign(new Error('missing'), { statusCode: 404 });
      response.type(file.endsWith('.png') ? 'image/png' : 'image/webp');
      response.setHeader('Cache-Control', 'private, max-age=86400, immutable');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.sendFile(full);
    } catch (error) {
      fail(response, error);
    }
  });

  router.post('/drafts/:id/apply', (request, response) => {
    try {
      const draftId = String(request.params.id);
      const draft = readDraft(draftId, dir());
      if (!draftHasOptions(draft)) {
        response.status(409).json({ error: tr(resolveUserLanguage(options.userIdOf(request)), 'theme.emptyDraftApply') });
        return;
      }
      // theme-pictures §3-4: not while pictures for this board are still being made.
      const running = runningPictures(draftId);
      if (running > 0) {
        response.status(409).json({ error: tr(resolveUserLanguage(options.userIdOf(request)), 'theme.picturesInProgress', { count: running }) });
        return;
      }
      const id = applyDraft(draftId, dir());
      // The deck wears the theme too (deck.md §21): the board's "이대로 바꾸기" sets it to follow naru's theme.
      try { writeDeckSettings({ style: 'theme' }); } catch { /* no deck settings store: nothing to follow */ }
      noteDeckThemeChanged(id);
      response.json({ id });
    } catch (error) {
      fail(response, error);
    }
  });

  // The deck as this draft would dress it across supported devices & states (deck-universal §5.3).
  router.get('/drafts/:id/deck', async (request, response) => {
    try {
      const draft = readDraft(String(request.params.id), dir());
      const packDir = draftPackDir(draft.id, dir());
      const theme = await resolveDeckThemeOfPack(readPack(draft.packId, packDir), packDir);
      const page = Number.parseInt(String(request.query.page ?? '-1'), 10);
      const device = normalizePreviewDevice(request.query.device);
      const state = normalizePreviewState(request.query.state);
      const gen = await generationStatus().catch(() => ({ available: false }));
      const status = deckStatus();
      response.json({
        theme,
        deckConnected: status.connected,
        generationAvailable: gen.available,
        hasCustomStrip: Boolean(draft.deck?.stripAssetId),
        hasCustomTiles: Boolean(draft.deck?.tileAssetIds?.length),
        ...renderDeckPreview(theme, {
          night: request.query.night === '1',
          usagePage: Number.isInteger(page) ? page : -1,
          lang: resolveUserLanguage(options.userIdOf(request)),
          device,
          state,
        }),
      });
    } catch (error) {
      fail(response, error);
    }
  });

  // D3 (deck-universal §5.4): opt-in button-triggered deck artwork generation (21:9->8:1 strip, fixed 2x2 tiles, or reset to 0-cost auto derivation).
  router.post('/drafts/:id/deck-art', async (request, response) => {
    try {
      const id = String(request.params.id);
      const kind = String(request.body?.kind ?? '');
      if (kind !== 'strip' && kind !== 'tiles' && kind !== 'reset') {
        throw new Error('kind must be strip, tiles or reset');
      }
      if (kind === 'reset') {
        const updated = updateDraftDeck(id, { stripAssetId: null, stripNightAssetId: null, tileAssetIds: null }, dir());
        response.json(view(updated));
        return;
      }
      const gen = await generationStatus();
      if (!gen.available) {
        throw Object.assign(new Error(gen.why || 'image generation is not available on this computer'), { statusCode: 400 });
      }
      const draft = readDraft(id, dir());
      const conceptOpt = draft.slots.concept.options.find((o) => o.id === draft.slots.concept.picked)?.value as ConceptValue | undefined;
      const charOpt = draft.slots.character.options.find((o) => o.id === draft.slots.character.picked)?.value as CharacterValue | undefined;
      const references: Buffer[] = [];
      if (charOpt?.kind === 'asset' && charOpt.assetId) {
        try {
          const charNote = readAsset(id, charOpt.assetId, dir());
          const file = assetPath(id, charNote.file, dir());
          if (fs.existsSync(file)) references.push(fs.readFileSync(file));
        } catch { /* reference optional */ }
      }
      const themeDesc = [
        draft.name.en || draft.name.ko,
        draft.materials.concept,
        conceptOpt ? `palette ground ${conceptOpt.seed.ground}, primary ${conceptOpt.seed.primary}, accent ${conceptOpt.seed.accent}` : '',
      ].filter(Boolean).join('. ');

      if (kind === 'strip') {
        const prompt = `${themeDesc}. Wide cozy atmospheric illustration matching this theme${references.length ? ', featuring the reference character naturally in the scene' : ''}`;
        const made = await generate({ prompt, aspectRatio: '21:9', references, purpose: { as: 'deck-strip' } });
        const stripWebp = await cropDeckStrip(made.image);
        const note = await storeAsset(id, {
          kind: 'deck-strip',
          file: stripWebp,
          source: 'generated',
          credit: { service: made.service, prompt: made.prompt, date: made.date.slice(0, 10) },
        }, dir());
        const updated = updateDraftDeck(id, { stripAssetId: note.id }, dir());
        response.json(view(updated));
        return;
      }

      const prompt = `${themeDesc}. Four cohesive square mini-scenes matching this theme${references.length ? ', keeping the exact reference character' : ''}`;
      const made = await generate({ prompt, aspectRatio: '1:1', references, purpose: { as: 'deck-idle-tiles' } });
      const tiles = await splitDeckTiles(made.image);
      const notes = await Promise.all(tiles.map((file) => storeAsset(id, {
        kind: 'deck-tile',
        file,
        source: 'generated',
        credit: { service: made.service, prompt: made.prompt, date: made.date.slice(0, 10) },
      }, dir())));
      const updated = updateDraftDeck(id, { tileAssetIds: notes.map((n) => n.id) }, dir());
      response.json(view(updated));
    } catch (error) {
      fail(response, error);
    }
  });

  router.post('/drafts/:id/retry-picture', (request, response) => {
    try {
      const id = String(request.params.id);
      readDraft(id, dir());
      const failureId = String(request.body?.failureId ?? '');
      if (!failureId || !retryPictureFailure(id, failureId)) {
        throw Object.assign(new Error('cannot retry that picture'), { statusCode: 404 });
      }
      response.json(view(readDraft(id, dir())));
    } catch (error) {
      fail(response, error);
    }
  });

  router.delete('/drafts/:id', (request, response) => {
    try {
      readDraft(String(request.params.id), dir());
      deleteDraft(String(request.params.id), dir());
      response.json({ deleted: true });
    } catch (error) {
      fail(response, error);
    }
  });

  router.get('/generation', async (_request, response) => {
    response.json(await generationStatus());
  });

  router.get('/app-icon', async (request, response) => {
    try {
      const icon = await appIconFor(await options.currentLook(request), dir());
      response.json({ version: icon?.version ?? null });
    } catch (error) {
      fail(response, error);
    }
  });

  router.get('/app-icon/:file', async (request, response) => {
    try {
      const file = String(request.params.file) as AppIconFile;
      if (!Object.hasOwn(APP_ICON_FILES, file)) throw Object.assign(new Error('unknown icon file'), { statusCode: 404 });
      const icon = await appIconFor(await options.currentLook(request), dir());
      if (!icon) throw Object.assign(new Error('the theme uses naru\'s own icon'), { statusCode: 404 });
      response.type(file.endsWith('.ico') ? 'image/x-icon' : 'image/png');
      response.setHeader('X-Naru-Icon-Version', icon.version);
      response.sendFile(path.join(icon.folder, file));
    } catch (error) {
      fail(response, error);
    }
  });

  return router;
}
