'use strict';
// Makes the plugin folder self-contained (the Elgato app runs bin/plugin.js with its own
// Node and no npm): copies `ws` into com.naru.deck.sdPlugin/node_modules and zips nothing —
// install = copy the .sdPlugin folder into the Elgato Plugins folder (docs/specs/deck.md §12).
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const plugin = path.join(root, 'plugin', 'com.naru.deck.sdPlugin');
const from = path.join(root, 'node_modules', 'ws');
if (!fs.existsSync(from)) { console.error('npm install first (ws is missing)'); process.exit(1); }
const to = path.join(plugin, 'node_modules', 'ws');
fs.rmSync(to, { recursive: true, force: true });
fs.cpSync(from, to, { recursive: true, filter: (p) => !/[\\/](test|bench|\.github)([\\/]|$)/.test(p.slice(from.length)) });
console.log(`ws → ${path.relative(root, to)}`);
