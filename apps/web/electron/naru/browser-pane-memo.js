// naru desktop (M17 & T3, docs/specs/side-view.md §15.4, docs/specs/desktop-ux-upgrades.md):
// Design Mode in the real browser pane — Annotate (A), Grab (G), Draw switch (D),
// arrow-key DOM hierarchy traversal (↑↓←→) with Shadow DOM support, Shift+Click multi-select,
// core 6-property CSS summary, localhost-only React component tree lookup, and persistent pin restore.
//
// Modified for naru: keyboard DOM navigation (`composedParent`, 64-step `navDescentHistory`,
// sibling traversal) adapted from Orca (`stablyai/orca`, MIT License, grab-guest-dom-nav-script.ts).
//
// The picker runs in an isolated world so the page's own scripts never see its variables,
// and its UI lives in a closed shadow root so page CSS never leaks into it.

export const MEMO_WORLD = 1717;
const REACT_LOOKUP_TIMEOUT_MS = 200;

/** Returns true only for local dev origins where React Fiber lookup is safe to run. */
export function isLocalhostUrl(url = '') {
  try {
    const parsed = new URL(String(url));
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/** Injected once per document; `window.__naruMemo` lives only in the isolated world. */
export const MEMO_SCRIPT = String.raw`(() => {
  if (window.__naruMemo) return true;
  const host = document.createElement('naru-memo');
  host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = '<style>' +
    ':host{color-scheme:light dark}' +
    '.hl{position:fixed;border:2px solid #c2410c;background:rgba(194,65,12,.10);border-radius:4px;pointer-events:none;display:none;transition:left 55ms ease-out,top 55ms ease-out,width 55ms ease-out,height 55ms ease-out}' +
    '.hl.grab{border-color:#0f766e;background:rgba(15,118,110,.10)}' +
    '.tag{position:fixed;background:#1c1917;color:#faf8f5;font:600 12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;padding:2px 8px;border-radius:6px;box-shadow:0 4px 12px rgba(0,0,0,.22);pointer-events:none;display:none;white-space:nowrap;max-width:340px;overflow:hidden;text-overflow:ellipsis}' +
    '.tag.grab{background:#0f766e}' +
    '.box{position:fixed;width:304px;background:#faf8f5;color:#1c1917;border:1px solid #d6d3d1;border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.22);padding:12px;pointer-events:auto;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}' +
    '.box-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;font-size:12px;color:#57534e;font-weight:600}' +
    '.box textarea{box-sizing:border-box;width:100%;min-height:72px;resize:vertical;background:#fff;color:#1c1917;border:1px solid #d6d3d1;border-radius:8px;padding:8px 10px;font:13px/1.5 inherit;outline:none}' +
    '.box textarea:focus{border-color:#c2410c;box-shadow:0 0 0 2px rgba(194,65,12,.16)}' +
    '.row{display:flex;justify-content:space-between;align-items:center;margin-top:8px;font-size:11.5px;color:#78716c}' +
    '.row button{font:600 12.5px inherit;border:0;border-radius:7px;padding:5px 12px;background:#c2410c;color:#fff;cursor:pointer}' +
    '.row button:hover{background:#9a3412}' +
    '.pin{position:fixed;width:24px;height:24px;margin:-12px 0 0 -12px;border-radius:50%;background:#c2410c;color:#fff;font:700 12px/24px system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #faf8f5,0 2px 8px rgba(0,0,0,.3);pointer-events:none}' +
    '.pin.resolved{background:#57534e;opacity:.7}' +
    '.pin.grab{background:#0f766e}' +
    '.mark{position:fixed;border:1.5px dashed #c2410c;border-radius:4px;pointer-events:none}' +
    '.mark.grab{border-color:#0f766e}' +
    '.mark.multi{border:2px solid #0f766e;background:rgba(15,118,110,.08)}' +
    '.mask{position:fixed;background:#a8a29e;border-radius:3px;pointer-events:none}' +
    '.hint{position:fixed;left:50%;top:12px;transform:translateX(-50%);background:#1c1917;color:#faf8f5;font:500 12.5px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;padding:7px 14px;border-radius:999px;box-shadow:0 6px 20px rgba(0,0,0,.22);pointer-events:none;display:none;white-space:nowrap}' +
    '</style><div class="hl"></div><div class="tag"></div><div class="hint"></div>';
  document.documentElement.appendChild(host);
  const hl = root.querySelector('.hl');
  const tag = root.querySelector('.tag');
  const hint = root.querySelector('.hint');
  let strings = {
    hint: 'Click or use ↑↓←→ · Shift+Click multi · A Annotate · G Grab · D Draw · Esc Done',
    grabHint: 'Grab mode: click or Enter to attach element · ↑↓←→ navigate · Shift+Click multi · Esc Done',
    placeholder: 'Describe what to change',
    keysHint: 'Enter Save · Shift+Enter New line · Esc Cancel',
    save: 'Save',
  };
  hint.textContent = strings.hint;
  let on = false;
  let mode = 'annotate'; // 'annotate' | 'grab'
  let start = null;
  let dragging = false;
  let box = null;
  let waiting = [];
  let hoveredEl = null;
  const navDescentHistory = [];
  const MAX_HISTORY = 64;
  const multiSelected = []; // Array<{ el, mark, badge }>
  const saved = [];
  const pins = [];

  const ours = (node) => node === host || host.contains(node);
  const under = (x, y) => {
    host.style.display = 'none';
    const el = document.elementFromPoint(x, y);
    host.style.display = '';
    return el && el !== document.documentElement && el !== document.body ? el : el;
  };
  const isVisibleEl = (el) => {
    if (!(el instanceof Element) || ours(el)) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  };
  // Orca-adapted Shadow DOM-aware parent traversal.
  const composedParent = (el) => {
    if (!el) return null;
    if (el.parentElement) return el.parentElement;
    const rootNode = el.getRootNode && el.getRootNode();
    if (rootNode && rootNode.host instanceof Element) return rootNode.host;
    return null;
  };
  const show = (el, rect) => {
    hl.classList.toggle('grab', mode === 'grab');
    tag.classList.toggle('grab', mode === 'grab');
    hl.style.display = 'block';
    Object.assign(hl.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
    if (el) {
      const name = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : '');
      const multiSuffix = multiSelected.length > 0 ? ' · +' + multiSelected.length : '';
      tag.textContent = name + ' · ' + Math.round(rect.width) + '×' + Math.round(rect.height) + multiSuffix;
      tag.style.display = 'block';
      const tagTop = rect.top >= 28 ? rect.top - 26 : Math.min(innerHeight - 28, rect.bottom + 6);
      Object.assign(tag.style, { left: Math.max(6, Math.min(innerWidth - 260, rect.left)) + 'px', top: Math.max(6, tagTop) + 'px' });
    } else tag.style.display = 'none';
  };
  const hide = () => { hl.style.display = 'none'; tag.style.display = 'none'; };

  const cssEscape = (value) => (window.CSS && CSS.escape ? CSS.escape(value) : String(value).replace(/[^\w-]/g, '\\$&'));
  const selectorOf = (el) => {
    if (!(el instanceof Element)) return '';
    for (const attr of ['data-testid', 'data-test', 'data-cy', 'data-naru']) {
      const value = el.getAttribute(attr);
      if (value) return '[' + attr + '="' + value.replace(/"/g, '\\"') + '"]';
    }
    if (el.id && document.querySelectorAll('#' + cssEscape(el.id)).length === 1) return '#' + cssEscape(el.id);
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement && parts.length < 6) {
      if (node.id && document.querySelectorAll('#' + cssEscape(node.id)).length === 1) { parts.unshift('#' + cssEscape(node.id)); break; }
      let part = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((child) => child.tagName === node.tagName);
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ');
  };
  // A password box's value never leaves the page; a box holding one contributes no text either.
  const isSecret = (el) => el.matches('input[type=password]') || Boolean(el.querySelector('input[type=password]'));
  const textOf = (el) => {
    if (el.matches('input[type=password]')) return el.getAttribute('placeholder') || '';
    const value = isSecret(el) ? '' : el.value;
    return (el.innerText || value || el.getAttribute('placeholder') || el.getAttribute('alt') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  };
  const nameOf = (el) => el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || '';
  // Compact 6-property core CSS summary (skips transparent/zero defaults to keep token budget lean).
  const cssOf = (el) => {
    if (!(el instanceof Element)) return null;
    try {
      const cs = getComputedStyle(el);
      const out = {};
      if (cs.display && cs.display !== 'inline') out.display = cs.display;
      if (cs.fontSize) out.fontSize = cs.fontSize;
      if (cs.color) out.color = cs.color;
      if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') out.backgroundColor = cs.backgroundColor;
      if (cs.padding && cs.padding !== '0px') out.padding = cs.padding;
      if (cs.borderRadius && cs.borderRadius !== '0px') out.borderRadius = cs.borderRadius;
      return Object.keys(out).length ? out : null;
    } catch { return null; }
  };
  const hasPassword = (el, rect) => {
    if (el && (el.matches('input[type=password]') || el.querySelector('input[type=password]'))) return true;
    for (const input of document.querySelectorAll('input[type=password]')) {
      const r = input.getBoundingClientRect();
      if (r.width && r.left < rect.right && rect.left < r.right && r.top < rect.bottom && rect.top < r.bottom) return true;
    }
    return false;
  };
  const describeElement = (el) => el ? {
    tag: el.tagName.toLowerCase(),
    selector: selectorOf(el),
    text: textOf(el),
    name: nameOf(el),
    role: el.getAttribute('role') || '',
    css: cssOf(el),
  } : null;

  const place = () => {
    for (const pin of pins) {
      let live = pin.el && pin.el.isConnected ? pin.el.getBoundingClientRect() : null;
      if (!live && pin.selector) {
        try {
          const found = document.querySelector(pin.selector);
          if (found) { pin.el = found; live = found.getBoundingClientRect(); }
        } catch { /* invalid selector */ }
      }
      const left = live ? live.left : pin.box.x - scrollX;
      const top = live ? live.top : pin.box.y - scrollY;
      const width = live ? live.width : pin.box.width;
      const height = live ? live.height : pin.box.height;
      Object.assign(pin.mark.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
      const peeks = (s, size, limit) => s < 12 && s + size > 24 && s < limit;
      Object.assign(pin.node.style, {
        left: (peeks(left, width, innerWidth) ? 12 : left) + 'px',
        top: (peeks(top, height, innerHeight) ? 12 : top) + 'px',
      });
    }
    for (const item of multiSelected) {
      const r = item.el.getBoundingClientRect();
      Object.assign(item.mark.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      Object.assign(item.badge.style, { left: r.left + 'px', top: r.top + 'px' });
    }
  };
  const clearMulti = () => {
    for (const item of multiSelected.splice(0)) {
      item.mark.remove();
      item.badge.remove();
    }
  };
  const toggleMulti = (el) => {
    const idx = multiSelected.findIndex((item) => item.el === el);
    if (idx >= 0) {
      const [removed] = multiSelected.splice(idx, 1);
      removed.mark.remove();
      removed.badge.remove();
      multiSelected.forEach((item, i) => { item.badge.textContent = String(i + 1); });
      return;
    }
    const mark = document.createElement('div');
    mark.className = 'mark multi';
    const badge = document.createElement('div');
    badge.className = 'pin grab';
    badge.textContent = String(multiSelected.length + 1);
    root.append(mark, badge);
    multiSelected.push({ el, mark, badge });
    place();
  };

  let masks = [];
  const mask = (flag) => {
    for (const node of masks.splice(0)) node.remove();
    if (!flag) return true;
    for (const input of document.querySelectorAll('input[type=password]')) {
      const r = input.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) continue;
      const node = document.createElement('div');
      node.className = 'mask';
      Object.assign(node.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      root.appendChild(node);
      masks.push(node);
    }
    return true;
  };
  addEventListener('scroll', place, true);
  addEventListener('resize', place);

  const emit = (payload) => {
    const next = waiting.shift();
    if (next) next(payload);
  };

  const commitMemo = (target, note, isGrab = false) => {
    const rect = target.rect;
    const number = target.number;
    const mark = document.createElement('div');
    mark.className = isGrab ? 'mark grab' : 'mark';
    root.appendChild(mark);
    const pin = document.createElement('div');
    pin.className = isGrab ? 'pin grab' : 'pin';
    pin.textContent = String(number);
    root.appendChild(pin);
    const boxPos = { x: rect.left + scrollX, y: rect.top + scrollY, width: rect.width, height: rect.height };
    pins.push({ node: pin, mark, number, el: target.el, selector: target.el ? selectorOf(target.el) : '', box: boxPos });
    place();
    const extraElements = multiSelected.length > 0
      ? multiSelected.filter((m) => m.el !== target.el).map((m) => describeElement(m.el)).filter(Boolean)
      : [];
    clearMulti();
    hide();
    const memo = {
      number,
      note,
      kind: isGrab ? 'grab' : (target.el ? 'element' : 'area'),
      url: location.href,
      title: document.title,
      viewport: { width: innerWidth, height: innerHeight },
      scroll: { x: Math.round(scrollX), y: Math.round(scrollY) },
      rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
      element: describeElement(target.el),
      extraElements: extraElements.length ? extraElements : undefined,
      password: hasPassword(target.el, rect),
    };
    saved.push(memo);
    emit(memo);
  };

  const closeBox = () => { if (box) { box.remove(); box = null; } };
  const ask = (target) => {
    if (mode === 'grab') {
      const label = target.el ? (textOf(target.el) || target.el.tagName.toLowerCase()) : 'area';
      commitMemo(target, label, true);
      return;
    }
    closeBox();
    hint.style.display = 'none';
    const rect = target.rect;
    box = document.createElement('div');
    box.className = 'box';
    const headEl = document.createElement('div');
    headEl.className = 'box-head';
    const targetName = target.el
      ? target.el.tagName.toLowerCase() + (target.el.id ? '#' + target.el.id : '')
      : Math.round(rect.width) + '×' + Math.round(rect.height);
    headEl.textContent = '#' + target.number + ' · ' + targetName + (multiSelected.length > 0 ? ' (+' + multiSelected.length + ')' : '');
    const areaEl = document.createElement('textarea');
    areaEl.placeholder = strings.placeholder;
    const rowEl = document.createElement('div');
    rowEl.className = 'row';
    const keysEl = document.createElement('span');
    keysEl.textContent = strings.keysHint;
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.textContent = strings.save;
    rowEl.append(keysEl, saveBtn);
    box.append(headEl, areaEl, rowEl);
    root.appendChild(box);
    const left = Math.min(innerWidth - 316, Math.max(8, rect.left));
    const below = rect.bottom + 8;
    const top = below + 152 < innerHeight ? below : Math.max(8, rect.top - 160);
    Object.assign(box.style, { left: left + 'px', top: top + 'px' });
    const area = box.querySelector('textarea');
    const save = () => {
      const note = area.value.trim();
      if (!note) { area.focus(); return; }
      closeBox();
      commitMemo(target, note, false);
    };
    box.querySelector('button').addEventListener('click', save);
    area.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); save(); }
      if (event.key === 'Escape') { event.preventDefault(); closeBox(); hide(); }
    }, true);
    setTimeout(() => area.focus(), 0);
  };

  let nextNumber = 1;
  const block = (event) => {
    if (!on || ours(event.target)) return false;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    return true;
  };
  addEventListener('pointermove', (event) => {
    if (!on || box) return;
    if (start && (Math.abs(event.clientX - start.x) > 6 || Math.abs(event.clientY - start.y) > 6)) dragging = true;
    if (dragging && start) {
      const left = Math.min(start.x, event.clientX);
      const top = Math.min(start.y, event.clientY);
      show(null, { left, top, width: Math.abs(event.clientX - start.x), height: Math.abs(event.clientY - start.y) });
      return;
    }
    const el = under(event.clientX, event.clientY);
    if (el && !ours(el)) {
      if (el !== hoveredEl) {
        hoveredEl = el;
        navDescentHistory.length = 0;
      }
      show(el, el.getBoundingClientRect());
    }
  }, true);
  addEventListener('pointerdown', (event) => {
    if (!block(event)) return;
    if (box) { closeBox(); hide(); return; }
    start = { x: event.clientX, y: event.clientY };
    dragging = false;
  }, true);
  addEventListener('pointerup', (event) => {
    if (!block(event) || !start) return;
    const from = start;
    start = null;
    if (dragging) {
      dragging = false;
      const rect = { left: Math.min(from.x, event.clientX), top: Math.min(from.y, event.clientY), width: Math.abs(event.clientX - from.x), height: Math.abs(event.clientY - from.y) };
      rect.right = rect.left + rect.width;
      rect.bottom = rect.top + rect.height;
      ask({ el: null, rect, number: nextNumber });
      return;
    }
    const el = hoveredEl && hoveredEl.isConnected ? hoveredEl : under(event.clientX, event.clientY);
    if (!el || ours(el)) return;
    if (event.shiftKey) {
      toggleMulti(el);
      show(el, el.getBoundingClientRect());
      return;
    }
    const r = el.getBoundingClientRect();
    ask({ el, rect: { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }, number: nextNumber });
  }, true);
  for (const type of ['click', 'dblclick', 'auxclick', 'contextmenu', 'mousedown', 'mouseup', 'touchstart']) addEventListener(type, block, true);

  // Keyboard DOM hierarchy navigation + mode keys (active ONLY while design mode is ON and no text input is open).
  addEventListener('keydown', (event) => {
    if (!on || box || event.isComposing) return;
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      api.stop();
      return;
    }
    if (!event.metaKey && !event.ctrlKey && !event.altKey) {
      const lower = event.key.toLowerCase();
      if (lower === 'a' && mode !== 'annotate') {
        event.preventDefault();
        event.stopPropagation();
        mode = 'annotate';
        hint.textContent = strings.hint;
        emit({ __modeChange: 'annotate' });
        if (hoveredEl && hoveredEl.isConnected) show(hoveredEl, hoveredEl.getBoundingClientRect());
        return;
      }
      if (lower === 'g' && mode !== 'grab') {
        event.preventDefault();
        event.stopPropagation();
        mode = 'grab';
        hint.textContent = strings.grabHint || strings.hint;
        emit({ __modeChange: 'grab' });
        if (hoveredEl && hoveredEl.isConnected) show(hoveredEl, hoveredEl.getBoundingClientRect());
        return;
      }
      if (lower === 'd') {
        event.preventDefault();
        event.stopPropagation();
        emit({ __modeChange: 'draw' });
        api.stop();
        return;
      }
    }
    if (event.key === 'ArrowUp' && hoveredEl) {
      event.preventDefault();
      event.stopPropagation();
      const parent = composedParent(hoveredEl);
      if (parent && parent !== document.documentElement && isVisibleEl(parent)) {
        navDescentHistory.push(hoveredEl);
        if (navDescentHistory.length > MAX_HISTORY) navDescentHistory.shift();
        hoveredEl = parent;
        show(hoveredEl, hoveredEl.getBoundingClientRect());
      }
      return;
    }
    if (event.key === 'ArrowDown' && hoveredEl) {
      event.preventDefault();
      event.stopPropagation();
      let next = null;
      if (navDescentHistory.length > 0) {
        const candidate = navDescentHistory[navDescentHistory.length - 1];
        if (candidate && candidate.isConnected && composedParent(candidate) === hoveredEl) {
          next = navDescentHistory.pop();
        }
      }
      if (!next) {
        next = [...hoveredEl.children].find(isVisibleEl) || null;
      }
      if (next) {
        hoveredEl = next;
        show(hoveredEl, hoveredEl.getBoundingClientRect());
      }
      return;
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && hoveredEl) {
      event.preventDefault();
      event.stopPropagation();
      const dir = event.key === 'ArrowRight' ? 1 : -1;
      const parent = hoveredEl.parentElement;
      if (!parent) return;
      const siblings = [...parent.children].filter(isVisibleEl);
      const idx = siblings.indexOf(hoveredEl);
      if (idx >= 0 && siblings[idx + dir]) {
        navDescentHistory.length = 0;
        hoveredEl = siblings[idx + dir];
        show(hoveredEl, hoveredEl.getBoundingClientRect());
      }
      return;
    }
    if (event.key === 'Enter' && hoveredEl && hoveredEl.isConnected) {
      event.preventDefault();
      event.stopPropagation();
      const r = hoveredEl.getBoundingClientRect();
      ask({ el: hoveredEl, rect: { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }, number: nextNumber });
    }
  }, true);

  let hintTimer = null;
  const flashHint = () => {
    hint.textContent = mode === 'grab' ? (strings.grabHint || strings.hint) : strings.hint;
    hint.style.display = 'block';
    if (hintTimer) clearTimeout(hintTimer);
    hintTimer = setTimeout(() => { hint.style.display = 'none'; }, 3800);
  };

  const api = {
    setStrings(next) {
      if (next && typeof next === 'object') {
        strings = { ...strings, ...next };
        hint.textContent = mode === 'grab' ? (strings.grabHint || strings.hint) : strings.hint;
      }
      return true;
    },
    setMode(nextMode) {
      mode = nextMode === 'grab' ? 'grab' : 'annotate';
      if (on) flashHint();
      if (hoveredEl && hoveredEl.isConnected && on) show(hoveredEl, hoveredEl.getBoundingClientRect());
      return mode;
    },
    start(number, nextMode) {
      on = true;
      mode = nextMode === 'grab' ? 'grab' : 'annotate';
      nextNumber = number;
      flashHint();
      document.documentElement.style.cursor = 'crosshair';
      return true;
    },
    stop() {
      on = false;
      start = null;
      hoveredEl = null;
      navDescentHistory.length = 0;
      clearMulti();
      closeBox();
      hide();
      hint.style.display = 'none';
      document.documentElement.style.cursor = '';
      for (const resolve of waiting.splice(0)) resolve(null);
      return true;
    },
    next(number) {
      nextNumber = number;
      if (!on) return Promise.resolve(null);
      return new Promise((resolve) => waiting.push(resolve));
    },
    debug() {
      return { on, mode, box: Boolean(box), waiting: waiting.length, saved: saved.length, pins: pins.length, multi: multiSelected.length, value: box ? box.querySelector('textarea').value : null, focused: Boolean(box && root.activeElement) };
    },
    mask,
    clearPins() {
      for (const pin of pins.splice(0)) { pin.node.remove(); pin.mark.remove(); }
      saved.length = 0;
      nextNumber = 1;
      return true;
    },
    removePin(number) {
      for (let i = pins.length - 1; i >= 0; i -= 1) {
        if (pins[i].number === number) { pins[i].node.remove(); pins[i].mark.remove(); pins.splice(i, 1); }
      }
      return true;
    },
    restorePins(list) {
      if (!Array.isArray(list)) return 0;
      for (const pin of pins.splice(0)) { pin.node.remove(); pin.mark.remove(); }
      let count = 0;
      for (const item of list) {
        if (!item) continue;
        let el = null;
        if (item.selector) {
          try { el = document.querySelector(item.selector); } catch { el = null; }
        }
        const mark = document.createElement('div');
        mark.className = 'mark';
        const pin = document.createElement('div');
        pin.className = item.status === 'resolved' ? 'pin resolved' : 'pin';
        pin.textContent = String(item.number ?? count + 1);
        root.append(mark, pin);
        const boxPos = {
          x: Math.round((item.xPct ?? 0) * Math.max(1, document.documentElement.scrollWidth || innerWidth)),
          y: Math.round((item.yPct ?? 0) * Math.max(1, document.documentElement.scrollHeight || innerHeight)),
          width: 40,
          height: 24,
        };
        pins.push({ node: pin, mark, number: item.number ?? count + 1, el, selector: item.selector || '', box: boxPos });
        count += 1;
      }
      place();
      return count;
    },
  };
  window.__naruMemo = api;
  return true;
})()`;

/**
 * 1-shot main-world React Fiber lookup for localhost pages only (200ms hard timeout).
 * Returns compact component stack (max 6) and optional `_debugSource` file:line.
 */
export async function inspectReactAt(contents, x, y, url) {
  if (!isLocalhostUrl(url) || !contents || contents.isDestroyed()) return null;
  const code = `(() => {
    try {
      const el = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)});
      if (!el) return null;
      const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (!key) return null;
      let fiber = el[key];
      const names = [];
      let source = null;
      let steps = 0;
      while (fiber && steps < 40 && names.length < 6) {
        steps += 1;
        const type = fiber.type;
        if (typeof type === 'function' || (type && typeof type === 'object' && (type.displayName || type.render))) {
          const name = type.displayName || type.name || (type.render && (type.render.displayName || type.render.name));
          if (name && !/^[a-z]/.test(name) && !names.includes(name)) names.push(name);
        }
        if (!source && fiber._debugSource && fiber._debugSource.fileName) {
          const f = String(fiber._debugSource.fileName).replace(/^.*[/\\\\](src|app|pages|components)[/\\\\]/, '$1/');
          source = f + (fiber._debugSource.lineNumber ? ':' + fiber._debugSource.lineNumber : '');
        }
        fiber = fiber.return;
      }
      if (!names.length && !source) return null;
      return { components: names.reverse(), source };
    } catch { return null; }
  })()`;
  let timer = null;
  try {
    const result = await Promise.race([
      contents.executeJavaScript(code, false),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), REACT_LOOKUP_TIMEOUT_MS); }),
    ]);
    return result && typeof result === 'object' ? result : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Runs design mode (annotate or grab) on a tab until it ends; each saved memo/grab is handed to
 * `onMemo` with its pictures and optional localhost React info. Mode switches (`A`/`G`/`D`) invoke `onModeChange`.
 */
export async function runMemoMode({ contents, firstNumber, mode = 'annotate', onMemo, onModeChange, isOn, stopped, strings }) {
  const run = (code) => contents.executeJavaScriptInIsolatedWorld(MEMO_WORLD, [{ code }], true);
  await run(MEMO_SCRIPT);
  if (strings) await run(`window.__naruMemo.setStrings(${JSON.stringify(strings)})`);
  let number = firstNumber;
  await run(`window.__naruMemo.start(${number}, ${JSON.stringify(mode)})`);
  for (;;) {
    if (!isOn() || contents.isDestroyed()) break;
    const item = await Promise.race([run(`window.__naruMemo.next(${number})`).catch(() => null), stopped]);
    if (!item) break;
    if (item.__modeChange) {
      onModeChange?.(item.__modeChange);
      if (item.__modeChange === 'draw') break;
      continue;
    }
    number = item.number + 1;
    const [shots, reactInfo] = await Promise.all([
      photograph(contents, item, run),
      item.rect && isLocalhostUrl(item.url)
        ? inspectReactAt(contents, item.rect.x + item.rect.width / 2, item.rect.y + item.rect.height / 2, item.url)
        : Promise.resolve(null),
    ]);
    onMemo({
      ...item,
      ...shots,
      ...(reactInfo ? { react: reactInfo } : {}),
    });
  }
  if (!contents.isDestroyed()) await run('window.__naruMemo && window.__naruMemo.stop()').catch(() => undefined);
  return number;
}

export const PAGE_PICTURE_MAX = 1280;
export const CLOSE_UP_MIN = { width: 320, height: 200 };
const CLOSE_UP_PAD = 24;

export function closeUpBox(rect, viewport) {
  const width = Math.min(viewport.width, Math.max(rect.width + CLOSE_UP_PAD * 2, CLOSE_UP_MIN.width));
  const height = Math.min(viewport.height, Math.max(rect.height + CLOSE_UP_PAD * 2, CLOSE_UP_MIN.height));
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const x = Math.min(Math.max(0, cx - width / 2), Math.max(0, viewport.width - width));
  const y = Math.min(Math.max(0, cy - height / 2), Math.max(0, viewport.height - height));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

async function photograph(contents, memo, run) {
  await new Promise((resolve) => setTimeout(resolve, 60));
  await run('window.__naruMemo.mask(true)').catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 30));
  let image = null;
  try {
    image = await contents.capturePage();
  } catch { /* no pictures; the memo still goes */ }
  await run('window.__naruMemo.mask(false)').catch(() => undefined);
  if (!image || image.isEmpty()) return { picture: null, page: null, pageScale: 1 };
  const size = image.getSize();
  const scale = size.width / Math.max(1, memo.viewport.width);
  let picture = null;
  if (memo.rect.width > 0 && memo.rect.height > 0) {
    const box = closeUpBox(memo.rect, memo.viewport);
    const crop = {
      x: Math.floor(box.x * scale),
      y: Math.floor(box.y * scale),
      width: Math.min(size.width - Math.floor(box.x * scale), Math.ceil(box.width * scale)),
      height: Math.min(size.height - Math.floor(box.y * scale), Math.ceil(box.height * scale)),
    };
    if (crop.width > 0 && crop.height > 0) picture = image.crop(crop).toDataURL();
  }
  const long = Math.max(size.width, size.height);
  const small = long > PAGE_PICTURE_MAX
    ? image.resize(size.width >= size.height ? { width: PAGE_PICTURE_MAX, quality: 'good' } : { height: PAGE_PICTURE_MAX, quality: 'good' })
    : image;
  const page = `data:image/jpeg;base64,${small.toJPEG(82).toString('base64')}`;
  return { picture, page, pageScale: small.getSize().width / Math.max(1, memo.viewport.width) };
}

/** Captures the active tab with password inputs masked (for Draw mode static canvas). */
export async function captureMaskedPage(contents) {
  if (!contents || contents.isDestroyed()) return null;
  const run = (code) => contents.executeJavaScriptInIsolatedWorld(MEMO_WORLD, [{ code }], true);
  try {
    await run(MEMO_SCRIPT);
    await run('window.__naruMemo.mask(true)');
    await new Promise((resolve) => setTimeout(resolve, 30));
    const image = await contents.capturePage();
    await run('window.__naruMemo.mask(false)').catch(() => undefined);
    return image && !image.isEmpty() ? image.toDataURL() : null;
  } catch {
    await run('window.__naruMemo && window.__naruMemo.mask(false)').catch(() => undefined);
    return null;
  }
}

export async function restoreTabPins(contents, pins) {
  if (!contents || contents.isDestroyed()) return 0;
  const run = (code) => contents.executeJavaScriptInIsolatedWorld(MEMO_WORLD, [{ code }], true);
  try {
    await run(MEMO_SCRIPT);
    return await run(`window.__naruMemo.restorePins(${JSON.stringify(pins ?? [])})`);
  } catch {
    return 0;
  }
}

export function memoOnTabs(tabs, code) {
  return Promise.all(tabs.map((tab) => {
    const contents = tab?.view?.webContents;
    if (!contents || contents.isDestroyed()) return undefined;
    return contents.executeJavaScriptInIsolatedWorld(MEMO_WORLD, [{ code: `window.__naruMemo && ${code}` }], true).catch(() => undefined);
  }));
}

export function stopMemoMode(contents) {
  if (!contents || contents.isDestroyed()) return Promise.resolve();
  return contents.executeJavaScriptInIsolatedWorld(MEMO_WORLD, [{ code: 'window.__naruMemo && window.__naruMemo.stop()' }], true).catch(() => undefined);
}
