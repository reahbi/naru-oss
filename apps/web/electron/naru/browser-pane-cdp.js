// naru desktop (M17, docs/specs/side-view.md §15.6): lends one conversation's browser
// pane to its computer's naru server, so Claude's browser tools (Playwright over CDP)
// work in the very tabs the person sees. To Playwright this looks like a browser whose
// only pages are the pane's tabs: naru's own views, other conversations' panes and the
// rest of the app are never listed or reachable. Browser-level commands are answered
// here (new tab → a pane tab, close → that pane tab); page commands go to that tab's
// `webContents.debugger`.
import WebSocket from 'ws';

const RETRY_MS = [1000, 2000, 5000, 10000, 30000];
/** A link that lasted this long worked: the next drop is tried again at once. A shorter one backs off
 *  (a server from before 2026-12-16 closes it whenever another app has the same conversation). */
const STEADY_MS = 20_000;
/** After Claude's input, the pane counts as "Claude is working" this long. */
const AGENT_ACTIVE_MS = 3000;
const AGENT_METHODS = /^(Input\.|Page\.navigate$|Page\.reload$|Page\.navigateToHistoryEntry$)/;

export class PaneCdpLink {
  /**
   * @param {object} deps
   * @param {any} deps.pane
   * @param {import('./browser-pane.js').BrowserPanes} deps.panes
   * @param {() => Promise<{ url: string, token: string | null } | null>} deps.target  `wss://<host>[/c/<id>]/side-view-pane`
   * @param {() => string} deps.computerName
   */
  constructor(deps) {
    this.deps = deps;
    this.pane = deps.pane;
    this.ws = null;
    this.stopped = false;
    this.retry = 0;
    this.autoAttach = false;
    /** tabId → { sessionId, targetId } for tabs announced to Playwright */
    this.attached = new Map();
    /** tabId → the announcement in progress (a second caller waits for it, never announces twice) */
    this.attaching = new Map();
    /** Bumped by reset(): an announcement begun for the last Playwright connection is dropped. */
    this.epoch = 0;
    /** CDP session id → tabId: child sessions (iframes, workers) and aliases (newCDPSession) */
    this.childOf = new Map();
    this.aliases = new Map();
    this.browserAliases = new Set();
    this.aliasCount = 0;
    this.lastAgentInputAt = 0;
    this.agentUntil = 0;
    this.connect();
  }

  // ── the socket to the naru server ──────────────────────────────────────
  async connect() {
    if (this.stopped) return;
    const where = await this.deps.target().catch(() => null);
    if (!where?.url || this.stopped) return this.again();
    const url = `${where.url}?sessionId=${encodeURIComponent(this.pane.sessionId)}${where.token ? `&token=${encodeURIComponent(where.token)}` : ''}`;
    const ws = new WebSocket(url, { perMessageDeflate: false });
    this.ws = ws;
    let openedAt = 0;
    ws.on('open', () => {
      openedAt = Date.now();
      this.sendState();
    });
    ws.on('message', (data) => {
      let message;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      if (message.type === 'cdp-reset') this.reset();
      else if (message.type === 'cdp' && message.data) void this.command(message.data);
    });
    ws.on('close', () => {
      if (this.ws === ws) this.ws = null;
      this.reset();
      if (openedAt && Date.now() - openedAt >= STEADY_MS) this.retry = 0;
      this.again();
    });
    ws.on('error', () => undefined);
  }

  again() {
    if (this.stopped) return;
    const wait = RETRY_MS[Math.min(this.retry, RETRY_MS.length - 1)];
    this.retry += 1;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.connect(), wait);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.reset();
    this.ws?.close();
  }

  send(message) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  emit(data) {
    this.send({ type: 'cdp', data });
  }

  /** The tab the person is on, so Claude's next action goes there too. */
  sendState() {
    const tab = this.deps.panes.activeTab(this.pane);
    this.send({ type: 'state', activeTargetId: tab ? this.attached.get(tab.id)?.targetId ?? tab.targetId ?? null : null, computer: this.deps.computerName(), openedAgoMs: Math.max(0, Date.now() - (this.pane.openedAt || Date.now())) });
  }

  /** A click or key from the person (not one of Claude's dispatched events). */
  personInput() {
    if (Date.now() - this.lastAgentInputAt < 200) return;
    const now = Date.now();
    if (now - (this.lastPersonSent || 0) < 300) return;
    this.lastPersonSent = now;
    this.send({ type: 'input', at: now });
  }

  get agentActive() {
    return Date.now() < this.agentUntil;
  }

  // ── tabs as CDP targets ────────────────────────────────────────────────
  /** A new Playwright connection: forget what the last one was told. */
  reset() {
    this.epoch += 1;
    this.autoAttach = false;
    this.attaching.clear();
    for (const tabId of this.attached.keys()) this.detachTab(tabId, false);
    this.attached.clear();
    this.childOf.clear();
    this.aliases.clear();
    this.browserAliases.clear();
  }

  /**
   * Announces a tab to Playwright once. Opening a tab calls this twice at the same moment
   * (tabsChanged() from panes.open() and Target.createTarget itself); two announcements of
   * one target make Playwright throw "Duplicate target" and take the naru server down.
   */
  attachTab(tab) {
    if (!tab?.view) return Promise.resolve(null);
    if (this.attached.has(tab.id)) return Promise.resolve(this.attached.get(tab.id));
    const pending = this.attaching.get(tab.id);
    if (pending) return pending;
    const epoch = this.epoch;
    const attempt = this.announceTab(tab, epoch).finally(() => {
      if (this.attaching.get(tab.id) === attempt) this.attaching.delete(tab.id);
    });
    this.attaching.set(tab.id, attempt);
    return attempt;
  }

  async announceTab(tab, epoch) {
    const contents = tab.view.webContents;
    const debuggee = contents.debugger;
    try {
      if (!debuggee.isAttached()) debuggee.attach('1.3');
    } catch {
      return null;
    }
    let targetInfo;
    try {
      ({ targetInfo } = await debuggee.sendCommand('Target.getTargetInfo'));
    } catch {
      return null;
    }
    // A new Playwright connection came meanwhile (it is told afresh), or the tab closed.
    if (epoch !== this.epoch || contents.isDestroyed()) return null;
    if (this.attached.has(tab.id)) return this.attached.get(tab.id);
    tab.targetId = targetInfo.targetId;
    const entry = { sessionId: `pane-${tab.id}`, targetId: targetInfo.targetId, contents };
    entry.onMessage = (_event, method, params, childSession) => {
      if (method === 'Target.attachedToTarget' && params?.sessionId) this.childOf.set(params.sessionId, tab.id);
      if (method === 'Target.detachedFromTarget' && params?.sessionId) this.childOf.delete(params.sessionId);
      this.emit({ method, params, sessionId: childSession || entry.sessionId });
    };
    entry.onDetach = () => {
      if (this.attached.get(tab.id) === entry) this.detachTab(tab.id, true);
    };
    debuggee.on('message', entry.onMessage);
    debuggee.on('detach', entry.onDetach);
    this.attached.set(tab.id, entry);
    this.emit({ method: 'Target.attachedToTarget', params: { sessionId: entry.sessionId, targetInfo: this.info(tab, entry), waitingForDebugger: false } });
    return entry;
  }

  detachTab(tabId, announce) {
    const entry = this.attached.get(tabId);
    if (!entry) return;
    this.attached.delete(tabId);
    const debuggee = entry.contents.isDestroyed() ? null : entry.contents.debugger;
    debuggee?.off('message', entry.onMessage);
    debuggee?.off('detach', entry.onDetach);
    try {
      if (debuggee?.isAttached()) debuggee.detach();
    } catch { /* already gone */ }
    for (const [session, owner] of this.childOf) if (owner === tabId) this.childOf.delete(session);
    for (const [session, owner] of this.aliases) if (owner === tabId) this.aliases.delete(session);
    if (announce) this.emit({ method: 'Target.detachedFromTarget', params: { sessionId: entry.sessionId, targetId: entry.targetId } });
  }

  info(tab, entry) {
    const contents = entry.contents;
    return {
      targetId: entry.targetId,
      type: 'page',
      title: contents.isDestroyed() ? '' : contents.getTitle(),
      url: contents.isDestroyed() ? '' : contents.getURL(),
      attached: true,
      canAccessOpener: false,
      browserContextId: 'naru-pane',
    };
  }

  /** The pane woke, opened or closed a tab (browser-pane.js calls this). */
  tabsChanged() {
    if (this.autoAttach) {
      const live = new Set(this.pane.tabs.filter((tab) => tab.view).map((tab) => tab.id));
      for (const tabId of [...this.attached.keys()]) if (!live.has(tabId)) this.detachTab(tabId, true);
      for (const tab of this.pane.tabs) if (tab.view && !this.attached.has(tab.id)) void this.attachTab(tab);
    }
    this.sendState();
  }

  tabOfTarget(targetId) {
    for (const [tabId, entry] of this.attached) if (entry.targetId === targetId) return this.pane.tabs.find((tab) => tab.id === tabId) ?? null;
    return this.pane.tabs.find((tab) => tab.targetId === targetId) ?? null;
  }

  // ── commands from Playwright ───────────────────────────────────────────
  async command(message) {
    const { id, method, params = {}, sessionId } = message;
    const reply = (result) => this.emit({ id, sessionId, result });
    const fail = (error) => this.emit({ id, sessionId, error: { code: -32000, message: String(error?.message || error) } });
    try {
      if (!sessionId || this.browserAliases.has(sessionId)) return reply(await this.browserCommand(method, params));
      const tabId = this.aliases.get(sessionId) ?? this.childOf.get(sessionId) ?? [...this.attached].find(([, entry]) => entry.sessionId === sessionId)?.[0];
      const entry = tabId ? this.attached.get(tabId) : null;
      if (!entry || entry.contents.isDestroyed()) return fail('No target with given id found');
      if (AGENT_METHODS.test(method)) this.agentWorked();
      const child = this.childOf.has(sessionId) ? sessionId : undefined;
      const result = await entry.contents.debugger.sendCommand(method, params, child);
      if (!child && method === 'Input.dispatchKeyEvent') this.browserKey(tabId, params);
      return reply(result);
    } catch (error) {
      return fail(error);
    }
  }

  /**
   * Keys Chrome itself handles (back, forward, reload) never reach a page through CDP;
   * Claude presses them as it would in Chrome, so the pane does what Chrome would.
   */
  browserKey(tabId, params) {
    if (params.type !== 'keyDown' && params.type !== 'rawKeyDown') return;
    const modifiers = Number(params.modifiers) || 0;
    const alt = (modifiers & 1) !== 0;
    const meta = (modifiers & 4) !== 0 || (modifiers & 2) !== 0;
    const key = String(params.key || '');
    const { hostId, sessionId } = this.pane;
    const tab = this.pane.tabs.find((row) => row.id === tabId);
    const contents = tab?.view?.webContents;
    // Only as Chrome does it: not while a text box has the caret (there the arrows move it).
    const nav = (action) => {
      if (!contents || contents.isDestroyed()) return;
      void contents.executeJavaScript('(() => { const e = document.activeElement; return Boolean(e && (e.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName))); })()')
        .catch(() => false)
        .then((typing) => { if (!typing || action === 'reload') this.deps.panes.nav(hostId, sessionId, tabId, action); });
    };
    if ((alt && key === 'ArrowLeft') || (meta && key === '[') || key === 'BrowserBack') nav('back');
    else if ((alt && key === 'ArrowRight') || (meta && key === ']') || key === 'BrowserForward') nav('forward');
    else if (key === 'F5' || (meta && key.toLowerCase() === 'r')) nav('reload');
  }

  agentWorked() {
    const now = Date.now();
    this.lastAgentInputAt = now;
    const wasActive = this.agentActive;
    this.agentUntil = now + AGENT_ACTIVE_MS;
    if (!wasActive) this.deps.panes.push(this.pane);
    clearTimeout(this.agentTimer);
    this.agentTimer = setTimeout(() => this.deps.panes.push(this.pane), AGENT_ACTIVE_MS + 50);
  }

  async browserCommand(method, params) {
    const panes = this.deps.panes;
    const { hostId, sessionId } = this.pane;
    switch (method) {
      case 'Browser.getVersion':
        return { protocolVersion: '1.3', product: `Chrome/${process.versions.chrome}`, revision: '', userAgent: '', jsVersion: process.versions.v8 };
      case 'Target.setAutoAttach':
        this.autoAttach = true;
        setImmediate(() => this.tabsChanged());
        return {};
      case 'Target.getTargets':
        return { targetInfos: [...this.attached].map(([tabId, entry]) => this.info(this.pane.tabs.find((tab) => tab.id === tabId), entry)) };
      case 'Target.getTargetInfo': {
        const tab = params.targetId ? this.tabOfTarget(params.targetId) : null;
        const entry = tab ? this.attached.get(tab.id) : null;
        return { targetInfo: entry ? this.info(tab, entry) : { targetId: 'naru-pane-browser', type: 'browser', title: '', url: '', attached: true, canAccessOpener: false } };
      }
      case 'Target.getBrowserContexts':
        return { browserContextIds: [] };
      case 'Target.createTarget': {
        this.agentWorked();
        const tabId = panes.open(hostId, sessionId, params.url || 'about:blank', { newTab: true });
        const tab = this.pane.tabs.find((row) => row.id === tabId);
        const entry = await this.attachTab(tab);
        if (!entry) throw new Error('Could not open a tab in the side view.');
        return { targetId: entry.targetId };
      }
      case 'Target.closeTarget': {
        const tab = this.tabOfTarget(params.targetId);
        if (tab) panes.close(hostId, sessionId, tab.id);
        return { success: Boolean(tab) };
      }
      case 'Target.activateTarget': {
        const tab = this.tabOfTarget(params.targetId);
        if (tab) panes.select(hostId, sessionId, tab.id);
        return {};
      }
      case 'Target.attachToTarget': {
        const tab = this.tabOfTarget(params.targetId);
        if (!tab || !this.attached.has(tab.id)) throw new Error('No target with given id found');
        const alias = `pane-alias-${++this.aliasCount}`;
        this.aliases.set(alias, tab.id);
        return { sessionId: alias };
      }
      case 'Target.attachToBrowserTarget': {
        const alias = `pane-browser-${++this.aliasCount}`;
        this.browserAliases.add(alias);
        return { sessionId: alias };
      }
      case 'Target.detachFromTarget':
        this.aliases.delete(params.sessionId);
        this.browserAliases.delete(params.sessionId);
        return {};
      default:
        // Browser.close, permissions, downloads…: nothing to do for a pane (and never quit the app).
        return {};
    }
  }
}
