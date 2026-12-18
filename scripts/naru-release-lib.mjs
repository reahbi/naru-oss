// Shared pieces of naru's release updates (docs/specs/update-release.md): the signed manifest,
// downloads, checksums, unpacking and the install folder layout. Used by scripts/naru-release.mjs
// (install / update / migrate / service), scripts/naru-release-build.mjs and the server
// (apps/web/server/modules/naru-update), which imports this file at runtime.
//
// A release install looks like this (one folder per version, the same shape as the git repo):
//   <root>/versions/<version>/{release.json, node/, apps/web/..., scripts/...}
//   <root>/current          the version that runs (one line)
//   <root>/previous         the version before it (for a rollback)
//   <root>/naru.env         settings that outlive versions (was apps/web/.env)
//   <root>/install.json     how this install runs: feed, service label / task name, port
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The public key that signs every naru release manifest (ed25519, SPKI PEM). The private half stays with the maintainer. */
export const RELEASE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEABsiychA9Oh83D3I7zIT4KbdW1gABljERnCndwgeZDMg=
-----END PUBLIC KEY-----`;

/** Where releases come from unless install.json or NARU_RELEASE_FEED says otherwise. */
export const DEFAULT_FEED = 'https://github.com/reahbi/naru-oss/releases/latest/download/';

export const isWindows = process.platform === 'win32';

/** This computer's key in a manifest's assets: darwin-arm64, win32-x64, linux-x64 ... */
export const platformKey = (platform = process.platform, arch = process.arch) => `${platform}-${arch}`;

/** The default install folder per OS. */
export function defaultRoot({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  if (env.NARU_RELEASE_ROOT) return path.resolve(env.NARU_RELEASE_ROOT);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'naru', 'app');
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'naru', 'app');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'naru', 'app');
}

export const layout = (root) => ({
  root,
  versions: path.join(root, 'versions'),
  current: path.join(root, 'current'),
  previous: path.join(root, 'previous'),
  envFile: path.join(root, 'naru.env'),
  installFile: path.join(root, 'install.json'),
  cache: path.join(root, 'cache'),
  versionDir: (version) => path.join(root, 'versions', version),
});

/** The node binary inside a version folder. */
export const nodeIn = (versionDir, platform = process.platform) => (platform === 'win32'
  ? path.join(versionDir, 'node', 'node.exe')
  : path.join(versionDir, 'node', 'bin', 'node'));

export const readText = (file) => {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { return null; }
};
export const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};
/** Writes a file so a reader never sees half of it (temp file + rename). */
export function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, file);
}

/** If a folder is a version inside a release install, the install's root and that version. */
export function releaseOf(repoDir) {
  const info = readJson(path.join(repoDir, 'release.json'));
  if (!info?.version) return null;
  // Only a version that sits in an install's versions/ folder: a bundle unpacked by the installer
  // in a temp folder also has release.json (2026-12-17: an install landed in TMPDIR that way).
  const versionsDir = path.dirname(path.resolve(repoDir));
  const root = path.dirname(versionsDir);
  if (path.basename(versionsDir) !== 'versions' || !fs.existsSync(path.join(root, 'current'))) return null;
  return { info, root };
}

// ── versions ────────────────────────────────────────────────────────────────

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
export const isVersion = (value) => typeof value === 'string' && VERSION_RE.test(value);

/** Semver order (pre-releases before their release). */
export function compareVersions(a, b) {
  const pa = VERSION_RE.exec(a);
  const pb = VERSION_RE.exec(b);
  if (!pa || !pb) throw new Error(`not a version: ${!pa ? a : b}`);
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(pa[i]) - Number(pb[i]);
    if (diff) return Math.sign(diff);
  }
  if (pa[4] === pb[4]) return 0;
  if (!pa[4]) return 1;
  if (!pb[4]) return -1;
  return pa[4] < pb[4] ? -1 : 1;
}

// ── manifest ────────────────────────────────────────────────────────────────

/** Signs manifest bytes with a PEM private key (the maintainer's publish step). */
export const signManifest = (bytes, privateKeyPem) => crypto.sign(null, Buffer.from(bytes), privateKeyPem).toString('base64');

/** Checks a manifest's signature and shape; returns the parsed manifest or throws. */
export function verifyManifest(bytes, signature, { publicKey = process.env.NARU_RELEASE_PUBLIC_KEY || RELEASE_PUBLIC_KEY } = {}) {
  const sig = Buffer.from(String(signature ?? '').trim(), 'base64');
  if (!sig.length || !crypto.verify(null, Buffer.from(bytes), publicKey, sig)) {
    throw Object.assign(new Error('the release list is not signed by naru'), { code: 'bad-signature' });
  }
  const manifest = JSON.parse(Buffer.from(bytes).toString('utf8'));
  if (manifest?.schema !== 1 || !isVersion(manifest.version) || typeof manifest.assets !== 'object') {
    throw Object.assign(new Error('the release list is not one this naru can read'), { code: 'bad-manifest' });
  }
  for (const [key, asset] of Object.entries(manifest.assets)) {
    if (!asset || !/^[\w.-]+$/.test(asset.file ?? '') || !/^[0-9a-f]{64}$/.test(asset.sha256 ?? '')) {
      throw Object.assign(new Error(`the release list has a broken entry (${key})`), { code: 'bad-manifest' });
    }
  }
  return manifest;
}

/** A feed is a URL or folder that holds manifest.json, manifest.json.sig and the files they name. */
export function feedUrl(feed, name) {
  if (/^https?:\/\//i.test(feed) || /^file:/i.test(feed)) return new URL(name, feed.endsWith('/') ? feed : `${feed}/`).href;
  return pathToFileURL(path.join(path.resolve(feed), name)).href;
}

const githubToken = () => process.env.NARU_RELEASE_TOKEN || '';

/** Fetches bytes from http(s) or file: — small files only (the manifest). */
export async function fetchBytes(url, { timeoutMs = 30_000 } = {}) {
  if (url.startsWith('file:')) return fs.readFileSync(fileURLToPath(url));
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'user-agent': 'naru-updater', ...(githubToken() ? { authorization: `Bearer ${githubToken()}` } : {}) },
  });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status} for ${url}`), { code: 'download', status: response.status });
  return Buffer.from(await response.arrayBuffer());
}

/** The signed manifest of a feed. */
export async function loadManifest(feed, options = {}) {
  const [bytes, signature] = await Promise.all([
    fetchBytes(feedUrl(feed, 'manifest.json'), options),
    fetchBytes(feedUrl(feed, 'manifest.json.sig'), options),
  ]);
  return { manifest: verifyManifest(bytes, signature.toString('utf8'), options), bytes, signature: signature.toString('utf8').trim() };
}

export const sha256File = (file) => new Promise((resolve, reject) => {
  const hash = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', (chunk) => hash.update(chunk)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
});

/**
 * Downloads a file to `dest` (resuming a partial `.part`), reporting progress, then checks its
 * size and SHA-256. A file already there with the right hash is not downloaded again.
 */
export async function download(url, dest, { sha256, size, onProgress = () => {}, timeoutMs = 60 * 60_000 } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest) && sha256 && (await sha256File(dest)) === sha256) return dest;
  const part = `${dest}.part`;
  if (url.startsWith('file:')) {
    fs.copyFileSync(fileURLToPath(url), part);
  } else {
    let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    if (size && have > size) { fs.rmSync(part, { force: true }); have = 0; }
    const response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': 'naru-updater', ...(have ? { range: `bytes=${have}-` } : {}), ...(githubToken() ? { authorization: `Bearer ${githubToken()}` } : {}) },
    });
    if (!(response.ok || response.status === 206)) throw Object.assign(new Error(`HTTP ${response.status} for ${url}`), { code: 'download', status: response.status });
    if (have && response.status !== 206) have = 0; // the server ignored the range: start over
    const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
    let done = have;
    let last = 0;
    try {
      for await (const chunk of response.body) {
        if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
        done += chunk.length;
        if (Date.now() - last > 1000) { last = Date.now(); onProgress(done, size ?? null); }
      }
    } finally {
      await new Promise((resolve) => out.end(resolve));
    }
    onProgress(done, size ?? null);
  }
  if (size && fs.statSync(part).size !== size) {
    fs.rmSync(part, { force: true });
    throw Object.assign(new Error(`the download was cut short (${path.basename(dest)})`), { code: 'download' });
  }
  if (sha256) {
    const got = await sha256File(part);
    if (got !== sha256) {
      fs.rmSync(part, { force: true });
      throw Object.assign(new Error(`the downloaded file does not match the release list (${path.basename(dest)})`), { code: 'checksum' });
    }
  }
  fs.renameSync(part, dest);
  return dest;
}

/** The system tar (Windows 10+ ships bsdtar as tar.exe). */
const tarBin = () => (isWindows ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar');

/** Unpacks a .tar.gz into a new folder; refuses entries that would land outside it. */
export function extract(archive, destDir) {
  const listed = spawnSync(tarBin(), ['-tzf', archive], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, windowsHide: true });
  if (listed.status !== 0) throw Object.assign(new Error(`cannot read ${path.basename(archive)}: ${(listed.stderr || '').trim().split(/\r?\n/).pop()}`), { code: 'extract' });
  for (const entry of listed.stdout.split(/\r?\n/).filter(Boolean)) {
    const normal = entry.replace(/\\/g, '/');
    if (normal.startsWith('/') || /^[A-Za-z]:/.test(normal) || normal.split('/').includes('..')) {
      throw Object.assign(new Error(`unsafe path in the release: ${entry}`), { code: 'extract' });
    }
  }
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  const result = spawnSync(tarBin(), ['-xzf', archive, '-C', destDir], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (result.status !== 0) {
    fs.rmSync(destDir, { recursive: true, force: true });
    throw Object.assign(new Error(`cannot unpack ${path.basename(archive)}: ${(result.stderr || '').trim().split(/\r?\n/).slice(-2).join(' | ')}`), { code: 'extract' });
  }
  return destDir;
}

/** Packs a folder's contents into a .tar.gz (the build step). */
export function pack(srcDir, archive) {
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  execFileSync(tarBin(), ['-czf', archive, '-C', srcDir, '.'], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
  return archive;
}

// ── settings file ───────────────────────────────────────────────────────────

/** KEY=value lines of an env file (comments and blanks dropped). */
export function parseEnv(text) {
  const out = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const at = trimmed.indexOf('=');
    if (at > 0) out[trimmed.slice(0, at).trim()] = trimmed.slice(at + 1).trim();
  }
  return out;
}

/** The env file a naru folder reads: NARU_ENV_FILE when set, else apps/web/.env of that folder. */
export const envFileFor = (repoDir, env = process.env) => env.NARU_ENV_FILE || path.join(repoDir, 'apps', 'web', '.env');
