/**
 * Visual guide overlay for naru's side-view browser and naru Chrome (`browser.highlight`).
 *
 * Renders a non-blocking, closed Shadow DOM highlight ring + optional floating callout pill
 * directly on the live page so the user can immediately see where to click or look without
 * leaving the side browser.
 *
 * Built strictly with DOM creation APIs (zero `innerHTML`) and installed via a raw JS
 * bootstrap string so it works safely on sites enforcing Trusted Types CSP and stays
 * completely immune to tsx/esbuild helper injection (`__name`).
 */

export const DEFAULT_HIGHLIGHT_DURATION_MS = 45_000;
export const MIN_HIGHLIGHT_DURATION_MS = 2_000;
export const MAX_HIGHLIGHT_DURATION_MS = 120_000;
export const MAX_HIGHLIGHT_LABEL_LENGTH = 160;
export const MAX_ACTIVE_HIGHLIGHTS = 8;

export type HighlightInput = {
  selector?: string;
  text?: string;
  x?: number;
  y?: number;
  label?: string;
  append?: boolean;
  clear?: boolean;
  durationMs?: number;
};

export type HighlightTargetInfo = {
  index: number;
  tag: string | null;
  label: string | null;
  rect: { x: number; y: number; width: number; height: number };
  viewport: { width: number; height: number };
};

export type HighlightResult = {
  cleared?: boolean;
  activeCount: number;
  target?: HighlightTargetInfo;
};

export function normalizeHighlightDuration(raw: number | undefined): number {
  if (raw === undefined) return DEFAULT_HIGHLIGHT_DURATION_MS;
  if (raw <= 0) return 0;
  return Math.max(MIN_HIGHLIGHT_DURATION_MS, Math.min(MAX_HIGHLIGHT_DURATION_MS, Math.round(raw)));
}

export function normalizeHighlightLabel(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_HIGHLIGHT_LABEL_LENGTH);
  return cleaned || null;
}

type BrowserHighlightOptions = {
  label: string | null;
  append: boolean;
  durationMs: number;
  maxItems: number;
  snapToInteractive: boolean;
  point: { x: number; y: number } | null;
};

const GUIDE_BOOTSTRAP_SCRIPT = String.raw`(() => {
  const g = globalThis;
  const doc = g.document;
  const KEY = Symbol.for('naru.aiGuide.v1');
  if (g[KEY] && g[KEY].version === 1) return true;

  const STYLE_TEXT = [
    ':host { all: initial; color-scheme: light dark; }',
    '@keyframes naruGuidePulse {',
    '  0% { box-shadow: 0 0 0 0 rgba(234, 88, 12, 0.52), 0 4px 16px rgba(234, 88, 12, 0.20); }',
    '  70% { box-shadow: 0 0 0 10px rgba(234, 88, 12, 0), 0 4px 16px rgba(234, 88, 12, 0.14); }',
    '  100% { box-shadow: 0 0 0 0 rgba(234, 88, 12, 0), 0 4px 16px rgba(234, 88, 12, 0.20); }',
    '}',
    '.ring {',
    '  position: fixed; box-sizing: border-box; pointer-events: none;',
    '  border: 2.5px solid #ea580c; border-radius: 8px;',
    '  background: rgba(234, 88, 12, 0.11);',
    '  animation: naruGuidePulse 1.6s ease-out infinite;',
    '  transition: opacity 160ms ease;',
    '}',
    '.ring.point { border-radius: 9999px; }',
    '.callout {',
    '  position: fixed; box-sizing: border-box; pointer-events: none;',
    '  display: inline-flex; align-items: center; gap: 6px; max-width: 280px;',
    '  padding: 5px 11px; border-radius: 9999px;',
    '  background: #1c1917; color: #faf8f5;',
    '  font: 600 12.5px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;',
    '  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28), 0 0 0 1px rgba(255, 255, 255, 0.14);',
    '  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;',
    '  transition: opacity 160ms ease;',
    '}',
    '.badge {',
    '  box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;',
    '  min-width: 19px; height: 19px; padding: 0 4px; border-radius: 9999px;',
    '  background: #ea580c; color: #ffffff; font-size: 11px; font-weight: 700; flex-shrink: 0;',
    '}',
    '.dot {',
    '  width: 7px; height: 7px; border-radius: 9999px; background: #fb923c; flex-shrink: 0;',
    '}',
    '.text { overflow: hidden; text-overflow: ellipsis; }',
  ].join('\n');

  let host = null;
  let root = null;
  let rafId = null;
  let listenersBound = false;
  const items = [];

  function ensureHost() {
    if (host && host.isConnected && root) return;
    host = doc.createElement('naru-ai-guide');
    host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;';
    root = host.attachShadow({ mode: 'closed' });
    const style = doc.createElement('style');
    style.textContent = STYLE_TEXT;
    root.appendChild(style);
    doc.documentElement.appendChild(host);
    if (!listenersBound) {
      listenersBound = true;
      g.addEventListener('scroll', scheduleLayout, true);
      g.addEventListener('resize', scheduleLayout);
      g.addEventListener('pointerdown', onPointerDown, true);
      g.addEventListener('keydown', onKeyDown, true);
    }
  }

  function rectOf(item) {
    if (item.el && item.el.isConnected) {
      const r = item.el.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    }
    if (item.point) {
      const size = 44;
      const left = item.point.docX - g.scrollX - size / 2;
      const top = item.point.docY - g.scrollY - size / 2;
      return { left, top, width: size, height: size, right: left + size, bottom: top + size };
    }
    return null;
  }

  function renumber() {
    const multi = items.length > 1;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      item.index = i + 1;
      if (!item.callout || !item.marker) continue;
      if (multi) {
        item.marker.className = 'badge';
        item.marker.textContent = String(item.index);
        item.callout.style.display = 'inline-flex';
      } else if (item.label) {
        item.marker.className = 'dot';
        item.marker.textContent = '';
        item.callout.style.display = 'inline-flex';
      } else {
        item.callout.remove();
        item.callout = null;
        item.marker = null;
      }
    }
  }

  function layout() {
    const vw = g.innerWidth || 1;
    const vh = g.innerHeight || 1;
    const placedBoxes = [];
    const ringBoxes = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const r = rectOf(item);
      if (!r || (r.width <= 0 && r.height <= 0)) {
        ringBoxes.push(null);
        item.ring.style.display = 'none';
        if (item.callout) item.callout.style.display = 'none';
        continue;
      }
      const pad = item.point ? 0 : 4;
      const box = {
        left: r.left - pad,
        top: r.top - pad,
        width: Math.max(16, r.width + pad * 2),
        height: Math.max(16, r.height + pad * 2),
      };
      ringBoxes.push(box);
      item.ring.style.display = 'block';
      item.ring.style.left = Math.round(box.left) + 'px';
      item.ring.style.top = Math.round(box.top) + 'px';
      item.ring.style.width = Math.round(box.width) + 'px';
      item.ring.style.height = Math.round(box.height) + 'px';
    }
    function overlaps(a, b) {
      return a.left < b.left + b.width + 4 && a.left + a.width + 4 > b.left
        && a.top < b.top + b.height + 4 && a.top + a.height + 4 > b.top;
    }
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const box = ringBoxes[i];
      if (!box || !item.callout) continue;
      item.callout.style.display = 'inline-flex';
      const cw = Math.min(280, Math.max(60, item.callout.offsetWidth || 160));
      const ch = item.callout.offsetHeight || 30;
      const cx = Math.max(8, Math.min(vw - cw - 8, box.left));
      const aboveY = box.top - ch - 10;
      const belowY = box.top + box.height + 10;
      const aboveFits = aboveY >= 8;
      const belowFits = belowY + ch <= vh - 8;
      const aboveCand = { left: cx, top: aboveY, width: cw, height: ch };
      const belowCand = { left: cx, top: belowY, width: cw, height: ch };
      const obstacles = ringBoxes.filter((b, idx) => b && idx !== i).concat(placedBoxes);
      const aboveHits = obstacles.some((o) => overlaps(aboveCand, o));
      const belowHits = obstacles.some((o) => overlaps(belowCand, o));
      let cy = aboveFits ? aboveY : Math.min(vh - ch - 8, belowY);
      if (aboveHits && belowFits && !belowHits) cy = belowY;
      else if (!aboveFits && !belowFits) cy = Math.max(8, Math.min(vh - ch - 8, belowY));
      cy = Math.max(8, cy);
      item.callout.style.left = Math.round(cx) + 'px';
      item.callout.style.top = Math.round(cy) + 'px';
      placedBoxes.push({ left: cx, top: cy, width: cw, height: ch });
    }
  }

  function scheduleLayout() {
    if (rafId !== null) return;
    rafId = g.requestAnimationFrame(() => {
      rafId = null;
      layout();
    });
  }

  function teardownIfEmpty() {
    if (items.length > 0) return;
    if (listenersBound) {
      listenersBound = false;
      g.removeEventListener('scroll', scheduleLayout, true);
      g.removeEventListener('resize', scheduleLayout);
      g.removeEventListener('pointerdown', onPointerDown, true);
      g.removeEventListener('keydown', onKeyDown, true);
    }
    if (rafId !== null) {
      g.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (host) {
      host.remove();
      host = null;
      root = null;
    }
  }

  function removeItem(item, immediate) {
    const idx = items.indexOf(item);
    if (idx === -1) return;
    items.splice(idx, 1);
    if (item.timer) g.clearTimeout(item.timer);
    function detachNodes() {
      item.ring.remove();
      if (item.callout) item.callout.remove();
      teardownIfEmpty();
    }
    if (immediate) {
      detachNodes();
    } else {
      item.ring.style.opacity = '0';
      if (item.callout) item.callout.style.opacity = '0';
      g.setTimeout(detachNodes, 170);
    }
    renumber();
    layout();
  }

  function onPointerDown(event) {
    const x = Number(event.clientX);
    const y = Number(event.clientY);
    const targetNode = event.target;
    const toRemove = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.el && item.el.isConnected) {
        const r = item.el.getBoundingClientRect();
        const hitRect = x >= r.left - 10 && x <= r.right + 10 && y >= r.top - 10 && y <= r.bottom + 10;
        const hitDom = targetNode && typeof item.el.contains === 'function' && item.el.contains(targetNode);
        if (hitRect || hitDom) toRemove.push(item);
      } else if (item.point) {
        const cx = item.point.docX - g.scrollX;
        const cy = item.point.docY - g.scrollY;
        if (Math.hypot(x - cx, y - cy) <= 32) toRemove.push(item);
      }
    }
    for (let i = 0; i < toRemove.length; i += 1) removeItem(toRemove[i], false);
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') api.clear();
  }

  const api = {
    version: 1,
    items,
    clear() {
      const list = items.splice(0);
      for (let i = 0; i < list.length; i += 1) {
        if (list[i].timer) g.clearTimeout(list[i].timer);
        list[i].ring.remove();
        if (list[i].callout) list[i].callout.remove();
      }
      teardownIfEmpty();
      return { cleared: true, activeCount: 0 };
    },
    show(element, opts) {
      let targetEl = opts.point ? null : (element || null);
      if (targetEl && opts.snapToInteractive && typeof targetEl.closest === 'function') {
        const interactive = targetEl.closest('button, a, [role="button"], [role="tab"], [role="menuitem"], label');
        if (interactive) targetEl = interactive;
      }
      if (targetEl && typeof targetEl.getBoundingClientRect === 'function') {
        const initial = targetEl.getBoundingClientRect();
        const outOfView = initial.bottom < 0 || initial.top > g.innerHeight || initial.right < 0 || initial.left > g.innerWidth;
        if (outOfView && typeof targetEl.scrollIntoView === 'function') {
          targetEl.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        }
      }
      if (!opts.append) api.clear();
      ensureHost();
      while (items.length >= opts.maxItems) removeItem(items[0], true);

      const ring = doc.createElement('div');
      ring.className = (!targetEl && opts.point) ? 'ring point' : 'ring';
      root.appendChild(ring);

      let callout = null;
      let marker = null;
      if (opts.label || items.length >= 1) {
        callout = doc.createElement('div');
        callout.className = 'callout';
        marker = doc.createElement('span');
        marker.className = 'dot';
        callout.appendChild(marker);
        if (opts.label) {
          const textSpan = doc.createElement('span');
          textSpan.className = 'text';
          textSpan.textContent = opts.label;
          callout.appendChild(textSpan);
        }
        root.appendChild(callout);
      }

      const item = {
        index: items.length + 1,
        el: targetEl,
        point: (!targetEl && opts.point) ? { docX: opts.point.x + g.scrollX, docY: opts.point.y + g.scrollY } : null,
        label: opts.label,
        ring,
        callout,
        marker,
        timer: null,
      };
      if (opts.durationMs > 0) {
        item.timer = g.setTimeout(() => removeItem(item, false), opts.durationMs);
      }
      items.push(item);

      if (items.length > 1) {
        for (let i = 0; i < items.length; i += 1) {
          if (!items[i].callout) {
            const c = doc.createElement('div');
            c.className = 'callout';
            const m = doc.createElement('span');
            m.className = 'badge';
            c.appendChild(m);
            root.appendChild(c);
            items[i].callout = c;
            items[i].marker = m;
          }
        }
      }
      renumber();
      layout();
      const r = rectOf(item) || { left: 0, top: 0, width: 0, height: 0 };
      return {
        activeCount: items.length,
        target: {
          index: item.index,
          tag: targetEl && targetEl.tagName ? String(targetEl.tagName).toLowerCase() : null,
          label: opts.label,
          rect: {
            x: Math.round(r.left),
            y: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
          },
          viewport: { width: Math.round(g.innerWidth || 0), height: Math.round(g.innerHeight || 0) },
        },
      };
    },
  };

  g[KEY] = api;
  return true;
})()`;

/**
 * Highlights a target element or viewport coordinate in the active Playwright page
 * (or clears existing AI guide highlights when `clear: true` without a target).
 */
export async function highlightInPage(page: any, input: HighlightInput): Promise<HighlightResult> {
  const hasSelector = typeof input.selector === 'string' && input.selector.trim().length > 0;
  const hasText = typeof input.text === 'string' && input.text.trim().length > 0;
  const hasCoords = typeof input.x === 'number' && Number.isFinite(input.x)
    && typeof input.y === 'number' && Number.isFinite(input.y);

  if (input.clear === true && !hasSelector && !hasText && !hasCoords) {
    return page.evaluate(() => {
      const api = (globalThis as any)[Symbol.for('naru.aiGuide.v1')];
      return api ? api.clear() : { cleared: true, activeCount: 0 };
    });
  }
  if (!hasSelector && !hasText && !hasCoords) {
    throw new Error('Provide selector, text, x/y coordinates, or clear: true.');
  }

  await page.evaluate(GUIDE_BOOTSTRAP_SCRIPT);

  const opts: BrowserHighlightOptions = {
    label: normalizeHighlightLabel(input.label),
    append: input.append === true,
    durationMs: normalizeHighlightDuration(input.durationMs),
    maxItems: MAX_ACTIVE_HIGHLIGHTS,
    snapToInteractive: !hasSelector && hasText,
    point: !hasSelector && !hasText && hasCoords ? { x: input.x!, y: input.y! } : null,
  };

  if (hasSelector || hasText) {
    const locator = hasSelector
      ? page.locator(input.selector!.trim())
      : page.getByText(input.text!.trim(), { exact: false });
    const count = await locator.count();
    if (!count) {
      throw new Error(hasSelector
        ? `No element matches selector: ${input.selector}`
        : `No element matches text: ${input.text}`);
    }
    return locator.first().evaluate(
      (el: any, payload: BrowserHighlightOptions) => (globalThis as any)[Symbol.for('naru.aiGuide.v1')].show(el, payload),
      opts,
    );
  }

  return page.evaluate(
    (payload: BrowserHighlightOptions) => (globalThis as any)[Symbol.for('naru.aiGuide.v1')].show(null, payload),
    opts,
  );
}
