#!/usr/bin/env node
// naru (M3, docs/specs/multi-machine.md §6): stage the thin naru desktop app —
// electron/naru plus `ws`, no server, no web bundle (each computer serves its
// own UI). Modified for naru from CloudCLI's prepare-desktop-app.js (removed).
//
// naru (2026-11-28): also a function, so the update (scripts/naru-desktop-update.mjs)
// can stage from a commit's files instead of the working tree.
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(__dirname, '..', '..');

/** The files the desktop app is made of, relative to apps/web. */
export const DESKTOP_SOURCES = ['electron/naru', 'electron/assets', 'LICENSE', 'NOTICE', 'package.json'];

/**
 * Stages the desktop app into `stageDir`: `sourceDir` holds DESKTOP_SOURCES (apps/web or a copy
 * of a commit's files), `nodeModulesDir` the installed packages (ws, and electron for its version).
 */
export async function stageNaruDesktop({ sourceDir = defaultRoot, nodeModulesDir = path.join(defaultRoot, 'node_modules'), stageDir = path.join(defaultRoot, '.desktop-build', 'naru-desktop') } = {}) {
  const packageJson = JSON.parse(await fs.readFile(path.join(sourceDir, 'package.json'), 'utf8'));
  const electronVersion = JSON.parse(readFileSync(path.join(nodeModulesDir, 'electron', 'package.json'), 'utf8')).version;
  const copy = (from, to) => fs.cp(from, path.join(stageDir, to), { recursive: true });

  await fs.rm(stageDir, { recursive: true, force: true });
  await fs.mkdir(stageDir, { recursive: true });
  await copy(path.join(sourceDir, 'electron', 'naru'), path.join('electron', 'naru'));
  await copy(path.join(sourceDir, 'electron', 'assets'), path.join('electron', 'assets'));
  await copy(path.join(nodeModulesDir, 'ws'), path.join('node_modules', 'ws'));
  await copy(path.join(sourceDir, 'LICENSE'), 'LICENSE');
  await copy(path.join(sourceDir, 'NOTICE'), 'NOTICE');

  const stagePackage = {
    name: 'naru-desktop',
    version: packageJson.version,
    productName: 'naru',
    description: 'naru desktop: attaches to the naru server on each computer in your tailnet (modified from CloudCLI UI)',
    author: packageJson.author,
    license: packageJson.license,
    type: 'module',
    main: 'electron/naru/main.js',
    dependencies: { ws: packageJson.dependencies.ws },
    build: {
      appId: 'local.naru.desktop',
      productName: 'naru',
      electronVersion,
      directories: { output: '../../release/naru-desktop' },
      files: ['electron/**', 'node_modules/**', 'package.json', 'LICENSE', 'NOTICE'],
      mac: {
        category: 'public.app-category.developer-tools',
        icon: 'electron/assets/logo-macos.icns',
        // Built on the user's own Mac: no Apple notarization or signing identity.
        notarize: false,
        identity: null,
        target: ['dmg', 'dir'],
      },
      win: { icon: 'electron/assets/logo-windows.ico', target: ['nsis'] },
      nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true },
    },
  };
  await fs.writeFile(path.join(stageDir, 'package.json'), `${JSON.stringify(stagePackage, null, 2)}\n`);
  return { stageDir, electronVersion };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { stageDir, electronVersion } = await stageNaruDesktop();
  console.log(`Prepared naru desktop at ${path.relative(defaultRoot, stageDir)} (Electron ${electronVersion})`);
}
