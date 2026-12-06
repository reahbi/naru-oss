/**
 * naru (startup-speed S4, 2026-12-02): writes a Brotli (`.br`) and a gzip
 * (`.gz`) copy next to every compressible file of a client build, so the
 * server can send the small copy to browsers that accept it
 * (server/shared/precompressed-static.ts). The 5.5 MB the first screen loads
 * becomes about 1.2 MB — what another computer, or any screen after a
 * `build:client` deploy, downloads again.
 *
 * Runs as the last step of `vite build` (see vite.config.js), so every build —
 * the hub's and each computer's own update — ships its compressed copies.
 * Node's own zlib: no extra dependency. Mac and Windows alike.
 *
 *   node scripts/precompress-assets.mjs [dist/assets]   # by hand
 */
import { readdir, readFile, rm, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

/** Text-like files worth compressing. Fonts in woff/woff2 and images are compressed already. */
export const PRECOMPRESSED_EXTENSIONS = new Set(['.js', '.mjs', '.css', '.svg', '.json', '.ttf', '.otf', '.eot', '.html', '.txt']);
/** Below this a compressed copy saves less than a packet. */
const MIN_BYTES = 1024;

export async function precompressDirectory(directory) {
  const started = Date.now();
  let names;
  try {
    names = await readdir(directory);
  } catch {
    return { files: 0, before: 0, after: 0, ms: 0 };
  }
  const targets = names.filter((name) => PRECOMPRESSED_EXTENSIONS.has(path.extname(name).toLowerCase()));
  let before = 0;
  let after = 0;
  let files = 0;
  await Promise.all(targets.map(async (name) => {
    const filePath = path.join(directory, name);
    const info = await stat(filePath);
    if (!info.isFile() || info.size < MIN_BYTES) return;
    // A kept earlier build's file already has its copies.
    const existing = await stat(`${filePath}.br`).catch(() => null);
    if (existing && existing.mtimeMs >= info.mtimeMs) return;
    const source = await readFile(filePath);
    const [br, gz] = await Promise.all([
      brotli(source, {
        params: {
          // Quality 11 takes 5 s on the 4 MB main bundle for 1.5% less than 10 (2.3 s); builds are deploys, several a day.
          [zlib.constants.BROTLI_PARAM_QUALITY]: source.length > 1048576 ? 10 : zlib.constants.BROTLI_MAX_QUALITY,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: source.length,
        },
      }),
      gzip(source, { level: 9 }),
    ]);
    // A copy that is not smaller is not worth sending.
    if (br.length < source.length) await writeFile(`${filePath}.br`, br);
    if (gz.length < source.length) await writeFile(`${filePath}.gz`, gz);
    files += 1;
    before += source.length;
    after += Math.min(br.length, source.length);
  }));
  return { files, before, after, ms: Date.now() - started };
}

/**
 * naru (startup-speed S7): how many builds' assets stay in `dist/assets`. A
 * screen opened before a deploy loads its parts on demand (settings, the
 * editor, …) by the hashed names of *its* build; once a build deleted them the
 * part failed with a 404. Keeping the last few builds lets such a screen go on
 * working; older ones are removed (a build is ~11 MB with its copies, and the
 * hub builds several times a day). The app also reloads once when a part is
 * missing (src/main.tsx), for a screen older than that.
 */
export const KEPT_BUILDS = 3;
const BUILDS_FILE = '.naru-builds.json';

/** Keeps the files of the last `KEPT_BUILDS` builds (this one included) and their .br/.gz; removes the rest. */
export async function pruneOldBuilds(assetsDir, currentFiles, keep = KEPT_BUILDS) {
  const recordPath = path.join(assetsDir, BUILDS_FILE);
  let builds = [];
  try {
    const parsed = JSON.parse(await readFile(recordPath, 'utf8'));
    if (Array.isArray(parsed)) builds = parsed.filter((entry) => Array.isArray(entry));
  } catch { /* first build with a record */ }
  builds.push([...currentFiles]);
  builds = builds.slice(-keep);
  const kept = new Set(builds.flat());
  let removed = 0;
  for (const name of await readdir(assetsDir)) {
    if (name === BUILDS_FILE) continue;
    const base = name.replace(/\.(br|gz)$/, '');
    if (kept.has(base)) continue;
    await rm(path.join(assetsDir, name), { force: true, recursive: true });
    removed += 1;
  }
  await writeFile(recordPath, JSON.stringify(builds));
  return { kept: kept.size, removed };
}

/**
 * Vite plugin: compress `<outDir>/assets` once the bundle is written, and keep
 * the last few builds' assets instead of emptying the folder (vite.config.js
 * turns `emptyOutDir` off for this).
 */
export function precompressAssetsPlugin() {
  let outDir = 'dist';
  let currentAssets = new Set();
  return {
    name: 'naru-precompress-assets',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    generateBundle(_options, bundle) {
      currentAssets = new Set(Object.keys(bundle)
        .filter((fileName) => fileName.startsWith('assets/'))
        .map((fileName) => fileName.slice('assets/'.length)));
    },
    async closeBundle() {
      const assetsDir = path.join(outDir, 'assets');
      if (currentAssets.size > 0) {
        const pruned = await pruneOldBuilds(assetsDir, currentAssets);
        console.log(`naru: kept the assets of the last ${KEPT_BUILDS} builds (${pruned.kept} files), removed ${pruned.removed} older`);
      }
      const result = await precompressDirectory(assetsDir);
      const mb = (bytes) => (bytes / 1048576).toFixed(1);
      console.log(`naru: precompressed ${result.files} assets ${mb(result.before)}MB → ${mb(result.after)}MB (br) in ${result.ms}ms`);
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const directory = path.resolve(process.argv[2] || 'dist/assets');
  const result = await precompressDirectory(directory);
  console.log(JSON.stringify(result));
}
