import path from 'node:path';

import express from 'express';

import { acceptedEncodings } from '@/shared/precompressed-static.js';
import { ART_SLOTS, resolveScenes } from '../../../shared/themeSlots.js';
import type { ArtSlot } from '../../../shared/themeSlots.js';
import { appIconFor, packIconSpec } from './theme.appicon.js';
import { artPath, packArtInfo, runnerAssetPath } from './theme.art.js';
import { computeThemeColors } from './theme.colors.js';
import { listPacks, packCss, packTerminal, readPack, themesDir } from './theme.packs.js';
import type { ThemePack } from './theme.packs.js';
import { listPackFiles, packFilePath } from './theme.sync.js';
import { compressedFontCopy, fontFilePath, fontStatus, fontsDir, installFont } from './theme.fonts.js';

/**
 * naru (docs/specs/theming.md §1, P0a · P0b): mounted at /api/theme.
 * GET /packs — the theme packs on this computer (+ folders that failed the check, with why).
 * GET /packs/:id/style — one pack's computed CSS, its base look, scenes, words, what its
 *   pictures are like, and the contrast it reached.
 * GET /packs/:id/art/:slot — one picture (landscape · boat · character · characterSmall).
 * GET /packs/:id/files, /packs/:id/file?path= — the pack as files, for the other computers' copies (P1).
 *
 * `fetchMissing` (a computer that is not the hub): a pack this computer lacks is
 * copied from the hub before the answer, so a page never waits ten minutes for it.
 */
/** One pack's style answer: computed CSS, terminal colours, scenes, words, pictures, checks. */
export async function packStyleAnswer(dir: string, pack: ThemePack) {
  const colors = computeThemeColors(pack.seed, pack.overrides);
  const { info: art, problems } = await packArtInfo(dir, pack, colors);
  return {
    id: pack.id,
    name: pack.name,
    base: pack.base,
    first: pack.seed.first,
    css: packCss(pack, colors, art),
    // A pack on its base look's colours: the page uses that look's terminal, the phone that look's colours.
    terminal: pack.colors === 'base' ? null : packTerminal(colors),
    colors: pack.colors ?? 'own',
    scenes: resolveScenes(pack.base, pack.scenes),
    words: pack.words,
    fonts: pack.fonts,
    art,
    runner: pack.runner ?? null,
    icon: packIconSpec(pack.id, dir) !== null,
    checks: colors.checks,
    problems,
    // naru (theming P5): the colours as values, for clients that do not read CSS (the Android app).
    ...(pack.colors === 'base' ? {} : { tokens: { light: { ...colors.light.tokens, river: colors.light.river }, dark: { ...colors.dark.tokens, river: colors.dark.river } } }),
  };
}

export function createThemeRouter(options: { dir?: () => string; fetchMissing?: (id: string) => Promise<boolean>; fontsDir?: () => string } = {}): express.Router {
  const router = express.Router();
  const dir = options.dir ?? (() => themesDir());
  const fontDir = options.fontsDir ?? (() => fontsDir());
  const readOrFetch = async (id: string) => {
    try {
      return readPack(id, dir());
    } catch (error) {
      if (options.fetchMissing && await options.fetchMissing(id)) return readPack(id, dir());
      throw error;
    }
  };

  router.get('/packs', (_request, response) => {
    response.json(listPacks(dir()));
  });

  router.get('/packs/:id/style', async (request, response) => {
    let pack;
    try {
      pack = await readOrFetch(String(request.params.id));
    } catch (error) {
      response.status(404).json({ error: error instanceof Error ? error.message : String(error) });
      return;
    }
    try {
      response.json(await packStyleAnswer(dir(), pack));
    } catch (error) {
      response.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/packs/:id/art/:slot', async (request, response) => {
    const slot = String(request.params.slot);
    if (!(ART_SLOTS as readonly string[]).includes(slot)) {
      response.status(404).json({ error: 'unknown picture slot' });
      return;
    }
    try {
      const pack = await readOrFetch(String(request.params.id));
      const full = artPath(dir(), pack, slot as ArtSlot);
      response.type(full.endsWith('.png') ? 'image/png' : 'image/webp');
      response.setHeader('Cache-Control', 'private, max-age=3600');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.sendFile(full);
    } catch (error) {
      response.status(404).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/packs/:id/runner-asset', async (request, response) => {
    const file = String(request.query.path ?? '');
    try {
      const pack = await readOrFetch(String(request.params.id));
      const full = runnerAssetPath(dir(), pack, file);
      response.type(full.endsWith('.png') ? 'image/png' : 'image/webp');
      response.setHeader('Cache-Control', 'private, max-age=3600');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.sendFile(full);
    } catch (error) {
      response.status(404).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/packs/:id/icon', async (request, response) => {
    try {
      const pack = await readOrFetch(String(request.params.id));
      const icon = await appIconFor(pack.id, dir());
      if (!icon) {
        response.status(404).json({ error: 'the theme uses naru\'s own icon' });
        return;
      }
      response.type('image/png');
      response.setHeader('Cache-Control', 'private, max-age=3600');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('X-Naru-Icon-Version', icon.version);
      response.sendFile(path.join(icon.folder, 'png-256.png'));
    } catch (error) {
      response.status(404).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // Fonts (2026-12-01): the catalog's install state, a download, and the files themselves.
  router.get('/fonts', (_request, response) => {
    response.json({ fonts: fontStatus(fontDir()) });
  });
  router.post('/fonts/:id/install', async (request, response) => {
    try {
      await installFont(String(request.params.id), { dir: fontDir() });
      response.json({ installed: true });
    } catch (error) {
      response.status((error as { statusCode?: number }).statusCode ?? 502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  router.get('/fonts/:id/:file', async (request, response) => {
    try {
      const full = await fontFilePath(String(request.params.id), String(request.params.file), { dir: fontDir() });
      response.type('font/ttf');
      response.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
      response.setHeader('Vary', 'Accept-Encoding');
      // naru (startup-speed S5): the Brotli/gzip copy when it exists (13.8 MB → 1.5 MB for the kitty theme).
      const copy = request.headers.range ? null : compressedFontCopy(full, acceptedEncodings(request.headers['accept-encoding']));
      if (copy) {
        response.setHeader('Content-Encoding', copy.encoding);
        response.sendFile(copy.path, { acceptRanges: false });
        return;
      }
      response.sendFile(full);
    } catch (error) {
      response.status((error as { statusCode?: number }).statusCode ?? 502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/packs/:id/files', (request, response) => {
    try {
      response.json({ files: listPackFiles(String(request.params.id), dir()) });
    } catch (error) {
      response.status(404).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/packs/:id/file', (request, response) => {
    const full = packFilePath(String(request.params.id), String(request.query.path ?? ''), dir());
    if (!full) {
      response.status(404).json({ error: 'not a file of this pack' });
      return;
    }
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.type(full.endsWith('.json') ? 'application/json' : full.endsWith('.png') ? 'image/png' : 'image/webp');
    response.sendFile(full);
  });

  return router;
}
