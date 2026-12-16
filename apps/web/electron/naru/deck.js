// naru desktop (M15, docs/specs/deck.md §4, §9): the Mirabox deck's link.
//
// The naru deck plugin (inside the Elgato app) talks only to this app, on
// 127.0.0.1. The app already holds the hub connection, so it asks the hub for
// every computer's deck rows (GET /api/deck/sessions, merged by the hub) and
// hands them to the plugin; when a key is pressed twice the plugin asks this app
// to open the session, which goes the same way as a click on a finished-turn
// notification. The two DeckBridge side keys get short ASCII text through
// DeckBridge's Push API; the top one's press comes back here as POST /next.
//
// Handshake: the app writes <userData>/deck.json { port, token } (same user only);
// the plugin reads it and connects to ws://127.0.0.1:<port>/deck?token=<token>.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { WebSocketServer } from 'ws';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const envPort = Number.parseInt(process.env.NARU_DECK_PORT ?? '', 10);
/** Fixed so DeckBridge's side-key command can reach it; NARU_DECK_PORT overrides (0 = any free port, tests). */
export const DECK_PORT = Number.isInteger(envPort) && envPort >= 0 ? envPort : 39860;
const POLL_MS = 3000;
const USAGE_MS = 60_000;
const THEME_MS = 15_000;
const SIDE_KEYS_MS = 30_000;
const FINISH_SYNC_MS = 10 * 60_000;
// The patched DeckBridge runs on 39861 (apps/deck/deckbridge/run-naru.cmd, beside the deck link's
// 39860; 3000 is every dev server's port). The stock one, after a reboot, is still on 3000.
const DECKBRIDGE_URLS = process.env.NARU_DECKBRIDGE_URL ? [process.env.NARU_DECKBRIDGE_URL] : ['http://127.0.0.1:39861', 'http://127.0.0.1:3000'];
const SIDE_TOP = { wire: '15', channel: 'naru-next' };
const SIDE_BOTTOM = { wire: '10', channel: 'naru-usage' };

/** The newer of two plan-usage readings, keeping per-model windows when only the other has them. */
export function pickUsage(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  const [newer, older] = Date.parse(b.fetchedAt) > Date.parse(a.fetchedAt) ? [b, a] : [a, b];
  return newer.models?.length ? newer : { ...newer, models: older.models ?? [] };
}

/**
 * Colours for the two DeckBridge side keys, following the deck's look (they take only text,
 * text colour and background — ASCII, no pictures). Same rule as the plugin's lookOf (render.js):
 * 일반 = dark; 수묵 = hanji paper, or ink for the 먹 ground and at night (23–7) with nightInk.
 */
/**
 * @param {any} settings
 * @param {number} [hour]
 * @param {any} [theme]
 */
export function sideTheme(settings, hour = new Date().getHours(), theme = null) {
  const s = settings || {};
  // §21: following naru's theme. 수묵 → the boards below; another theme → its own ground and ink.
  if (s.style === 'theme' && theme && !theme.sumuk && theme.light && theme.dark) {
    const night = s.nightInk !== false && (hour >= 23 || hour < 7);
    const P = night || theme.first === 'dark' ? theme.dark : theme.light;
    const pair = (color) => [P.bg, color];
    return { name: `theme-${theme.id}-${night || theme.first === 'dark' ? 'dark' : 'light'}`, ask: pair(P.wait), fresh: pair(P.new), calm: pair(P.dim), usage: pair(P.fg), hide: pair(P.fg), archive: [P.stop, P.bg] };
  }
  const plain = s.style === 'plain';
  const ink = !plain && (s.ground === 'ink' || (s.nightInk !== false && (hour >= 23 || hour < 7)));
  if (plain) {
    return { name: 'plain', ask: ['#3a2c10', '#f3d48a'], fresh: ['#1f3a2c', '#bfe8cf'], calm: ['#191714', '#8a8174'], usage: ['#000000', '#ffffff'], hide: ['#2b2924', '#e8e0d0'], archive: ['#4a1f1a', '#f3c9c0'] };
  }
  if (ink) {
    return { name: 'ink', ask: ['#1d1a16', '#e0b354'], fresh: ['#1d1a16', '#78c9a4'], calm: ['#1d1a16', '#9a9184'], usage: ['#1d1a16', '#efe8da'], hide: ['#2e2a24', '#efe8da'], archive: ['#5a231c', '#f3d9cf'] };
  }
  return { name: 'hanji', ask: ['#f6ebcf', '#8a5f0c'], fresh: ['#e9efe2', '#2a7558'], calm: ['#f3eee2', '#6a6357'], usage: ['#f3eee2', '#23201b'], hide: ['#efe9dc', '#23201b'], archive: ['#a8392b', '#f6e7d8'] };
}

/**
 * §20.2: the AIs the usage key steps through, from GET /api/plan-usage/overview on the hub and on
 * this computer ({ providers: [{ provider, displayName, installed, authenticated, planLabel, usage }] }).
 * Only the ones signed in with a reading; for each, the newer of the two readings (pickUsage).
 * Claude first, then Gemini, then Codex.
 */
export function pickUsages(...overviews) {
  const order = ['claude', 'gemini', 'codex'];
  const byProvider = new Map();
  for (const overview of overviews) {
    for (const item of overview?.providers ?? []) {
      if (!order.includes(item?.provider) || !item.installed || !item.authenticated || !item.usage) continue;
      const before = byProvider.get(item.provider);
      byProvider.set(item.provider, {
        provider: item.provider,
        name: item.displayName || before?.name || item.provider,
        plan: item.planLabel ?? before?.plan ?? null,
        usage: pickUsage(before?.usage, item.usage),
      });
    }
  }
  return order.filter((provider) => byProvider.has(provider)).map((provider) => byProvider.get(provider));
}

const paint = ([background, color]) => ({ background, color });

export class DeckLink {
  /**
   * @param {object} deps
   * @param {string} deps.userData
   * @param {() => any[]} deps.hosts
   * @param {() => any} deps.hubHost
   * @param {() => any} deps.localHost
   * @param {(host: any) => Promise<string|null>} deps.getToken
   * @param {(url: string, opts?: object) => Promise<any>} deps.fetchJson
   * @param {(name: string) => string|undefined} deps.sealFor
   * @param {(hostId: string, sessionId: string) => void} deps.onOpen
   * @param {(mode: 'project'|'finished', step: number) => void} [deps.onNav] the right knobs browse naru
   */
  constructor(deps) {
    this.deps = deps;
    this.clients = new Set();
    this.token = crypto.randomBytes(24).toString('hex');
    this.server = null;
    this.timer = null;
    this.last = { sessions: [], settings: null, usage: null, usages: null, theme: null, online: false };
    this.usageAt = 0;
    this.themeAt = 0;
    this.lastThemeVersion = null;
    this.sideAt = 0;
    this.pushToken = null;
  }

  get file() {
    return path.join(this.deps.userData, 'deck.json');
  }

  async start() {
    this.server = http.createServer((request, response) => this.handleHttp(request, response));
    const wss = new WebSocketServer({ noServer: true });
    this.server.on('upgrade', (request, socket, head) => {
      const url = new URL(request.url || '/', 'http://127.0.0.1');
      if (url.pathname !== '/deck' || url.searchParams.get('token') !== this.token) {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => this.onClient(ws));
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(DECK_PORT, '127.0.0.1', resolve);
    });
    this.port = this.server.address().port;
    await this.writeHandshake();
  }

  async writeHandshake() {
    if (!this.port) return;
    const lang = this.deps.language?.() || 'en';
    await fs.writeFile(this.file, `${JSON.stringify({ port: this.port, token: this.token, pid: process.pid, lang, appRoot: APP_ROOT })}\n`, { mode: 0o600 });
  }

  setLanguage(lang) {
    const next = lang || 'en';
    this.last = { ...this.last, lang: next };
    void this.writeHandshake().catch(() => undefined);
    this.broadcast({ type: 'state', ...this.last });
  }

  /** D3: forces an immediate /api/deck/theme refresh & broadcast when a theme is applied locally. */
  async refreshThemeNow() {
    this.themeAt = 0;
    await this.poll();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    for (const ws of this.clients) ws.close();
    this.server?.close();
    void fs.rm(this.file, { force: true });
  }

  /** POST /next: the DeckBridge top side key (its press command). Shows, never acts. */
  handleHttp(request, response) {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    // The two DeckBridge side keys' press commands: /next (top) and /side/bottom.
    if (request.method === 'POST' && (url.pathname === '/next' || url.pathname === '/side/bottom')) {
      this.broadcast({ type: 'side', key: url.pathname === '/next' ? 'top' : 'bottom' });
      response.writeHead(204).end();
      return;
    }
    response.writeHead(404).end();
  }

  onClient(ws) {
    this.clients.add(ws);
    ws.on('close', () => {
      this.clients.delete(ws);
      if (this.clients.size === 0) { clearInterval(this.timer); this.timer = null; }
    });
    ws.on('message', (raw) => {
      let message;
      try { message = JSON.parse(String(raw)); } catch { return; }
      if (message?.type === 'open' && typeof message.sessionId === 'string') this.open(message.computerId, message.sessionId);
      if (message?.type === 'settings' && message.settings && typeof message.settings === 'object') void this.saveSettings(message.settings);
      if (message?.type === 'select') this.onSelect(typeof message.sessionId === 'string' ? message : null);
      if (message?.type === 'nav' && (message.mode === 'project' || message.mode === 'finished') && Number.isFinite(message.step)) this.deps.onNav?.(message.mode, Math.sign(message.step));
      if (message?.type === 'hide' && typeof message.sessionId === 'string') void this.hide(message.computerId, message.sessionId);
      if (message?.type === 'archive' && typeof message.sessionId === 'string') void this.archive(message.computerId, message.sessionId);
    });
    ws.send(JSON.stringify({ type: 'state', ...this.last }));
    if (!this.timer) {
      void this.poll();
      this.timer = setInterval(() => void this.poll(), POLL_MS);
    }
  }

  broadcast(message) {
    const payload = JSON.stringify(message);
    for (const ws of this.clients) if (ws.readyState === 1) ws.send(payload);
  }

  hostFor(computerId) {
    const hosts = this.deps.hosts();
    if (computerId) {
      const found = hosts.find((host) => host.id === computerId || host.computerId === computerId);
      if (found) return found;
    }
    return this.deps.hubHost();
  }

  open(computerId, sessionId) {
    const host = this.hostFor(computerId);
    if (host) this.deps.onOpen(host.id, sessionId);
  }

  async authed(host, pathname, init = {}) {
    if (!host?.url) return null;
    const token = host.localMode ? null : await this.deps.getToken(host);
    const headers = { ...(init.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    return this.deps.fetchJson(`${host.url}${pathname}`, { timeoutMs: 4000, ...init, headers });
  }

  async poll() {
    const hub = this.deps.hubHost();
    const local = this.deps.localHost();
    const [rows, shared] = await Promise.all([
      this.authed(hub, '/api/deck/sessions'),
      // One set of deck settings for every deck (hidden list, look, seating), kept on the hub, so two
      // decks on two computers show the same thing (2026-11-17). The header tells the hub a deck is
      // connected (Settings > Computer shows the deck section there).
      this.authed(hub, '/api/deck/settings', { headers: { 'x-naru-deck': '1' } }),
    ]);
    // Hub out of reach: this computer's own copy, so the deck still draws.
    const settings = shared ?? (local && local !== hub ? await this.authed(local, '/api/deck/settings') : null);
    if (Date.now() - this.usageAt > USAGE_MS) {
      this.usageAt = Date.now();
      // GET /api/plan-usage/overview: Claude · Gemini · Codex, each { usage: { fiveHour, weekly, models, fetchedAt } }.
      // Same accounts everywhere, but each computer reads them on its own: per AI the newer reading,
      // and the per-model windows (Fable) from whichever has them. `usage` (Claude alone) stays for
      // a deck plugin older than §20.
      const [fromHub, fromLocal] = await Promise.all([this.authed(hub, '/api/plan-usage/overview'), local && local !== hub ? this.authed(local, '/api/plan-usage/overview') : null]);
      if (fromHub?.providers || fromLocal?.providers) {
        this.last.usages = pickUsages(fromHub, fromLocal);
        this.last.usage = this.last.usages.find((item) => item.provider === 'claude')?.usage ?? null;
      }
    }
    if (typeof rows?.themeVersion === 'string' && rows.themeVersion !== this.lastThemeVersion) {
      this.lastThemeVersion = rows.themeVersion;
      this.themeAt = 0;
    }
    if (Date.now() - this.themeAt > THEME_MS) {
      this.themeAt = Date.now();
      // §21: the deck's colours, fonts, copy and derived art for the active theme (the hub keeps the choice).
      const theme = await this.authed(hub, '/api/deck/theme');
      if (theme && typeof theme === 'object' && typeof theme.id === 'string') this.last.theme = theme;
    }
    const online = Array.isArray(rows?.sessions);
    const sessions = online ? rows.sessions.map((row) => {
      const computerName = row.computerName ?? hub?.name ?? null;
      return { ...row, computerId: row.computerId ?? hub?.computerId ?? hub?.id ?? null, computerName, seal: this.deps.sealFor(computerName ?? '') ?? (computerName ?? '?').slice(0, 1) };
    }) : this.last.sessions;
    this.last = { sessions, settings: settings ?? this.last.settings, usage: this.last.usage, usages: this.last.usages ?? null, theme: this.last.theme ?? null, online, at: new Date().toISOString(), localComputerId: local?.computerId ?? null, lang: this.deps.language?.() || 'en' };
    this.broadcast({ type: 'state', ...this.last });
    void this.syncFinishSummary().catch(() => undefined);
    if (Date.now() - this.sideAt > SIDE_KEYS_MS || sideTheme(this.last.settings, undefined, this.last.theme).name !== this.sideThemeName) {
      this.sideAt = Date.now();
      void this.pushSideKeys().catch(() => undefined);
    }
  }

  /**
   * §7: "끝나면 바로 요약" lives in the deck settings, but every computer summarizes its
   * own sessions, so copy it into each computer's summarizer (`onFinish`). Checked when
   * the wish changes and every 10 minutes (a computer that was off catches up).
   */
  async syncFinishSummary() {
    const want = this.last.settings?.finishSummary;
    if (typeof want !== 'boolean') return;
    if (this.finishSync?.want === want && Date.now() - this.finishSync.at < FINISH_SYNC_MS) return;
    this.finishSync = { want, at: Date.now() };
    await Promise.all(this.deps.hosts().map(async (host) => {
      const current = await this.authed(host, '/api/flow/settings');
      if (!current || current.onFinish === want) return;
      await this.authed(host, '/api/flow/settings', { method: 'PUT', body: JSON.stringify({ onFinish: want }), headers: { 'Content-Type': 'application/json' } });
    }));
  }

  /** A key was picked (or let go): the side keys say HIDE / ARCHIVE (OPEN when the pick came from the side key). */
  onSelect(selection) {
    this.selection = selection;
    void this.pushSideKeys().catch(() => undefined);
  }

  /** Hide from the deck only — the session stays in naru. Comes back when it does something new. */
  async hide(computerId, sessionId) {
    const key = `${computerId ?? ''}/${sessionId}`;
    const hidden = [...(this.last.settings?.hidden || []).filter((h) => h.key !== key), { key, at: new Date().toISOString() }];
    await this.saveSettings({ hidden });
  }

  /** Send the session to naru's archive on its own computer (same as the sidebar's hide). */
  async archive(computerId, sessionId) {
    const host = this.hostFor(computerId);
    await this.authed(host, `/api/providers/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
    await this.poll();
  }

  async saveSettings(settings) {
    const init = { method: 'PUT', body: JSON.stringify(settings), headers: { 'Content-Type': 'application/json' } };
    // On the hub, shared by every deck (see poll); this computer's copy only when the hub is out of reach.
    const saved = (await this.authed(this.deps.hubHost(), '/api/deck/settings', init)) ?? (await this.authed(this.deps.localHost(), '/api/deck/settings', init));
    if (saved) { this.last.settings = saved; this.broadcast({ type: 'state', ...this.last }); }
  }

  // ── DeckBridge side keys (§9) ──────────────────────────────────────────

  /** Which DeckBridge answers (patched on 39861, stock on 3000); asked again when it stops answering. */
  async findDeckBridge() {
    for (const url of DECKBRIDGE_URLS) {
      if (await this.deps.fetchJson(`${url}/api/settings`, { timeoutMs: 1500 })) return url;
    }
    return null;
  }

  async ensureSideKeys() {
    const found = await this.findDeckBridge();
    if (!found) return null;
    if (found !== this.deckbridge) { this.deckbridge = found; this.boundBottom = null; }
    const bottomKind = this.last.settings?.sideBottom ?? 'usage';
    if (this.pushToken && this.boundBottom === bottomKind) return this.pushToken;
    const tokenFile = path.join(this.deps.userData, 'deck-push-token');
    try { this.pushToken = (await fs.readFile(tokenFile, 'utf8')).trim() || null; } catch { this.pushToken = null; }
    if (!this.pushToken) {
      this.pushToken = null;
      const created = await this.deps.fetchJson(`${this.deckbridge}/api/push-tokens`, {
        method: 'POST', body: JSON.stringify({ name: 'naru' }), headers: { 'Content-Type': 'application/json' }, timeoutMs: 3000,
      });
      const plain = created?.token ?? null;
      if (!plain) return null;
      this.pushToken = plain;
      await fs.writeFile(tokenFile, `${plain}\n`, { mode: 0o600 });
    }
    // Bind the two side keys to naru's channels once (DeckBridge keeps them in its settings.json).
    const settings = await this.deps.fetchJson(`${this.deckbridge}/api/settings`, { timeoutMs: 3000 });
    const device = Array.isArray(settings?.devices) ? settings.devices[0] : null;
    const press = { pressAction: 'command', pressCommand: `curl -s -X POST http://127.0.0.1:${this.port}/side/bottom` };
    const bottom = bottomKind === 'clock' ? { widget: 'clock', ...press } : { widget: 'external', param: SIDE_BOTTOM.channel, expire: 'dim', ...press };
    const top = { widget: 'external', param: SIDE_TOP.channel, expire: 'dim', pressAction: 'command', pressCommand: `curl -s -X POST http://127.0.0.1:${this.port}/next` };
    const keys = device?.extraKeys || {};
    if (device && (keys[SIDE_TOP.wire]?.param !== SIDE_TOP.channel || keys[SIDE_TOP.wire]?.pressCommand !== top.pressCommand
      || keys[SIDE_BOTTOM.wire]?.widget !== bottom.widget || keys[SIDE_BOTTOM.wire]?.pressCommand !== bottom.pressCommand)) {
      device.extraKeys = { ...(device.extraKeys || {}), [SIDE_TOP.wire]: top, [SIDE_BOTTOM.wire]: bottom };
      await this.deps.fetchJson(`${this.deckbridge}/api/settings`, {
        method: 'POST', body: JSON.stringify(settings), headers: { 'Content-Type': 'application/json' }, timeoutMs: 3000,
      });
    }
    if (device) this.boundBottom = bottomKind;
    return this.pushToken;
  }

  async push(channel, value) {
    const token = await this.ensureSideKeys();
    if (!token) return;
    await this.deps.fetchJson(`${this.deckbridge}/api/push/${channel}`, {
      method: 'POST', body: JSON.stringify(value), timeoutMs: 3000,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    });
  }

  async pushSideKeys() {
    const { sessions, usage, settings } = this.last;
    const theme = sideTheme(settings, undefined, this.last.theme);
    this.sideThemeName = theme.name;
    if (this.selection) {
      // A key is picked: the side keys act on it. ASCII only on these two keys.
      await this.push(SIDE_TOP.channel, { text: this.selection.fromSide ? 'OPEN' : 'HIDE', ...paint(this.selection.fromSide ? theme.fresh : theme.hide), ttl: 30 });
      await this.push(SIDE_BOTTOM.channel, { text: 'ARCHIVE', ...paint(theme.archive), ttl: 30 });
      return;
    }
    const ask = sessions.filter((row) => row.state === 'wait').length;
    const fresh = sessions.filter((row) => row.state === 'new').length;
    const top = ask
      ? { text: `ASK ${ask}\nNEW ${fresh}`, ...paint(theme.ask) }
      : fresh ? { text: `NEW ${fresh}`, ...paint(theme.fresh) } : { text: 'CALM', ...paint(theme.calm) };
    await this.push(SIDE_TOP.channel, { ...top, ttl: 60 });
    const bottomKind = settings?.sideBottom ?? 'usage';
    let bottom = null;
    if (bottomKind === 'usage' && usage) {
      const left = (window) => (window && Number.isFinite(window.usedPct) ? `${Math.max(0, Math.round(100 - window.usedPct))}%` : '--');
      // What is left; the 5-hour window only while the plan has one, then each model's week (Fable → FB).
      const lines = ['LEFT'];
      if (usage.fiveHour) lines.push(`5H ${left(usage.fiveHour)}`);
      lines.push(`WK ${left(usage.weekly)}`);
      for (const model of (usage.models || []).slice(0, 2)) lines.push(`${String(model.name).replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase() || 'MD'} ${left(model)}`);
      bottom = { text: lines.join('\n') };
    } else if (bottomKind === 'running') {
      bottom = { text: `RUN ${sessions.filter((row) => row.state === 'run').length}` };
    } else if (bottomKind === 'blank') {
      bottom = { text: ' ' };
    }
    if (bottom) await this.push(SIDE_BOTTOM.channel, { ...paint(theme.usage), ...bottom, ttl: 120 });
  }
}
