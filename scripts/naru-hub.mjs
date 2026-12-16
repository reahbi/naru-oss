#!/usr/bin/env node
// Join other computers to this naru hub.
//   <password> | node scripts/naru-hub.mjs add <other>.<tailnet>.ts.net
//   <password> | node scripts/naru-hub.mjs add-update <other>.<tailnet>.ts.net   only Settings > Update (not merged into the lists)
//   <password> | node scripts/naru-hub.mjs list
//   <password> | node scripts/naru-hub.mjs remove <computerId>
// The other computer must run naru behind `tailscale serve` and accept this Mac's
// owner identity (NARU_OWNER_LOGINS); the hub then shows its projects in the same
// sidebar and relays its sessions, shell, files and notifications.
import fs from 'node:fs';

// The login name: NARU_USER, else NARU_USER= in apps/web/.env, else 'admin'.
const envText = (() => { try { return fs.readFileSync(new URL('../apps/web/.env', import.meta.url), 'utf8'); } catch { return ''; } })();
const envUser = /^NARU_USER=(.+)$/m.exec(envText)?.[1].trim();
const envPort = /^SERVER_PORT=(\d+)/m.exec(envText)?.[1].trim();
const [command, arg] = process.argv.slice(2);
const base = `http://127.0.0.1:${process.env.SERVER_PORT || envPort || 3001}`;
const password = await new Promise((resolve) => { let d = ''; process.stdin.on('data', (c) => { d += c; }).on('end', () => resolve(d.trim())); });
const { token } = await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.NARU_USER || envUser || 'admin', password }) })).json();
if (!token) { console.error('login failed'); process.exit(1); }
const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
let response;
if ((command === 'add' || command === 'add-update') && arg) response = await fetch(`${base}/api/hub/computers`, { method: 'POST', headers, body: JSON.stringify({ address: arg, updateOnly: command === 'add-update' }) });
else if (command === 'remove' && arg) response = await fetch(`${base}/api/hub/computers/${encodeURIComponent(arg)}`, { method: 'DELETE', headers });
else if (command === 'list') response = await fetch(`${base}/api/hub/computers`, { headers });
else { console.error('usage: naru-hub.mjs add <host.ts.net> | add-update <host.ts.net> | list | remove <computerId>'); process.exit(2); }
console.log(response.status, JSON.stringify(await response.json(), null, 2));
process.exit(response.ok ? 0 : 1);
