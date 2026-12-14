import { useSyncExternalStore } from 'react';

import i18n from '@/modules/i18n/config';
import { dataUrlToFile, type PaneMemo } from '@/modules/side-view/desktopBrowser';
import type { ComposerExtras } from '@/shared/composerExtras';

/**
 * naru (M17, docs/specs/side-view.md §15.4): the memos left with [메모] in the desktop
 * browser pane, held per conversation until they are sent. They no longer go into the
 * composer's text one by one: the composer shows them as one "메모 N개" chip, the pane
 * offers [모두 보내기], and whichever message goes next takes the whole batch with it.
 *
 * Kept in memory only (pictures are large); the pins on the page are the app's.
 */

export type TrayMemo = PaneMemo & { id: string };

const trays = new Map<string, TrayMemo[]>();
const listeners = new Set<() => void>();
const EMPTY: TrayMemo[] = [];
let counter = 0;

function emit(): void {
  for (const listener of listeners) listener();
}

function put(sessionId: string, memos: TrayMemo[]): void {
  if (memos.length) trays.set(sessionId, memos);
  else trays.delete(sessionId);
  emit();
}

export function trayMemos(sessionId: string | null | undefined): TrayMemo[] {
  return (sessionId && trays.get(sessionId)) || EMPTY;
}

export function addTrayMemo(sessionId: string, memo: PaneMemo): TrayMemo {
  counter += 1;
  const row: TrayMemo = { ...memo, id: `memo-${Date.now().toString(36)}-${counter}` };
  // A memo saved again under the same number (the page reloaded mid-batch) replaces the old one.
  put(sessionId, [...trayMemos(sessionId).filter((item) => item.number !== memo.number), row]);
  return row;
}

export function editTrayMemo(sessionId: string, id: string, note: string): void {
  const text = note.trim();
  if (!text) return;
  put(sessionId, trayMemos(sessionId).map((item) => (item.id === id ? { ...item, note: text } : item)));
}

const removedListeners = new Set<(sessionId: string, memo: TrayMemo) => void>();

/** Told when a memo is dropped from the batch by hand (the pane takes its pin away). */
export function onTrayRemoved(listener: (sessionId: string, memo: TrayMemo) => void): () => void {
  removedListeners.add(listener);
  return () => removedListeners.delete(listener);
}

export function removeTrayMemo(sessionId: string, id: string): TrayMemo | null {
  const memos = trayMemos(sessionId);
  const gone = memos.find((item) => item.id === id) ?? null;
  if (gone) {
    put(sessionId, memos.filter((item) => item.id !== id));
    for (const listener of removedListeners) listener(sessionId, gone);
  }
  return gone;
}

/** Empties the conversation's tray and hands back what it held (to send it). */
export function takeTrayMemos(sessionId: string | null | undefined): TrayMemo[] {
  const memos = trayMemos(sessionId);
  if (sessionId && memos.length) put(sessionId, []);
  return memos;
}

/** Puts memos back (a send that could not start). */
export function restoreTrayMemos(sessionId: string, memos: TrayMemo[]): void {
  if (!memos.length) return;
  const have = new Set(trayMemos(sessionId).map((item) => item.id));
  put(sessionId, [...memos.filter((item) => !have.has(item.id)), ...trayMemos(sessionId)].sort((a, b) => a.number - b.number));
}

const sentListeners = new Set<(sessionId: string) => void>();

/** Told when a conversation's batch went with a message (the pane then clears its pins). */
export function onTraySent(listener: (sessionId: string) => void): () => void {
  sentListeners.add(listener);
  return () => sentListeners.delete(listener);
}

/**
 * For the composer: the batch as this send's text and pictures. It leaves the tray now;
 * `restore` puts it back if the send stops short, `done` tells the pane it went.
 */
export function takeTrayForSend(sessionId: string, typed: string): ComposerExtras | null {
  const memos = takeTrayMemos(sessionId);
  if (!memos.length) return null;
  const { text, files } = memoBatch(memos, typed);
  return {
    text,
    files,
    delivered: false,
    restore: () => restoreTrayMemos(sessionId, memos),
    done: () => { for (const listener of sentListeners) listener(sessionId); },
  };
}

export function subscribeTray(listener: () => void): () => void {
  return subscribe(listener);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTrayMemos(sessionId: string | null | undefined): TrayMemo[] {
  return useSyncExternalStore(subscribe, () => trayMemos(sessionId), () => EMPTY);
}

/** Where the memo points, for a person: the element's words, or "area". */
export function memoTargetLabel(memo: PaneMemo): string {
  if (!memo.element) return i18n.t('chat:naruSideView.memo.areaLabel', { width: memo.rect.width, height: memo.rect.height });
  const words = memo.element.text || memo.element.name;
  return words ? `${memo.element.tag} "${words}"` : memo.element.tag;
}

/** Most pictures one batch sends (the composer takes 10 attachments in all). */
export const MAX_BATCH_PICTURES = 8;
/** Page pictures per page: the newest view, and one more for memos scrolled away from it. */
const PAGE_PICTURES_PER_PAGE = 2;
/**
 * A spot whose shorter side is under this many pixels in the page picture also gets its
 * close-up. Measured (docs/specs/side-view.md §15.12): in a narrow side view the page picture
 * alone read every defect; opened wide, it missed a clipped name the close-up caught.
 */
const SMALL_IN_PICTURE = 40;

export type BatchPage = { name: string; memo: PaneMemo; numbers: number[] };
export type BatchPlan = { pages: BatchPage[]; closeUps: Map<number, string> };

const byNumber = (memos: PaneMemo[]) => [...memos].sort((a, b) => a.number - b.number);
const sameView = (a: PaneMemo, b: PaneMemo) => a.viewport.width === b.viewport.width && a.viewport.height === b.viewport.height;

/** The memo's spot centre lies in what `view` showed (same page, same viewport size). */
function shows(view: PaneMemo, memo: PaneMemo): boolean {
  if (!view.scroll || !memo.scroll || !sameView(view, memo)) return false;
  const cx = memo.rect.x + memo.scroll.x + memo.rect.width / 2;
  const cy = memo.rect.y + memo.scroll.y + memo.rect.height / 2;
  return cx >= view.scroll.x && cx <= view.scroll.x + view.viewport.width
    && cy >= view.scroll.y && cy <= view.scroll.y + view.viewport.height;
}

/**
 * Which pictures go (docs/specs/side-view.md §15.4): per page, the newest memo's page
 * picture — it shows that memo's pin and every earlier one in view — then, for memos
 * scrolled out of it, one more. A close-up goes for a memo no page picture shows, and for
 * a small spot. Page pictures first, then close-ups, at most MAX_BATCH_PICTURES.
 */
export function planBatchPictures(memos: PaneMemo[]): BatchPlan {
  const groups = new Map<string, PaneMemo[]>();
  for (const memo of byNumber(memos)) groups.set(memo.url, [...(groups.get(memo.url) ?? []), memo]);
  const pages: BatchPage[] = [];
  const shown = new Set<number>();
  const viewOf = new Map<number, PaneMemo>();
  for (const group of groups.values()) {
    let remaining = group;
    for (let i = 0; i < PAGE_PICTURES_PER_PAGE; i += 1) {
      const view = [...remaining].reverse().find((memo) => memo.page && memo.scroll);
      if (!view || pages.length >= MAX_BATCH_PICTURES) break;
      const covered = remaining.filter((memo) => memo.number <= view.number && (memo === view || shows(view, memo)));
      remaining = remaining.filter((memo) => !covered.includes(memo));
      pages.push({ name: `memo-page-${pages.length + 1}.jpg`, memo: view, numbers: covered.map((memo) => memo.number) });
      for (const memo of covered) { shown.add(memo.number); viewOf.set(memo.number, view); }
    }
  }
  // Named in memo order (the view with pin 1 is memo-page-1), whatever order they were picked in.
  pages.sort((a, b) => a.memo.url.localeCompare(b.memo.url) || Math.min(...a.numbers) - Math.min(...b.numbers));
  pages.forEach((page, index) => { page.name = `memo-page-${index + 1}.jpg`; });
  const sorted = byNumber(memos).filter((memo) => memo.picture);
  const needed = sorted.filter((memo) => !shown.has(memo.number));
  const scaleOf = (memo: PaneMemo) => viewOf.get(memo.number)?.pageScale ?? 1;
  const small = sorted.filter((memo) => shown.has(memo.number) && Math.min(memo.rect.width, memo.rect.height) * scaleOf(memo) < SMALL_IN_PICTURE);
  const closeUps = new Map<number, string>();
  for (const memo of [...needed, ...small]) {
    if (pages.length + closeUps.size >= MAX_BATCH_PICTURES) break;
    closeUps.set(memo.number, `memo-${memo.number}.png`);
  }
  return { pages, closeUps };
}

function targetText(memo: PaneMemo): string {
  if (!memo.element) return i18n.t('chat:naruSideView.memo.areaWord');
  return [
    memo.element.tag,
    memo.element.text ? `"${memo.element.text}"` : memo.element.name ? `"${memo.element.name}"` : '',
    memo.element.selector ? `(${memo.element.selector})` : '',
  ].filter(Boolean).join(' ');
}

/**
 * The batch as Claude reads it: what the person typed (or a plain ask), then the memos
 * as one numbered list under their page, naming the pictures that go with them.
 */
export function memoBatch(memos: PaneMemo[], lead = ''): { text: string; files: File[] } {
  if (!memos.length) return { text: lead, files: [] };
  const t = (key: string, opts?: Record<string, unknown>) => i18n.t(`chat:naruSideView.memo.${key}`, opts);
  const plan = planBatchPictures(memos);
  const pageOf = new Map<number, BatchPage>();
  for (const page of plan.pages) for (const number of page.numbers) pageOf.set(number, page);

  const lines: string[] = [];
  lines.push(lead.trim() || t('batchLead', { count: memos.length }));
  lines.push('');
  lines.push(t('batchHeader', { count: memos.length }));
  if (plan.pages.length || plan.closeUps.size) {
    const kinds = [
      plan.pages.length ? t('batchPageKind') : '',
      plan.closeUps.size ? t('batchCloseUpKind') : '',
    ].filter(Boolean);
    lines.push(t('batchImagesPrefix', { kinds: kinds.join(', ') }));
  }
  const groups = new Map<string, PaneMemo[]>();
  for (const memo of byNumber(memos)) groups.set(memo.url, [...(groups.get(memo.url) ?? []), memo]);
  for (const group of groups.values()) {
    const first = group[0];
    const pictures = plan.pages
      .filter((page) => page.memo.url === first.url)
      .map((page) => `${page.name}(${t('batchPins', { numbers: page.numbers.join('·') })})`);
    const pageLine = t('batchPageLine', { url: first.url, width: first.viewport.width, height: first.viewport.height });
    lines.push(`${pageLine}${pictures.length ? ` · ${t('batchImagesInline', { list: pictures.join(', ') })}` : ''}`);
    for (const memo of group) {
      const scrolled = memo.scroll && (memo.scroll.x || memo.scroll.y) ? ` · ${t('batchScroll', { x: memo.scroll.x, y: memo.scroll.y })}` : '';
      const extra = [
        plan.closeUps.has(memo.number) ? t('batchCloseUp', { name: plan.closeUps.get(memo.number) }) : '',
        !pageOf.has(memo.number) && !plan.closeUps.has(memo.number) ? t('noPicture') : '',
        memo.password ? t('batchPasswordMasked') : '',
      ].filter(Boolean).map((part) => ` · ${part}`).join('');
      lines.push(`${memo.number}. ${memo.note.replace(/\s*\n\s*/g, ' / ')}`);
      lines.push(`   ${t('batchTargetPrefix', { target: targetText(memo) })} · x=${memo.rect.x} y=${memo.rect.y} ${memo.rect.width}×${memo.rect.height}${scrolled}${extra}`);
      if (memo.react && (memo.react.components?.length || memo.react.source)) {
        const stack = memo.react.components?.length ? memo.react.components.map((c) => `<${c}>`).join(' ') : '';
        const src = memo.react.source ? ` (${memo.react.source})` : '';
        lines.push(`   React: ${stack}${src}`.trimEnd());
      }
      if (memo.element?.css && Object.keys(memo.element.css).length > 0) {
        const cssSummary = Object.entries(memo.element.css).map(([k, v]) => `${k}: ${v}`).join('; ');
        lines.push(`   CSS: ${cssSummary}`);
      }
      if (memo.extraElements && memo.extraElements.length > 0) {
        const more = memo.extraElements.map((el) => `${el.tag}${el.selector ? `(${el.selector})` : ''}`).join(', ');
        lines.push(`   +${memo.extraElements.length} selected: ${more}`);
      }
    }
  }

  const files: File[] = [];
  const order: string[] = [];
  for (const page of plan.pages) {
    const file = page.memo.page ? dataUrlToFile(page.memo.page, page.name) : null;
    if (file) { files.push(file); order.push(t('batchOrderPage', { name: page.name, numbers: page.numbers.join('·') })); }
  }
  for (const memo of byNumber(memos)) {
    const name = plan.closeUps.get(memo.number);
    const file = name && memo.picture ? dataUrlToFile(memo.picture, name) : null;
    if (file) { files.push(file); order.push(t('batchOrderCloseUp', { name, number: memo.number })); }
  }
  if (order.length) {
    lines.push(t('batchOrderFooter', { count: order.length, list: order.map((name, index) => `${index + 1}) ${name}`).join(', ') }));
  }
  return { text: lines.join('\n'), files };
}
