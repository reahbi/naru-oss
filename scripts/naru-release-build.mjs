#!/usr/bin/env node
// Build this platform's naru release bundle from a source tree (docs/specs/update-release.md §2).
// Runs on the maintainer's machines / CI, never on a user's computer.
//
//   node scripts/naru-release-build.mjs --src <tree> --version 0.2.0 --out <dir> [--commit <sha>] [--no-desktop] [--skip-ci]
//
// <tree> is an open-source export (scripts/oss-export.mjs --out) or a clone; it is built in place
// (npm ci, screen, server), so pass a throwaway copy. Writes to <out>:
//   naru-<version>-<platform>-<arch>.tar.gz     server + screen + runtime packages + Node + app.asar
//   naru-desktop-<version>-<platform>-<arch>.zip (macOS) / -setup.exe (Windows)   the whole desktop app
//   asset-<platform>-<arch>.json                 file names, sizes and SHA-256 for the manifest
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { isVersion, isWindows, pack, platformKey, sha256File } from './naru-release-lib.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const flag = (name) => args.includes(name);
const src = path.resolve(opt('--src', '.'));
const version = opt('--version');
const out = path.resolve(opt('--out', path.join(src, 'release-out')));
if (!isVersion(version)) { console.error('--version x.y.z is required'); process.exit(2); }
const web = path.join(src, 'apps', 'web');
const key = platformKey();
const step = (text) => console.log(`\n== ${text}`);
// The npm next to this Node, by full path: a bare quoted "npm.cmd" makes cmd.exe resolve npm's own
// folder as the current one ("Cannot find module ...\\apps\\web\\node_modules\\npm\\bin\\npm-cli.js").
const npm = (() => {
  const beside = path.join(path.dirname(process.execPath), isWindows ? 'npm.cmd' : 'npm');
  return fs.existsSync(beside) ? beside : (isWindows ? 'npm.cmd' : 'npm');
})();
const run = (cmd, cmdArgs, cwd = web, env = {}) => {
  console.log(`$ ${cmd} ${cmdArgs.join(' ')}`);
  const result = spawnSync(isWindows ? `"${cmd}"` : cmd, cmdArgs, { cwd, stdio: 'inherit', shell: isWindows, windowsHide: true, env: { ...process.env, ...env } });
  if (result.status !== 0) { console.error(`${cmd} exited ${result.status}`); process.exit(1); }
};
if (process.versions.node.split('.')[0] !== '22') { console.error(`build with Node 22 (this is ${process.version}): the bundle ships the same Node`); process.exit(2); }

fs.mkdirSync(out, { recursive: true });
const commit = opt('--commit', (() => { try { return execFileSync('git', ['-C', src, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim(); } catch { return null; } })());

// 1. version stamp: /health reports package.json's version, which the updater checks after a switch.
const pkgFile = path.join(web, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
pkg.version = version;
fs.writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
const electron = String(pkg.devDependencies?.electron ?? pkg.dependencies?.electron ?? '').replace(/^[^\d]*/, '') || null;

// 2. build
if (!flag('--skip-ci')) { step('npm ci'); run(npm, ['ci', '--no-audit', '--no-fund', '--include=dev']); }
step('screen'); run(npm, ['run', 'build:client']);
step('server'); run(npm, ['run', 'build:server']);

// 3. desktop app (whole app for first installs and new Electron versions; its app.asar for updates)
let desktopAsset = null;
let appAsar = null;
if (!flag('--no-desktop') && (process.platform === 'darwin' || isWindows)) {
  step('desktop app');
  const { stageNaruDesktop } = await import(pathToFileURL(path.join(web, 'scripts', 'release', 'prepare-naru-desktop.js')).href);
  const stageDir = path.join(web, '.desktop-build', 'naru-desktop');
  await stageNaruDesktop({ sourceDir: web, nodeModulesDir: path.join(web, 'node_modules'), stageDir });
  const builtDir = path.join(out, '.desktop-build');
  fs.rmSync(builtDir, { recursive: true, force: true });
  const builder = path.join(web, 'node_modules', '.bin', isWindows ? 'electron-builder.cmd' : 'electron-builder');
  const q = (value) => (isWindows ? `"${value}"` : value);
  run(builder, ['--projectDir', q(stageDir), ...(isWindows ? ['--win', 'nsis'] : ['--mac', 'dir']), q(`-c.directories.output=${builtDir}`)], web, { CSC_IDENTITY_AUTO_DISCOVERY: 'false' });
  if (process.platform === 'darwin') {
    const app = fs.readdirSync(builtDir).filter((name) => name.startsWith('mac')).map((name) => path.join(builtDir, name, 'naru.app')).find((p) => fs.existsSync(p));
    if (!app) { console.error('electron-builder made no naru.app'); process.exit(1); }
    appAsar = path.join(app, 'Contents', 'Resources', 'app.asar');
    const file = `naru-desktop-${version}-${key}.zip`;
    execFileSync('ditto', ['-c', '-k', '--keepParent', app, path.join(out, file)]);
    desktopAsset = file;
  } else {
    const setup = fs.readdirSync(builtDir).find((name) => /setup.*\.exe$/i.test(name));
    if (!setup) { console.error('electron-builder made no installer'); process.exit(1); }
    appAsar = path.join(builtDir, 'win-unpacked', 'resources', 'app.asar');
    const file = `naru-desktop-${version}-${key}-setup.exe`;
    fs.copyFileSync(path.join(builtDir, setup), path.join(out, file));
    desktopAsset = file;
  }
}

// 4. the bundle folder: the tree's runtime parts in the repo's shape
step('bundle');
const bundle = path.join(out, `.bundle-${key}`);
fs.rmSync(bundle, { recursive: true, force: true });
const SKIP = new Set(['.git', 'release-out', 'node_modules', '.desktop-build', 'release', 'dist-server.old', 'dist-server.next', 'artifacts', 'coverage']);
const SKIP_WEB = new Set(['src', 'tests', 'e2e']);
const copyTree = (from, to, rel = '') => {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIP.has(entry.name) && entry.name !== 'node_modules') continue;
    if (entry.name === 'node_modules') continue; // only apps/web/node_modules, below
    if (rel === 'apps/web' && SKIP_WEB.has(entry.name)) continue;
    if (path.resolve(from, entry.name) === out) continue;
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    const source = path.join(from, entry.name);
    if (entry.isDirectory()) copyTree(source, path.join(to, entry.name), next);
    else if (entry.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(source), path.join(to, entry.name));
    else fs.copyFileSync(source, path.join(to, entry.name));
  }
};
copyTree(src, bundle);
// Runtime packages only. `npm prune` keeps what dependencies need and drops the build tools.
fs.cpSync(path.join(web, 'node_modules'), path.join(bundle, 'apps', 'web', 'node_modules'), { recursive: true, verbatimSymlinks: true });
run(npm, ['prune', '--omit=dev', '--no-audit', '--no-fund'], path.join(bundle, 'apps', 'web'));
if (appAsar) {
  fs.mkdirSync(path.join(bundle, 'desktop'), { recursive: true });
  fs.copyFileSync(appAsar, path.join(bundle, 'desktop', 'app.asar'));
}

// 5. Node, the same version the native packages were built against
step(`node ${process.version}`);
const nodeDir = path.join(bundle, 'node');
fs.mkdirSync(nodeDir, { recursive: true });
const nodeName = `node-${process.version}-${isWindows ? 'win' : process.platform}-${process.arch}`;
const nodeArchive = path.join(os.tmpdir(), `${nodeName}.${isWindows ? 'zip' : 'tar.gz'}`);
const base = `https://nodejs.org/dist/${process.version}/`;
const sums = await (await fetch(`${base}SHASUMS256.txt`)).text();
const wanted = sums.split('\n').find((line) => line.endsWith(`  ${path.basename(nodeArchive)}`))?.split(/\s+/)[0];
if (!wanted) { console.error(`no ${path.basename(nodeArchive)} in ${base}SHASUMS256.txt`); process.exit(1); }
if (!fs.existsSync(nodeArchive) || (await sha256File(nodeArchive)) !== wanted) {
  const response = await fetch(`${base}${path.basename(nodeArchive)}`);
  if (!response.ok) { console.error(`node download: HTTP ${response.status}`); process.exit(1); }
  fs.writeFileSync(nodeArchive, Buffer.from(await response.arrayBuffer()));
  if ((await sha256File(nodeArchive)) !== wanted) { console.error('node download does not match SHASUMS256'); process.exit(1); }
}
const nodeUnpack = path.join(os.tmpdir(), `naru-node-${process.pid}`);
fs.rmSync(nodeUnpack, { recursive: true, force: true });
fs.mkdirSync(nodeUnpack, { recursive: true });
execFileSync(isWindows ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xf', nodeArchive, '-C', nodeUnpack], { windowsHide: true });
const nodeSrc = path.join(nodeUnpack, nodeName);
if (isWindows) {
  fs.copyFileSync(path.join(nodeSrc, 'node.exe'), path.join(nodeDir, 'node.exe'));
} else {
  fs.mkdirSync(path.join(nodeDir, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(nodeSrc, 'bin', 'node'), path.join(nodeDir, 'bin', 'node'));
  fs.chmodSync(path.join(nodeDir, 'bin', 'node'), 0o755);
}
fs.copyFileSync(path.join(nodeSrc, 'LICENSE'), path.join(nodeDir, 'LICENSE'));
fs.rmSync(nodeUnpack, { recursive: true, force: true });

// 6. what this bundle is
const info = { version, platform: key, commit, electron, node: process.version, date: new Date().toISOString() };
fs.writeFileSync(path.join(bundle, 'release.json'), `${JSON.stringify(info, null, 2)}\n`);

// 7. pack and describe
step('pack');
const file = `naru-${version}-${key}.tar.gz`;
pack(bundle, path.join(out, file));
const describe = async (name) => ({ file: name, size: fs.statSync(path.join(out, name)).size, sha256: await sha256File(path.join(out, name)) });
const asset = { platform: key, version, electron, bundle: await describe(file), desktop: desktopAsset ? await describe(desktopAsset) : null };
fs.writeFileSync(path.join(out, `asset-${key}.json`), `${JSON.stringify(asset, null, 2)}\n`);
fs.rmSync(bundle, { recursive: true, force: true });
fs.rmSync(path.join(out, '.desktop-build'), { recursive: true, force: true });
console.log(`\n${file}: ${(asset.bundle.size / 1048576).toFixed(0)} MB${desktopAsset ? `, ${desktopAsset}: ${(asset.desktop.size / 1048576).toFixed(0)} MB` : ''}`);
console.log(`sha256 ${asset.bundle.sha256}`);
