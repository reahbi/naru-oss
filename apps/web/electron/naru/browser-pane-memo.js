// naru desktop (M17, docs/specs/side-view.md §15.4): [메모] in the browser pane, as in
// Codex's Annotate. The person points at an element (or drags an area) on the real page,
// writes a note in place, and the note — with where it is and a cut-out picture — goes
// into the conversation's composer to be sent with their next message.
//
// The picker runs in an isolated world: the page's own scripts never see its variables,
// and its box lives in a closed shadow root so the page's CSS does not reach it.

export const MEMO_WORLD = 1717;

/** Injected once per document; `window.__naruMemo` lives only in the isolated world. */
export const MEMO_SCRIPT = String.raw`(() => {
  if (window.__naruMemo) return true;
  const host = document.createElement('naru-memo');
  host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = '<style>' +
    '.hl{position:fixed;border:2px solid #c2410c;background:rgba(194,65,12,.08);border-radius:3px;pointer-events:none;display:none}' +
    '.tag{position:fixed;background:#c2410c;color:#fff;font:600 11px/1.6 system-ui,sans-serif;padding:0 6px;border-radius:3px;pointer-events:none;display:none;white-space:nowrap}' +
    '.box{position:fixed;width:280px;background:#fff;color:#1c1917;border:1px solid #d6d3d1;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.18);padding:10px;pointer-events:auto;font:13px/1.5 system-ui,sans-serif}' +
    '.box textarea{box-sizing:border-box;width:100%;min-height:64px;resize:vertical;border:1px solid #d6d3d1;border-radius:6px;padding:6px 8px;font:inherit;outline:none}' +
    '.box textarea:focus{border-color:#c2410c}' +
    '.row{display:flex;justify-content:space-between;align-items:center;margin-top:6px;font-size:11px;color:#78716c}' +
    '.row button{font:600 12px system-ui,sans-serif;border:0;border-radius:6px;padding:4px 10px;background:#c2410c;color:#fff;cursor:pointer}' +
    '.pin{position:fixed;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:#c2410c;color:#fff;font:700 12px/22px system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #fff,0 2px 6px rgba(0,0,0,.3);pointer-events:none}' +
    '.mark{position:fixed;border:1.5px dashed #c2410c;border-radius:3px;pointer-events:none}' +
    '.mask{position:fixed;background:#a8a29e;border-radius:3px;pointer-events:none}' +
    '.hint{position:fixed;left:50%;top:10px;transform:translateX(-50%);background:#1c1917;color:#fff;font:12px/1.4 system-ui,sans-serif;padding:6px 12px;border-radius:999px;pointer-events:none;display:none}' +
    '</style><div class="hl"></div><div class="tag"></div><div class="hint"></div>';
  document.documentElement.appendChild(host);
  const hl = root.querySelector('.hl');
  const tag = root.querySelector('.tag');
  const hint = root.querySelector('.hint');
  let strings = {
    hint: 'Click an element or drag an area to leave a memo · Esc to finish',
    placeholder: 'Describe what to change',
    keysHint: 'Enter Save · Shift+Enter New line · Esc Cancel',
    save: 'Save',
  };
  hint.textContent = strings.hint;
  let on = false;
  let start = null;
  let dragging = false;
  let box = null;
  let waiting = [];
  const saved = [];
  const pins = [];

  const ours = (node) => node === host || host.contains(node);
  const under = (x, y) => {
    host.style.display = 'none';
    const el = document.elementFromPoint(x, y);
    host.style.display = '';
    return el && el !== document.documentElement && el !== document.body ? el : el;
  };
  const show = (el, rect) => {
    hl.style.display = 'block';
    Object.assign(hl.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
    if (el) {
      const name = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : '');
      tag.textContent = name + ' · ' + Math.round(rect.width) + '×' + Math.round(rect.height);
      tag.style.display = 'block';
      Object.assign(tag.style, { left: Math.max(0, rect.left) + 'px', top: Math.max(0, rect.top - 20) + 'px' });
    } else tag.style.display = 'none';
  };
  const hide = () => { hl.style.display = 'none'; tag.style.display = 'none'; };

  const cssEscape = (value) => (window.CSS && CSS.escape ? CSS.escape(value) : String(value).replace(/[^\w-]/g, '\\$&'));
  const selectorOf = (el) => {
    if (!(el instanceof Element)) return '';
    for (const attr of ['data-testid', 'data-test', 'data-cy']) {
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
  const hasPassword = (el, rect) => {
    if (el && (el.matches('input[type=password]') || el.querySelector('input[type=password]'))) return true;
    for (const input of document.querySelectorAll('input[type=password]')) {
      const r = input.getBoundingClientRect();
      if (r.width && r.left < rect.right && rect.left < r.right && r.top < rect.bottom && rect.top < r.bottom) return true;
    }
    return false;
  };

  // A pin sits on its target's top-left corner, half outside, so it hides little of it.
  const place = () => {
    for (const pin of pins) {
      const live = pin.el && pin.el.isConnected ? pin.el.getBoundingClientRect() : null;
      const left = live ? live.left : pin.box.x - scrollX;
      const top = live ? live.top : pin.box.y - scrollY;
      const width = live ? live.width : pin.box.width;
      const height = live ? live.height : pin.box.height;
      Object.assign(pin.mark.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
      // Kept inside the edge while part of the target shows; scrolled away, it goes with it.
      const peeks = (start, size, limit) => start < 11 && start + size > 22 && start < limit;
      Object.assign(pin.node.style, {
        left: (peeks(left, width, innerWidth) ? 11 : left) + 'px',
        top: (peeks(top, height, innerHeight) ? 11 : top) + 'px',
      });
    }
  };
  // Grey boxes over password boxes while the page is photographed (none shows its dots).
  let masks = [];
  const mask = (on) => {
    for (const node of masks.splice(0)) node.remove();
    if (!on) return true;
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

  const closeBox = () => { if (box) { box.remove(); box = null; } };
  const ask = (target) => {
    closeBox();
    hint.style.display = 'none';
    const rect = target.rect;
    box = document.createElement('div');
    box.className = 'box';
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
    box.append(areaEl, rowEl);
    root.appendChild(box);
    const left = Math.min(innerWidth - 292, Math.max(8, rect.left));
    const below = rect.bottom + 8;
    const top = below + 130 < innerHeight ? below : Math.max(8, rect.top - 138);
    Object.assign(box.style, { left: left + 'px', top: top + 'px' });
    const area = box.querySelector('textarea');
    const save = () => {
      const note = area.value.trim();
      if (!note) { area.focus(); return; }
      const number = target.number;
      const mark = document.createElement('div');
      mark.className = 'mark';
      root.appendChild(mark);
      const pin = document.createElement('div');
      pin.className = 'pin';
      pin.textContent = String(number);
      root.appendChild(pin);
      // In page coordinates, for an area (or an element that leaves the page).
      const box = { x: rect.left + scrollX, y: rect.top + scrollY, width: rect.width, height: rect.height };
      pins.push({ node: pin, mark, number, el: target.el, box });
      place();
      closeBox();
      hide();
      const memo = {
        number,
        note,
        kind: target.el ? 'element' : 'area',
        url: location.href,
        title: document.title,
        viewport: { width: innerWidth, height: innerHeight },
        scroll: { x: Math.round(scrollX), y: Math.round(scrollY) },
        rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
        element: target.el ? { tag: target.el.tagName.toLowerCase(), selector: selectorOf(target.el), text: textOf(target.el), name: nameOf(target.el), role: target.el.getAttribute('role') || '' } : null,
        password: hasPassword(target.el, rect),
      };
      saved.push(memo);
      const next = waiting.shift();
      if (next) next(memo);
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
  // Pointer events drive the picker: blocking pointerdown also stops the page's mousedown/mouseup.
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
    if (el && !ours(el)) show(el, el.getBoundingClientRect());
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
    const el = under(event.clientX, event.clientY);
    if (!el || ours(el)) return;
    const r = el.getBoundingClientRect();
    ask({ el, rect: { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }, number: nextNumber });
  }, true);
  for (const type of ['click', 'dblclick', 'auxclick', 'contextmenu', 'mousedown', 'mouseup', 'touchstart']) addEventListener(type, block, true);
  addEventListener('keydown', (event) => {
    if (on && event.key === 'Escape' && !box) { event.preventDefault(); api.stop(); }
  }, true);

  const api = {
    setStrings(next) {
      if (next && typeof next === 'object') {
        strings = { ...strings, ...next };
        hint.textContent = strings.hint;
      }
      return true;
    },
    start(number) {
      on = true;
      nextNumber = number;
      hint.style.display = 'block';
      setTimeout(() => { hint.style.display = 'none'; }, 3500);
      document.documentElement.style.cursor = 'crosshair';
      return true;
    },
    stop() {
      on = false;
      start = null;
      closeBox();
      hide();
      hint.style.display = 'none';
      document.documentElement.style.cursor = '';
      for (const resolve of waiting.splice(0)) resolve(null);
      return true;
    },
    /** The next saved memo, or null when the mode ends. */
    next(number) {
      nextNumber = number;
      if (!on) return Promise.resolve(null);
      return new Promise((resolve) => waiting.push(resolve));
    },
    /** For scripts/e2e: what the picker holds now. */
    debug() {
      return { on, box: Boolean(box), waiting: waiting.length, saved: saved.length, pins: pins.length, value: box ? box.querySelector('textarea').value : null, focused: Boolean(box && root.activeElement) };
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
  };
  window.__naruMemo = api;
  return true;
})()`;

/**
 * Runs memo mode on a tab until it ends; each saved memo is handed to `onMemo` with its
 * pictures (the viewport with its pins, and a close-up of the spot; password boxes greyed).
 */
export async function runMemoMode({ contents, firstNumber, onMemo, isOn, stopped, strings }) {
  const run = (code) => contents.executeJavaScriptInIsolatedWorld(MEMO_WORLD, [{ code }], true);
  await run(MEMO_SCRIPT);
  if (strings) await run(`window.__naruMemo.setStrings(${JSON.stringify(strings)})`);
  let number = firstNumber;
  await run(`window.__naruMemo.start(${number})`);
  for (;;) {
    if (!isOn() || contents.isDestroyed()) break;
    // A navigation drops the isolated world, and its pending promise with it: `stopped` ends the wait.
    const memo = await Promise.race([run(`window.__naruMemo.next(${number})`).catch(() => null), stopped]);
    if (!memo) break;
    number = memo.number + 1;
    const shots = await photograph(contents, memo, run);
    onMemo({ ...memo, ...shots });
  }
  if (!contents.isDestroyed()) await run('window.__naruMemo && window.__naruMemo.stop()').catch(() => undefined);
  return number;
}

/** The page picture's longest side: about 1.3k tokens for Claude, and pins stay readable. */
export const PAGE_PICTURE_MAX = 1280;
/** A close-up is at least this big (CSS px) around its spot: tiny pictures read badly. */
export const CLOSE_UP_MIN = { width: 320, height: 200 };
const CLOSE_UP_PAD = 24;

/**
 * The close-up's box in CSS px: the spot plus a margin, grown around its centre to the
 * minimum size, kept inside the viewport.
 */
export function closeUpBox(rect, viewport) {
  const width = Math.min(viewport.width, Math.max(rect.width + CLOSE_UP_PAD * 2, CLOSE_UP_MIN.width));
  const height = Math.min(viewport.height, Math.max(rect.height + CLOSE_UP_PAD * 2, CLOSE_UP_MIN.height));
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const x = Math.min(Math.max(0, cx - width / 2), Math.max(0, viewport.width - width));
  const y = Math.min(Math.max(0, cy - height / 2), Math.max(0, viewport.height - height));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/**
 * One photo of the viewport just after the memo is saved (its pin and outline drawn,
 * password boxes greyed): the page picture, scaled down, and the close-up cut from it.
 */
async function photograph(contents, memo, run) {
  // The memo box is gone by now; give the page one frame to repaint without it.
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

/** Runs `code` against the picker on every tab that has one (pins live per tab). */
export function memoOnTabs(tabs, code) {
  return Promise.all(tabs.map((tab) => {
    const contents = tab?.view?.webContents;
    if (!contents || contents.isDestroyed()) return undefined;
    return contents.executeJavaScriptInIsolatedWorld(MEMO_WORLD, [{ code: `window.__naruMemo && ${code}` }], true).catch(() => undefined);
  }));
}

/** Stops memo mode on a tab (the toolbar button, a tab switch, Esc). */
export function stopMemoMode(contents) {
  if (!contents || contents.isDestroyed()) return Promise.resolve();
  return contents.executeJavaScriptInIsolatedWorld(MEMO_WORLD, [{ code: 'window.__naruMemo && window.__naruMemo.stop()' }], true).catch(() => undefined);
}
