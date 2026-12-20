'use strict';
// naru deck (M15, docs/specs/deck.md §5, §6.3–§6.5, §8): what the deck shows and does.
// Pure state: the plugin feeds it naru's rows and the device's input and draws view().

const { KEYS, eligible, rank, orderOf, assignSeats, keyOf } = require('./seats');
const { OVERLAY_GUARD_MS } = require('./summary');

const SELECT_MS = 15_000;
/** Title flow: one key moves a line at most every FLOW_STEP_MS, the same key not before FLOW_KEY_MS. */
const FLOW_STEP_MS = 2_000;
const FLOW_KEY_MS = 4_000;
/** A note (§6.3): loud on the whole strip for BANNER_MS, then a sheet over the painting until it is seen. */
const BANNER_MS = 8_000;
/** A finished-work sheet nobody touched for this long folds into the small mark; a question keeps its sheet. */
const STAY_MS = 30 * 60_000;
/** Volume / brightness read-out on the strip after a knob turn. */
const OVERLAY_MS = 2_500;
const FRESH_MS = 2_000;
/** The usage key goes back to every AI on one key this long after its last press (§20.2). */
const USAGE_BACK_MS = 30_000;
const ANNOUNCE = new Set(['new', 'wait', 'stop', 'limit']);

class DeckModel {
  /**
   * @param {object} o
   * @param {(row: object) => void} [o.onOpen] second press: open in naru
   * @param {(row: object|null, fromSide: boolean) => void} [o.onSelect] a key was picked / let go (the side keys follow)
   * @param {(row: object) => void} [o.onHide] hide from the deck (stays in naru)
   * @param {(row: object) => void} [o.onArchive] send to naru's archive
   * @param {(row: object) => number} [o.linesOf] how many title lines a key has (flow)
   * @param {number} [o.seatCount] visible session-key count for this device (default KEYS = 8)
   * @param {boolean} [o.allowFlow] whether long titles scroll (false for page-batch devices)
   * @param {number} [o.visibleTitleLines] how many lines fit on a key before scrolling (default 3, compact = 2)
   * @param {string} [o.summaryMode] 'physical-strip' | 'virtual-strip' | 'infobar-overlay' | 'full-overlay'
   */
  constructor({ now = () => Date.now(), onOpen = () => {}, onSelect = () => {}, onHide = () => {}, onArchive = () => {}, linesOf = () => 0, visibleLinesOf = null, seatCount = KEYS, allowFlow = true, visibleTitleLines = 3, summaryMode = 'physical-strip' } = {}) {
    this.now = now;
    this.onOpen = onOpen;
    this.onSelect = onSelect;
    this.onHide = onHide;
    this.onArchive = onArchive;
    this.linesOf = linesOf;
    this.visibleLinesOf = typeof visibleLinesOf === 'function' ? visibleLinesOf : null;
    this.seatCount = Math.max(1, Math.floor(Number(seatCount) || KEYS));
    this.allowFlow = allowFlow !== false;
    this.visibleTitleLines = Math.max(1, Math.floor(Number(visibleTitleLines) || 3));
    this.summaryMode = summaryMode || 'physical-strip';
    this.overlayGuardUntil = 0;
    this._overlayActive = false;
    this.flow = new Map(); // key -> { offset, at }
    // Just hidden / archived here: kept out at once, before naru's answer comes back (30 s).
    this.pending = new Map(); // key -> { at, until }
    this.flowAt = 0;
    this.rows = [];
    this.settings = {};
    this.lang = null;
    this.localComputerId = null;
    this.usage = null; // Claude's plan usage alone, from an older desktop app { fiveHour, weekly, models }
    this.usages = null; // every connected AI [{ provider, name, plan, usage }] (§20.2)
    this.usagePage = -1; // -1 = every AI on one key, else the AI shown in full
    this.usageBackAt = 0;
    this.theme = null; // naru's theme for the deck (§21): { id, sumuk, first, light, dark }
    this.online = false;
    this.seats = new Array(this.seatCount).fill(null);
    this.more = 0;
    this.seatPage = 0;
    this.pages = 1;
    this.selected = null; // { key, until, page, fromSide }
    this.banners = []; // notes, oldest first: [{ key, until (0 = not shown yet), stayUntil }]
    this.marks = new Set(); // finished sessions whose note folded away unseen (the small mark on the painting)
    this.paintingOffset = 0; // a hand turn of the idle painting (no knob since 2026-11-16; kept for the view)
    this.overlay = null; // { kind: 'volume' | 'bright', value, muted, until }
    this.prev = new Map(); // key -> state
    this.fresh = new Map(); // key -> until
    this.frame = 0;
    this.seeded = false;
  }

  byKey(key) {
    return this.rows.find((row) => keyOf(row) === key) || null;
  }

  /** Hidden from the deck until the session does something new (settings.hidden: [{ key, at }]). */
  hidden(row) {
    const key = keyOf(row);
    const local = this.pending.get(key);
    if (local && this.now() < local.until && !(Date.parse(row.since) > Date.parse(local.at))) return true;
    const entry = (this.settings.hidden || []).find((h) => h.key === key);
    return Boolean(entry && !(Date.parse(row.since) > Date.parse(entry.at)));
  }

  keepOut(row) {
    const t = this.now();
    this.pending.set(keyOf(row), { at: new Date(t).toISOString(), until: t + 30_000 });
  }

  /** The sessions in key order (settings.order: recent by default, or urgent). */
  ranked() {
    return rank(this.shown(), orderOf(this.settings));
  }

  /** Most urgent first, whatever the key order: what the top side key, a strip tap and the idle strip pick. */
  urgent() {
    return rank(this.shown(), 'urgent');
  }

  shown() {
    return eligible(this.rows, this.settings, this.now(), this.localComputerId).filter((row) => !this.hidden(row));
  }

  /** The settings the drawing reads: the deck's own, the language and naru's theme (§21). */
  lookSettings() {
    return { ...this.settings, ...(this.lang ? { lang: this.lang } : {}), ...(this.theme ? { theme: this.theme } : {}) };
  }

  update({ sessions, settings, online, localComputerId, usage, usages, lang, theme }) {
    if (settings) this.settings = settings;
    if (theme && typeof theme === 'object') this.theme = theme;
    if (typeof lang === 'string' && lang) this.lang = lang;
    if (usage !== undefined) this.usage = usage;
    if (Array.isArray(usages)) this.usages = usages;
    if (this.usagePage >= this.usageList().length) this.usagePage = -1;
    if (localComputerId !== undefined) this.localComputerId = localComputerId;
    this.online = Boolean(online);
    if (!Array.isArray(sessions)) return;
    this.rows = sessions;
    const t = this.now();
    for (const row of this.rows) {
      const key = keyOf(row);
      const before = this.prev.get(key);
      // §6.3: announce a session that just finished, asks, stopped or hit the limit — not the rows seen at start.
      if (this.seeded && before !== row.state && ANNOUNCE.has(row.state) && before !== undefined && before !== 'seen') {
        if (this.settings.finishBanner !== false && !this.banners.some((b) => b.key === key)) this.banners.push({ key, until: 0 });
        if (row.state === 'new') this.fresh.set(key, t + FRESH_MS);
      }
      this.prev.set(key, row.state);
    }
    this.seeded = true;
    if (!this.selected) this.reseat();
    this.syncOverlayTransition();
  }

  /** Whether a temporary key-grid overlay is currently covering the keys (Mode C detail / Mode D auto+detail). */
  isFullOverlayActive() {
    if (!this.online) return false;
    if (this.summaryMode === 'full-overlay') {
      if (this.selected && this.byKey(this.selected.key)) return true;
      const note = this.shownNote();
      return Boolean(note && !note.sheet);
    }
    if (this.summaryMode === 'infobar-overlay') {
      return Boolean(this.selected && this.byKey(this.selected.key));
    }
    return false;
  }

  /** Arms the 400 ms misclick guard whenever an overlay opens or closes. */
  syncOverlayTransition() {
    const active = this.isFullOverlayActive();
    if (active !== this._overlayActive) {
      this._overlayActive = active;
      this.overlayGuardUntil = this.now() + OVERLAY_GUARD_MS;
    }
  }

  isGuarded() {
    return this.now() < this.overlayGuardUntil;
  }

  setSummaryMode(mode) {
    if (!mode || mode === this.summaryMode) return false;
    this.summaryMode = mode;
    this._overlayActive = this.isFullOverlayActive();
    return true;
  }

  /** Changes the visible seat key capacity (e.g., 5 on Mini, 8 on Plus, 13 on MK.2, 29 on XL). */
  setSeatCount(count) {
    const next = Math.max(1, Math.floor(Number(count) || KEYS));
    if (next === this.seatCount) return false;
    this.seatCount = next;
    if (!this.selected) this.reseat();
    else {
      const resized = new Array(next).fill(null);
      for (let i = 0; i < Math.min(next, this.seats.length); i++) resized[i] = this.seats[i];
      this.seats = resized;
    }
    return true;
  }

  reseat() {
    const result = assignSeats(this.seats, this.ranked(), {
      // Latest-first means the keys move up one when a session finishes; seat keeping is for 'urgent' only.
      keepSeats: orderOf(this.settings) === 'urgent' && this.settings.keepSeats !== false,
      page: this.seatPage,
      keys: this.seatCount,
    });
    this.seats = result.seats;
    this.more = result.more;
    this.pages = result.pages;
    this.seatPage = result.page;
  }

  select(key, fromSide = false) {
    this.selected = { key, until: this.now() + SELECT_MS, page: 0, fromSide };
    this.banners = this.banners.filter((b) => b.key !== key);
    this.marks.delete(key);
    this.onSelect(this.byKey(key), fromSide);
    this.syncOverlayTransition();
  }

  deselect() {
    if (this.selected) this.onSelect(null, false);
    this.selected = null;
    this.reseat();
    this.syncOverlayTransition();
  }

  open(key) {
    const row = this.byKey(key);
    if (this.selected) this.onSelect(null, false);
    this.selected = null;
    this.banners = this.banners.filter((b) => b.key !== key);
    this.marks.delete(key);
    if (row) this.onOpen(row);
    this.reseat();
    this.syncOverlayTransition();
  }

  /** §8: a key press. index 0..seatCount-1 = key position (row-major). */
  keyDown(index) {
    if (!this.online || this.isGuarded()) return;
    if (this.more && index === this.seatCount - 1) {
      this.seatPage = (this.seatPage + 1) % this.pages;
      this.reseat();
      return;
    }
    const key = this.seats[index];
    if (!key) return;
    if (this.selected?.key === key) this.open(key);
    else this.select(key);
  }

  /** Handles a key press while a Mode C / Mode D full-screen overlay is active. */
  overlayKeyDown(role) {
    if (!this.online || this.isGuarded()) return false;
    const picked = this.selected ? this.byKey(this.selected.key) : null;
    const note = !picked ? this.shownNote() : null;
    const target = picked || (note ? this.byKey(note.key) : null);
    if (!target) { this.syncOverlayTransition(); return false; }
    const targetKey = keyOf(target);

    if (role === 'open') { this.open(targetKey); return true; }
    if (role === 'close') {
      if (picked) this.deselect();
      else this.ack();
      return true;
    }
    if (role === 'hide') {
      // Safety invariant: destructive hide is strictly refused during auto notification overlays.
      if (!picked) return false;
      this.keepOut(picked);
      this.onHide(picked);
      this.deselect();
      return true;
    }
    if (role === 'archive') {
      // Safety invariant: destructive archive is strictly refused during auto notification overlays.
      if (!picked) return false;
      this.keepOut(picked);
      this.onArchive(picked);
      this.deselect();
      return true;
    }
    // Tapping an info tile during an auto notification promotes it to an explicit selection.
    if (!picked && (role === 'status' || role === 'title' || role === 'statusTitle' || role === 'summary1' || role === 'summary2')) {
      this.select(targetKey);
      return true;
    }
    return false;
  }

  /**
   * §8: the four knobs, the same on the user's own screen and on the naru screen. The plugin drives
   * knob 1 (screens, brightness), knob 2 (volume) and knob 4 (naru's own project / latest-work
   * browsing); here is knob 3: turn = step through the sessions on the strip, press = seen (put the
   * pick or the note away). Opening is the strip's second tap or the key's second press.
   */
  dial(index, kind, ticks = 0) {
    if (!this.online || index !== 2) return;
    if (kind === 'rotate') this.browse(ticks > 0 ? 1 : -1);
    else if (kind === 'press') this.ack();
  }

  /** Knob 3: the next (or previous) session in deck order, picked as if its key were pressed once. */
  browse(step) {
    const keys = this.ranked().map(keyOf);
    if (!keys.length) return;
    const at = this.selected ? keys.indexOf(this.selected.key) : -1;
    const next = at < 0 ? (step > 0 ? 0 : keys.length - 1) : (at + step + keys.length) % keys.length;
    this.select(keys[next]);
  }

  /** Knob 3 press: seen. Lets go of a pick, else puts the shown note away, else clears the marks. */
  ack() {
    if (this.selected) { this.deselect(); return; }
    const note = this.shownNote();
    if (note) { this.banners = this.banners.filter((b) => b !== note); this.syncOverlayTransition(); return; }
    this.marks.clear();
  }

  /**
   * §8: a strip tap, any of the four zones. A picked session opens (the second press); a note on the
   * strip is picked (its key lights up); plain painting picks the most urgent session.
   */
  tap() {
    if (!this.online) return;
    if (this.selected) { this.open(this.selected.key); return; }
    const note = this.shownNote();
    if (note) { this.select(note.key); return; }
    const urgent = this.urgent().find((row) => row.state === 'wait' || row.state === 'new');
    if (urgent) this.select(keyOf(urgent));
  }

  /** Knob 1 / knob 2 read-out over that knob's quarter of the strip (the plugin sets the value). */
  showOverlay(kind, value, muted = false, column = 0) {
    this.overlay = { kind, value, muted, column, until: this.now() + OVERLAY_MS };
  }

  /** The note the strip shows: the oldest one still loud, else the newest sheet. */
  shownNote() {
    const live = this.banners.filter((b) => this.byKey(b.key));
    const t = this.now();
    return live.find((b) => b.until === 0 || t <= b.until) || live[live.length - 1] || null;
  }

  /**
   * The two DeckBridge side keys. With a key picked: top = hide it from the deck, bottom = archive it.
   * Nothing picked: top = show the most urgent session (next), bottom = nothing.
   */
  side(which) {
    if (!this.online) return;
    const picked = this.selected && !this.selected.fromSide ? this.byKey(this.selected.key) : null;
    if (which === 'top') {
      if (!picked) { this.next(); return; }
      this.keepOut(picked);
      this.onHide(picked);
      this.deselect();
      return;
    }
    const target = this.selected ? this.byKey(this.selected.key) : null;
    if (which === 'bottom' && target) {
      this.keepOut(target);
      this.onArchive(target);
      this.deselect();
      return;
    }
    if (which === 'bottom') this.usageNext();
  }

  /** What the usage key draws: every AI the desktop app sent, or Claude alone from an older one. */
  usageList() {
    if (Array.isArray(this.usages)) return this.usages.filter((item) => item && item.usage);
    return this.usage ? [{ provider: 'claude', name: 'Claude', plan: null, usage: this.usage }] : [];
  }

  /** A press of the usage key (§20.2): every AI → Claude → Gemini → Codex → every AI. */
  usageNext() {
    const n = this.usageList().length;
    if (!n) return;
    this.usagePage = this.usagePage + 1 >= n ? -1 : this.usagePage + 1;
    this.usageBackAt = this.usagePage >= 0 ? this.now() + USAGE_BACK_MS : 0;
  }

  /** §9: the DeckBridge top side key — show the most urgent session, open it on the second press. */
  next() {
    if (!this.online) return;
    const urgent = this.urgent().find((row) => row.state === 'wait' || row.state === 'new');
    if (!urgent) return;
    const key = keyOf(urgent);
    if (this.selected?.key === key && this.selected.fromSide) this.open(key);
    else this.select(key, true);
  }

  /** Clock: let go of an old selection, move the banner queue, breathe. Returns true when the view changed. */
  tick() {
    const t = this.now();
    let changed = false;
    if (this.selected && t > this.selected.until) { this.deselect(); changed = true; }
    if (this.banners.length && !this.selected) {
      const note = this.shownNote();
      if (note && note.until === 0) { note.until = t + BANNER_MS; note.stayUntil = note.until + STAY_MS; changed = true; }
      if (note && note.until && t > note.until && !note.sheet) {
        note.sheet = true; changed = true;
        // Setting "끝나면 띠에 알림 — 쪽지로 남김" off: the note goes after its loud seconds, as before.
        if (this.settings.noteStay === false) this.banners = this.banners.filter((b) => b !== note);
      }
      for (const b of [...this.banners]) {
        const row = this.byKey(b.key);
        if (!row) { this.banners = this.banners.filter((x) => x !== b); changed = true; continue; }
        if (b.stayUntil && t > b.stayUntil && row.state !== 'wait') {
          this.banners = this.banners.filter((x) => x !== b);
          if (row.state === 'new') this.marks.add(b.key);
          changed = true;
        }
      }
    }
    for (const key of this.marks) { const row = this.byKey(key); if (!row || row.state !== 'new' || this.hidden(row)) { this.marks.delete(key); changed = true; } }
    if (this.overlay && t > this.overlay.until) { this.overlay = null; changed = true; }
    if (this.usagePage >= 0 && t > this.usageBackAt) { this.usagePage = -1; changed = true; }
    for (const [key, until] of this.fresh) if (t > until) { this.fresh.delete(key); changed = true; }
    if (this.stepFlow(t)) changed = true;
    this.syncOverlayTransition();
    this.frame = (this.frame + 1) % 2;
    return changed;
  }

  /** Moves one long title a line on; paused while a key is picked or on page-batch devices. */
  stepFlow(t) {
    if (!this.allowFlow || this.selected || t - this.flowAt < FLOW_STEP_MS) return false;
    this.flowAt = t;
    let pick = null;
    for (const key of this.seats) {
      if (!key) continue;
      const row = this.byKey(key);
      const visible = row && this.visibleLinesOf ? this.visibleLinesOf(row) : this.visibleTitleLines;
      const extra = row ? this.linesOf(row) - visible : 0;
      if (extra <= 0) { this.flow.delete(key); continue; }
      const f = this.flow.get(key) || { offset: 0, at: 0 };
      if (t - f.at < FLOW_KEY_MS) continue;
      if (!pick || f.at < pick.f.at) pick = { key, f, extra };
    }
    if (!pick) return false;
    this.flow.set(pick.key, { offset: pick.f.offset >= pick.extra ? 0 : pick.f.offset + 1, at: t });
    return true;
  }

  counts() {
    const rows = this.ranked();
    const n = (state) => rows.filter((row) => row.state === state).length;
    return { wait: n('wait'), run: n('run'), stop: n('stop') + n('limit'), new: n('new'), today: this.rows.length };
  }

  /** What to draw now. */
  view() {
    const keys = this.seats.map((key, index) => {
      if (!this.online) return { index, offline: true };
      if (this.more && index === this.seatCount - 1) return { index, more: this.more };
      const row = key ? this.byKey(key) : null;
      return { index, row, selected: Boolean(this.selected && this.selected.key === key), dimmed: Boolean(this.selected && key && this.selected.key !== key), fresh: Boolean(key && this.fresh.has(key)), titleOffset: key ? this.flow.get(key)?.offset || 0 : 0 };
    });
    let strip;
    if (!this.online) strip = { kind: 'offline' };
    else if (this.selected && this.byKey(this.selected.key)) strip = { kind: 'detail', row: this.byKey(this.selected.key), page: this.selected.page };
    else if (this.shownNote()) {
      const note = this.shownNote();
      const more = this.banners.filter((b) => b !== note && this.byKey(b.key)).length;
      strip = note.sheet
        ? { kind: 'sheet', row: this.byKey(note.key), more }
        : { kind: 'banner', row: this.byKey(note.key), remaining: note.until ? Math.max(0, (note.until - this.now()) / BANNER_MS) : 1, more };
    } else {
      const ranked = this.urgent();
      const counts = this.counts();
      strip = { kind: 'idle', counts, top: ranked.find((row) => row.state === 'wait' || row.state === 'new' || row.state === 'stop') || ranked[0] || null, marks: { wait: counts.wait, new: this.marks.size }, paintingOffset: this.paintingOffset };
    }
    return { keys, strip, overlay: this.overlay };
  }
}

module.exports = { DeckModel, USAGE_BACK_MS, SELECT_MS, BANNER_MS, STAY_MS, OVERLAY_MS, FLOW_STEP_MS, FLOW_KEY_MS };
