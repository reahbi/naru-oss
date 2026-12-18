import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * naru (2026-12-17, docs/specs/update-release.md): the server's side of release installs. The
 * manifest, checksums and layout live in scripts/naru-release-lib.mjs, which the server loads at
 * runtime (the same file the installer and updater use, so they never disagree).
 */

export type ReleaseInfo = { version: string; platform: string; commit?: string | null; electron?: string | null; date?: string };
export type ReleaseAsset = { file: string; size: number; sha256: string; electron?: string | null };
export type ReleaseManifest = {
  schema: 1;
  version: string;
  date: string;
  notes?: string;
  electron?: string | null;
  assets: Record<string, ReleaseAsset>;
  desktop?: Record<string, ReleaseAsset>;
};

/* eslint-disable @typescript-eslint/no-explicit-any */
type ReleaseLib = {
  DEFAULT_FEED: string;
  compareVersions: (a: string, b: string) => number;
  isVersion: (value: unknown) => boolean;
  loadManifest: (feed: string) => Promise<{ manifest: ReleaseManifest; bytes: Buffer; signature: string }>;
  feedUrl: (feed: string, name: string) => string;
  download: (url: string, dest: string, options: { sha256?: string; size?: number }) => Promise<string>;
  platformKey: () => string;
  layout: (root: string) => { current: string; installFile: string; cache: string };
  readText: (file: string) => string | null;
  readJson: (file: string) => any;
};

const libCache = new Map<string, Promise<ReleaseLib>>();
export function loadReleaseLib(libPath: string): Promise<ReleaseLib> {
  if (!libCache.has(libPath)) libCache.set(libPath, import(pathToFileURL(libPath).href) as Promise<ReleaseLib>);
  return libCache.get(libPath) as Promise<ReleaseLib>;
}

/** The release this folder is, when it is a version inside a release install. */
export function readReleaseInfo(repo: string): { info: ReleaseInfo; root: string } | null {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(repo, 'release.json'), 'utf8')) as ReleaseInfo;
    if (!info?.version) return null;
    const versionsDir = path.dirname(path.resolve(repo));
    const root = path.dirname(versionsDir);
    if (path.basename(versionsDir) !== 'versions' || !fs.existsSync(path.join(root, 'current'))) return null;
    return { info, root };
  } catch {
    return null;
  }
}

export type ReleaseSource = {
  /** The latest release the feed offers, checked at most every `maxAgeMs` unless forced. */
  latest: (options?: { force?: boolean }) => Promise<{ manifest: ReleaseManifest | null; error: string | null; bytes?: Buffer; signature?: string }>;
  /**
   * The hub's copy of a platform's bundle for a computer that cannot (or should not) reach the
   * feed itself: downloaded once into the cache, checked against the manifest.
   */
  assetFor: (platform: string) => Promise<{ file: string; manifestBytes: Buffer; signature: string; version: string }>;
  compare: (a: string, b: string) => Promise<number>;
};

export function createReleaseSource({ libPath, feed, cacheDir, maxAgeMs = 10 * 60_000 }: { libPath: string; feed: () => Promise<string>; cacheDir: string; maxAgeMs?: number }): ReleaseSource {
  type Latest = { at: number; manifest: ReleaseManifest | null; error: string | null; bytes?: Buffer; signature?: string };
  let last: Latest | null = null;
  let inFlight: Promise<Latest> | null = null;
  return {
    async latest({ force = false } = {}) {
      if (!force && last && Date.now() - last.at < maxAgeMs) return last;
      if (!inFlight) {
        inFlight = (async (): Promise<Latest> => {
          const lib = await loadReleaseLib(libPath);
          try {
            const { manifest, bytes, signature } = await lib.loadManifest(await feed());
            return { at: Date.now(), manifest, error: null, bytes, signature };
          } catch (error) {
            return { at: Date.now(), manifest: last?.manifest ?? null, bytes: last?.bytes, signature: last?.signature, error: (error as Error).message || String(error) };
          }
        })().finally(() => { inFlight = null; });
      }
      const fresh = await inFlight;
      last = fresh;
      return fresh;
    },
    async assetFor(platform) {
      const lib = await loadReleaseLib(libPath);
      const { manifest, bytes, signature, error } = await this.latest();
      if (!manifest || !bytes || !signature) throw new Error(error || 'no release list');
      const asset = manifest.assets[platform];
      if (!asset) throw Object.assign(new Error(`naru ${manifest.version} has no build for ${platform}`), { status: 409 });
      const dest = path.join(cacheDir, 'relay', asset.file);
      await lib.download(lib.feedUrl(await feed(), asset.file), dest, { sha256: asset.sha256, size: asset.size });
      // Only the newest version's bundles are kept for relaying.
      for (const name of fs.existsSync(path.dirname(dest)) ? fs.readdirSync(path.dirname(dest)) : []) {
        if (!name.includes(`-${manifest.version}-`)) fs.rmSync(path.join(path.dirname(dest), name), { force: true });
      }
      return { file: dest, manifestBytes: bytes, signature, version: manifest.version };
    },
    async compare(a, b) {
      return (await loadReleaseLib(libPath)).compareVersions(a, b);
    },
  };
}
