// naru desktop (M3, docs/specs/multi-machine.md §3, §6): the computers this
// app shows, kept in <userData>/hosts.json as { id, name, url, icon, order }.
// The local computer is always in the list (id "local", url resolved at start).
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const LOCAL_ID = 'local';

// What each computer goes by on the computer button and the deck, keyed by the name it reports.
// src/shared/computerSeal.ts holds the same syllables for the web screens: change both.
const COMPUTER_LABELS = {};

/** `seals` are the syllables set by Rename, kept on the hub and winning over the table. */
export const computerLabelFor = (name, seals = {}) => ({ ...COMPUTER_LABELS[name], ...(seals[name] ? { seal: seals[name] } : {}) });

/** A Rename entry: '' (back to the default), one character, or null when it is longer. */
export function parseSeal(input) {
  const seal = String(input ?? '').trim();
  return !seal || [...new Intl.Segmenter().segment(seal)].length === 1 ? seal : null;
}

export function normalizeHostUrl(input) {
  const trimmed = String(input || '').trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

/**
 * naru (one-list, 2026-12-01): the hub's list is the one list. Given this app's hosts and
 * the hub's answer to GET /api/hub/computers, what to change so the app shows exactly
 * this computer, the hub, and the hub's working computers. Access-only computers (the
 * hub's `updateOnly`) and computers the hub no longer lists leave the app.
 * Returns null when it cannot decide safely (no hub answer, or this computer's id unknown,
 * which could add itself twice).
 */
export function planHubMirror(hosts, hubAnswer, { hubHostId }) {
  if (!hubAnswer || !Array.isArray(hubAnswer.computers)) return null;
  const local = hosts.find((host) => host.id === LOCAL_ID);
  if (!local?.computerId) return null;
  const working = hubAnswer.computers.filter((computer) => computer && typeof computer.id === 'string' && typeof computer.origin === 'string');
  const add = [];
  const rename = [];
  for (const computer of working) {
    if (computer.id === local.computerId) continue;
    const known = hosts.find((host) => host.id === computer.id || (host.url && host.url === computer.origin));
    if (!known) add.push({ id: computer.id, name: computer.name || new URL(computer.origin).hostname.split('.')[0], url: computer.origin });
    else if (computer.name && known.name !== computer.name) rename.push({ id: known.id, name: computer.name });
  }
  const keep = new Set([LOCAL_ID, hubHostId, ...working.map((computer) => computer.id)]);
  const remove = hosts
    .filter((host) => !keep.has(host.id) && !working.some((computer) => host.url && host.url === computer.origin))
    .map((host) => host.id);
  return { add, rename, remove };
}

export class HostsStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.hosts = [];
    // Until the user reorders the list, computers sort by name, so the Mac
    // app and the Windows app show the same order and the same Ctrl/Cmd+N
    // reaches the same computer (multi-machine §3).
    this.customOrder = false;
    // Last known syllables from the hub, so the list keeps them while the hub is off.
    this.seals = {};
  }

  async load() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      this.hosts = Array.isArray(parsed?.hosts) ? parsed.hosts.filter((host) => host && host.id) : [];
      this.customOrder = parsed?.customOrder === true;
      this.seals = parsed?.seals && typeof parsed.seals === 'object' ? parsed.seals : {};
    } catch {
      this.hosts = [];
    }
    if (!this.hosts.some((host) => host.id === LOCAL_ID)) {
      this.hosts.unshift({ id: LOCAL_ID, name: os.hostname().replace(/\.local$/i, ''), url: null, icon: null, order: 0, local: true });
    }
    this.normalizeOrder();
    return this.list();
  }

  async save() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, `${JSON.stringify({ hosts: this.hosts, customOrder: this.customOrder, seals: this.seals }, null, 2)}\n`);
  }

  normalizeOrder() {
    if (this.customOrder) {
      this.hosts.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    } else {
      this.hosts.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }));
    }
    this.hosts.forEach((host, index) => { host.order = index; });
  }

  list() {
    return this.hosts.map((host) => ({ ...host }));
  }

  get(id) {
    return this.hosts.find((host) => host.id === id) || null;
  }

  /** Adds a computer by its ts.net address; the id is the computer's own id from /api/computer. */
  async add({ id, name, url, icon }) {
    const existing = this.hosts.find((host) => host.id === id || host.url === url);
    if (existing) {
      Object.assign(existing, { name, url, icon });
    } else {
      this.hosts.push({ id, name, url, icon: icon || null, order: this.hosts.length });
    }
    this.normalizeOrder();
    await this.save();
    return this.list();
  }

  async update(id, patch) {
    const host = this.get(id);
    if (!host) return this.list();
    Object.assign(host, patch);
    this.normalizeOrder();
    await this.save();
    return this.list();
  }

  /** True when the hub's syllables differ from the ones kept here (and now replace them). */
  async setSeals(seals) {
    if (JSON.stringify(seals) === JSON.stringify(this.seals)) return false;
    this.seals = seals;
    await this.save();
    return true;
  }

  /** Applies a planHubMirror plan in one save; true when anything changed. */
  async applyMirror(plan) {
    if (!plan || (!plan.add.length && !plan.rename.length && !plan.remove.length)) return false;
    for (const { id, name, url } of plan.add) this.hosts.push({ id, name, url, icon: null, order: this.hosts.length });
    for (const { id, name } of plan.rename) {
      const host = this.get(id);
      if (host) host.name = name;
    }
    this.hosts = this.hosts.filter((host) => host.id === LOCAL_ID || !plan.remove.includes(host.id));
    this.normalizeOrder();
    await this.save();
    return true;
  }

  async remove(id) {
    if (id === LOCAL_ID) return this.list();
    this.hosts = this.hosts.filter((host) => host.id !== id);
    this.normalizeOrder();
    await this.save();
    return this.list();
  }

  async move(id, delta) {
    const index = this.hosts.findIndex((host) => host.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= this.hosts.length) return this.list();
    const [host] = this.hosts.splice(index, 1);
    this.hosts.splice(target, 0, host);
    this.customOrder = true;
    this.hosts.forEach((entry, order) => { entry.order = order; });
    await this.save();
    return this.list();
  }
}

export { LOCAL_ID };
