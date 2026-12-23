import { ArrowLeft, Camera, Check, ImagePlus, Loader2, Maximize2, MessageSquare, Moon, Pin, PinOff, RefreshCw, RotateCcw, Send, Shirt, Smile, Sparkles, Sun, Undo2, Wand2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';

import { useUiStyle } from '@/shared/context/UiStyleContext';
import { endThemeTry, startThemeTry, themeTryId } from '@/shared/uiStyle';
import { authenticatedFetch } from '@/shared/api';
import { cn } from '@/shared/utils';
import { MarkdownContent } from '@/modules/chat/tools/ContentRenderers/MarkdownContent';
import { SlotHandTools, WORD_FIELDS } from '@/modules/theme-board/SlotHandTools';
import { AssetLightboxModal, FloatingPipPreview, IconDockPreview } from '@/modules/theme-board/ThemeBoardExtras';
import type { LightboxTarget } from '@/modules/theme-board/ThemeBoardExtras';
import { MAKER_PROVIDERS, SLOT_ORDER, assetUrl, boardAiWorking, boardApi, fileToBase64, loadMakerChoices, splitMaker } from '@/modules/theme-board/themeBoardApi';
import type { BoardChat, DeckPreview as DeckPreviewData, DraftOption, DraftSummary, DraftView, MakerChoice, PictureFailure, PictureJob, PreviewDeviceId, PreviewState, SlotName } from '@/modules/theme-board/themeBoardApi';
import { FONT_ROLES, FONT_ROLE_KEYS, fetchFontStatus, installCatalogFont, loadCatalogFont, readFontOverride } from '@/shared/fontChoice';
import { FontPicker } from '@/modules/theme-board/FontPicker';
import { findFont, fontFamilyName } from '@shared/fontCatalog';
import type { FontRole } from '@shared/fontCatalog';
import { normalizeLocale, pickLocale } from '@shared/locales';

/**
 * naru (docs/specs/theming.md §3, P3): the theme board.
 *
 * Top: the app itself in an iframe wearing the draft (first screen or a chat, day
 * or night). Then the materials row and five slots of options. Pressing an option
 * puts it on at once — no AI involved — and pins the slot. The board's own chat
 * (right, optional) is where the AI adds options; board buttons send it fixed
 * messages. Nothing changes for the user until 이대로 바꾸기.
 */

const PREVIEW_W = 1440;
const PREVIEW_H = 900;

function useObjectUrl(draftId: string, file: string | undefined) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    if (file) {
      void assetUrl(draftId, file).then((next) => {
        if (!alive) {
          if (next) URL.revokeObjectURL(next);
          return;
        }
        made = next;
        setUrl(next);
      });
    } else {
      setUrl(null);
    }
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [draftId, file]);
  return url;
}

function AssetThumb({ draftId, file, className, tint }: { draftId: string; file?: string; className?: string; tint?: string }) {
  const url = useObjectUrl(draftId, file);
  if (!url) return <div className={cn('animate-pulse bg-muted', className)} />;
  return <img src={url} alt="" draggable={false} className={cn('object-contain', className)} style={tint ? { background: tint } : undefined} />;
}

/** A one-colour mark (a seal): painted in `colour` through its alpha, as the icon will be. */
function MonoThumb({ draftId, file, colour, className }: { draftId: string; file?: string; colour?: string; className?: string }) {
  const url = useObjectUrl(draftId, file);
  if (!url) return <div className={cn('animate-pulse bg-muted', className)} />;
  const mask = `url("${url}") center / contain no-repeat`;
  return <span className={cn('block', className)} style={{ background: colour, WebkitMask: mask, mask }} />;
}

/** Live animated sprite preview right inside a ThemeBoard runner option card. */
function RunnerOptionPreview({
  draftId,
  file,
  frames,
  frameWidth,
  frameHeight,
  inkMask,
  background,
  foreground,
}: {
  draftId: string;
  file?: string;
  frames: number;
  frameWidth: number;
  frameHeight: number;
  inkMask?: boolean;
  background?: string;
  foreground?: string;
}) {
  const url = useObjectUrl(draftId, file);
  const spriteRef = useRef<HTMLDivElement | null>(null);
  const fastRef = useRef(false);
  const [fast, setFast] = useState(false);

  const displayH = 74;
  const displayW = Math.round(displayH * (frameWidth / Math.max(1, frameHeight)));

  useEffect(() => {
    fastRef.current = fast;
  }, [fast]);

  useEffect(() => {
    if (!url || frames <= 1) return undefined;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return undefined;
    }
    let rafId = 0;
    let last = performance.now();
    let phase = 0;
    let lastDrawn = -1;
    const step = (now: number) => {
      const dt = Math.min(0.08, Math.max(0, (now - last) / 1000));
      last = now;
      if (!document.hidden) {
        const fps = fastRef.current ? 15 : 8.5;
        phase = (phase + dt * fps) % frames;
        const idx = Math.floor(phase);
        const spriteEl = spriteRef.current;
        if (spriteEl && idx !== lastDrawn) {
          lastDrawn = idx;
          const pos = `${-idx * displayW}px 0px`;
          if (inkMask) {
            spriteEl.style.maskPosition = pos;
            spriteEl.style.webkitMaskPosition = pos;
          } else {
            spriteEl.style.backgroundPosition = pos;
          }
        }
      }
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [url, frames, displayW, inkMask]);

  if (!url) return <div className="h-24 w-full animate-pulse rounded-md border border-border bg-muted" />;

  return (
    <div
      data-naru="board-runner-preview"
      onMouseEnter={() => setFast(true)}
      onMouseLeave={() => setFast(false)}
      className="relative flex h-24 w-full items-center justify-center overflow-hidden rounded-md border border-border"
      style={{ background }}
    >
      <div
        ref={spriteRef}
        aria-hidden
        data-ink-mask={inkMask ? 'true' : 'false'}
        className="shrink-0 bg-no-repeat"
        style={inkMask ? {
          width: `${displayW}px`,
          height: `${displayH}px`,
          backgroundColor: foreground ?? '#222222',
          WebkitMaskImage: `url("${url}")`,
          maskImage: `url("${url}")`,
          WebkitMaskSize: `${frames * displayW}px ${displayH}px`,
          maskSize: `${frames * displayW}px ${displayH}px`,
          WebkitMaskPosition: '0px 0px',
          maskPosition: '0px 0px',
          WebkitMaskRepeat: 'no-repeat',
          maskRepeat: 'no-repeat',
        } : {
          width: `${displayW}px`,
          height: `${displayH}px`,
          backgroundImage: `url("${url}")`,
          backgroundSize: `${frames * displayW}px ${displayH}px`,
          backgroundPosition: '0px 0px',
        }}
      />
    </div>
  );
}

/** What one option looks like on its card. */
function OptionFace({ view, slot, option }: { view: DraftView; slot: SlotName; option: DraftOption }) {
  const { t, i18n } = useTranslation('settings');
  const { draft, assets, concepts } = view;
  const value = option.value as Record<string, unknown>;
  const pickedConcept = concepts[draft.slots.concept.picked ?? ''] ?? Object.values(concepts)[0];
  if (slot === 'concept') {
    const chip = concepts[option.id];
    if (!chip) return null;
    return (
      <div className="flex h-16 overflow-hidden rounded-md border border-border" style={{ background: chip.background }}>
        <div className="flex flex-1 flex-col justify-center gap-1 px-2">
          <span className="text-[13px] font-semibold" style={{ color: chip.foreground }}>{t('themeBoard.option.sampleGlyph')}</span>
          <span className="h-3 w-10 rounded-sm" style={{ background: chip.primary }} />
        </div>
        <div className="flex w-5 flex-col">
          <span className="flex-1" style={{ background: chip.primary }} />
          <span className="flex-1" style={{ background: chip.accent }} />
        </div>
      </div>
    );
  }
  if (slot === 'landscape') {
    if (value.kind === 'asset') return <AssetThumb draftId={draft.id} file={assets[String(value.assetId)]?.file} className="h-24 w-full rounded-md border border-border bg-muted object-cover" />;
    if (value.kind === 'base') return <div className="h-24 w-full rounded-md border border-border bg-[url('/brand-landscape.webp')] bg-contain bg-right-bottom bg-no-repeat" style={{ backgroundColor: pickedConcept?.background }} />;
    return <div className="flex h-24 items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground">{t('themeBoard.option.noPicture')}</div>;
  }
  if (slot === 'chat') {
    if (value.kind === 'asset') {
      return (
        <div className="relative h-24 w-full overflow-hidden rounded-md border border-border" style={{ background: pickedConcept?.background }}>
          <AssetThumb draftId={draft.id} file={assets[String(value.assetId)]?.file} className="absolute -inset-2 h-[calc(100%+1rem)] w-[calc(100%+1rem)] object-cover opacity-60 blur-[3px]" />
          <span className="absolute left-2 top-3 h-1.5 w-16 rounded-full" style={{ background: pickedConcept?.foreground, opacity: 0.55 }} />
          <span className="absolute left-2 top-6 h-1.5 w-24 rounded-full" style={{ background: pickedConcept?.foreground, opacity: 0.35 }} />
        </div>
      );
    }
    if (value.kind === 'landscape') {
      const land = draft.slots.landscape.options.find((o) => o.id === draft.slots.landscape.picked)?.value as { kind?: string; assetId?: string } | undefined;
      const file = land?.kind === 'asset' && land.assetId ? assets[land.assetId]?.file : undefined;
      return (
        <div className="relative h-24 w-full overflow-hidden rounded-md border border-border" style={{ background: pickedConcept?.background }}>
          {file ? <AssetThumb draftId={draft.id} file={file} className="absolute inset-0 h-full w-full object-cover opacity-40 blur-[3px]" /> : <span className="absolute inset-0 flex items-center justify-center text-[11px] text-muted-foreground">{t('themeBoard.option.blurLandscape')}</span>}
        </div>
      );
    }
    return <div className="flex h-24 items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground" style={{ background: pickedConcept?.background }}>{t('themeBoard.option.empty')}</div>;
  }
  if (slot === 'character') {
    if (value.kind === 'asset') return <AssetThumb draftId={draft.id} file={assets[String(value.assetId)]?.small ?? assets[String(value.assetId)]?.file} className="h-24 w-full rounded-md border border-border p-1" tint={pickedConcept?.background} />;
    const mark = 'url("/brand-mark.png") center / contain no-repeat';
    return <div className="flex h-24 items-center justify-center rounded-md border border-border" style={{ background: pickedConcept?.background }}><span className="block h-[56px] w-[72px]" style={{ background: pickedConcept?.foreground, WebkitMask: mark, mask: mark }} data-naru="default-character" /></div>;
  }
  if (slot === 'runner') {
    if (value.kind === 'asset') {
      const note = assets[String(value.assetId)];
      return (
        <RunnerOptionPreview
          draftId={draft.id}
          file={note?.file}
          frames={Number(value.frames) || 6}
          frameWidth={Number(value.frameWidth) || 180}
          frameHeight={Number(value.frameHeight) || 132}
          inkMask={value.inkMask === true}
          background={pickedConcept?.background}
          foreground={pickedConcept?.foreground}
        />
      );
    }
    return (
      <div className="flex h-24 items-center justify-center rounded-md border border-dashed border-border" style={{ background: pickedConcept?.background }}>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-card/90 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground shadow-sm">
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: pickedConcept?.primary }} aria-hidden />
          96 tok/s
        </span>
      </div>
    );
  }
  if (slot === 'icon') {
    const tile = value.tile === 'primary' ? pickedConcept?.primary : typeof value.tile === 'string' && value.tile.startsWith('#') ? value.tile : pickedConcept?.background;
    const inner = value.mark === 'current'
      ? <img src="/logo-128.png" alt="" className="h-12 w-12 rounded-xl shadow-sm" />
      : value.mark === 'character'
        ? (() => {
          const character = draft.slots.character.options.find((o) => o.id === draft.slots.character.picked)?.value as { kind?: string; assetId?: string } | undefined;
          const file = character?.kind === 'asset' && character.assetId ? (assets[character.assetId]?.small ?? assets[character.assetId]?.file) : undefined;
          return <div className="flex h-12 w-12 items-center justify-center rounded-xl shadow-sm" style={{ background: tile }}>{file ? <AssetThumb draftId={draft.id} file={file} className="h-9 w-9" /> : <span className="naru-brand-mark block h-8 w-9" style={{ background: pickedConcept?.foreground }} />}</div>;
        })()
        : (() => {
          const note = assets[String(value.assetId)] as (typeof assets)[string] & { mono?: boolean } | undefined;
          const ink = value.tile === 'primary' ? undefined : pickedConcept?.foreground;
          return (
            <div className="flex h-12 w-12 items-center justify-center rounded-xl shadow-sm" style={{ background: tile }}>
              {note?.mono ? <MonoThumb draftId={draft.id} file={note.file} colour={ink ?? '#ffffff'} className="h-9 w-9" /> : <AssetThumb draftId={draft.id} file={note?.small ?? note?.file} className="h-9 w-9" />}
            </div>
          );
        })();
    return <div className="flex h-16 items-center justify-center gap-2 rounded-md border border-border bg-muted/40">{inner}</div>;
  }
  // words — show full verse & key phrases without truncation so users can read them before opening
  const wordMap = value.words as Record<string, Record<string, unknown>> | undefined;
  const lang = normalizeLocale(i18n.language);
  const words = wordMap?.[lang] ?? wordMap?.en ?? wordMap?.ko;
  const verses = Array.isArray(words?.verses) ? (words.verses as string[][]) : [];
  const firstVerse = verses[0] ?? null;
  const extraVerseCount = Math.max(0, verses.length - 1);
  return (
    <div className="flex min-h-[5.5rem] flex-col justify-center gap-1 rounded-md border border-border bg-background/60 px-2.5 py-2 text-xs text-muted-foreground">
      {value.kind === 'current' ? (
        <span className="whitespace-normal break-keep leading-relaxed">{t('themeBoard.option.defaultWords')}</span>
      ) : (
        <>
          {firstVerse && (
            <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 font-brush text-[15px] leading-snug text-foreground whitespace-normal break-keep">
              <span>{firstVerse.join(' / ')}</span>
              {extraVerseCount > 0 && (
                <span className="inline-block rounded bg-muted px-1.5 py-0.5 font-sans text-[10px] font-medium text-muted-foreground">
                  {t('themeBoard.wordsPreview.moreVerses', { count: extraVerseCount })}
                </span>
              )}
            </div>
          )}
          {typeof words?.listLabel === 'string' && (
            <span className="whitespace-normal break-keep leading-snug">{t('themeBoard.option.listPrefix', { value: words.listLabel })}</span>
          )}
          {typeof words?.chatEmptyTitle === 'string' && (
            <span className="whitespace-normal break-keep leading-snug">{t('themeBoard.option.newChatPrefix', { value: words.chatEmptyTitle })}</span>
          )}
        </>
      )}
    </div>
  );
}

/** Full readable breakdown of all phrases in the selected wording option, shown right below the cards. */
function WordsDetailPreview({ option }: { option: DraftOption | undefined }) {
  const { t, i18n } = useTranslation('settings');
  if (!option) return null;
  const value = option.value as Record<string, unknown>;
  const lang = normalizeLocale(i18n.language);
  const wordMap = value.words as Record<string, Record<string, unknown>> | undefined;
  const words = wordMap?.[lang] ?? wordMap?.en ?? wordMap?.ko;
  const verses = Array.isArray(words?.verses) ? (words.verses as string[][]) : [];
  const populatedFields = WORD_FIELDS
    .map(([key]) => [key, typeof words?.[key] === 'string' ? String(words[key]).trim() : ''] as const)
    .filter(([, text]) => text.length > 0);

  return (
    <div className="mt-2.5 rounded-lg border border-border bg-background/70 p-3 text-xs" data-naru="board-words-preview">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">
          {option.name}
          <span className="ml-1.5 font-normal text-muted-foreground">· {t('themeBoard.wordsPreview.title')}</span>
        </span>
      </div>
      {value.kind === 'current' ? (
        <p className="text-muted-foreground">{t('themeBoard.wordsPreview.defaultNote')}</p>
      ) : (
        <div className="space-y-2.5">
          {verses.length > 0 && (
            <div>
              <div className="mb-1 text-[11px] text-muted-foreground">{t('themeBoard.wordsPreview.versesLabel')}</div>
              <div className="flex flex-wrap gap-2">
                {verses.map((pair, idx) => (
                  <div key={idx} className="rounded-md border border-border/80 bg-card/80 px-3 py-1.5 font-brush text-[15px] leading-snug text-foreground break-keep">
                    {pair[0]}
                    {pair[1] ? <><br />{pair[1]}</> : null}
                  </div>
                ))}
              </div>
            </div>
          )}
          {populatedFields.length > 0 && (
            <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
              {populatedFields.map(([key, text]) => (
                <div key={key} className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2">
                  <dt className="shrink-0 text-[11px] text-muted-foreground">{t(`themeBoard.hand.wordFields.${key}`)}</dt>
                  <dd className="text-xs text-foreground break-keep">{text}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </div>
  );
}

/** Six other colourings of the picked concept, made by the server (no AI): press one to wear it. */
function ColorVariants({ view, busy, onVariant }: { view: DraftView; busy: boolean; onVariant: (index: number) => void }) {
  const { t } = useTranslation('settings');
  if (!view.variants?.length) return null;
  return (
    <div className="mt-2" data-naru="board-variants">
      <div className="mb-1.5 text-xs text-muted-foreground">{t('themeBoard.variantsTitle')}</div>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {view.variants.map((variant) => (
          <button key={variant.index} type="button" disabled={busy} onClick={() => onVariant(variant.index)} title={variant.line} data-naru="board-variant"
            className="flex w-32 flex-shrink-0 items-center gap-2 rounded-md border border-border p-1.5 text-left hover:border-foreground/30 disabled:opacity-50">
            <span className="flex h-8 w-10 flex-shrink-0 overflow-hidden rounded border border-border" style={{ background: variant.chip.background }}>
              <span className="m-auto text-[11px] font-semibold" style={{ color: variant.chip.foreground }}>{t('themeBoard.option.sampleShort')}</span>
              <span className="w-2.5" style={{ background: variant.chip.primary }} />
              <span className="w-1.5" style={{ background: variant.chip.accent }} />
            </span>
            <span className="truncate text-xs text-foreground">{variant.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function lightboxInfoFor(view: DraftView, slot: SlotName, option: DraftOption, picked: boolean): LightboxTarget | null {
  if (slot !== 'landscape' && slot !== 'chat' && slot !== 'character' && slot !== 'runner') return null;
  const { draft, assets, concepts } = view;
  const value = option.value as Record<string, unknown>;
  const chip = concepts[draft.slots.concept.picked ?? ''] ?? Object.values(concepts)[0];
  if (value.kind === 'asset' && typeof value.assetId === 'string') {
    const file = assets[value.assetId]?.file;
    if (!file) return null;
    return { slot, option, file, picked, tint: slot === 'character' || slot === 'runner' ? chip?.background : undefined };
  }
  if (slot === 'landscape' && value.kind === 'base') {
    return { slot, option, staticUrl: '/brand-landscape.webp', picked, tint: chip?.background };
  }
  if (slot === 'character' && value.kind === 'current') {
    return { slot, option, staticUrl: '/brand-mark.png', picked, tint: chip?.background };
  }
  return null;
}

function SlotRow({
  view,
  slot,
  busy,
  aiReady,
  aiBuilding,
  slotJobs,
  slotFailures,
  recentOptionIds,
  pictureLabel,
  retryingId,
  onPick,
  onPin,
  onMore,
  onAsk,
  onVariant,
  onZoom,
  onRetryFailure,
  run,
}: {
  view: DraftView;
  slot: SlotName;
  busy: boolean;
  aiReady: boolean;
  aiBuilding: boolean;
  slotJobs: PictureJob[];
  slotFailures: PictureFailure[];
  recentOptionIds: Set<string>;
  pictureLabel: string | null;
  retryingId: string | null;
  run: (call: () => Promise<DraftView>) => void;
  onPick: (slot: SlotName, option: string) => void;
  onPin: (slot: SlotName, pinned: boolean) => void;
  onMore: (slot: SlotName) => void;
  onAsk: (slot: SlotName, text: string) => void;
  onVariant: (index: number) => void;
  onZoom: (target: LightboxTarget) => void;
  onRetryFailure: (failureId: string) => void;
}) {
  const { t } = useTranslation('settings');
  const state = view.draft.slots[slot];
  const [text, setText] = useState('');
  const isWords = slot === 'words';
  const isPictureSlot = slot === 'landscape' || slot === 'chat' || slot === 'character' || slot === 'runner';
  const isEmpty = state.options.length === 0;
  const hasCards = !isEmpty || slotJobs.length > 0 || slotFailures.length > 0;
  const pickedOption = state.options.find((o) => o.id === state.picked);
  const pickedConcept = view.concepts[view.draft.slots.concept.picked ?? ''] ?? Object.values(view.concepts)[0];
  return (
    <section id={`board-slot-${slot}`} className="rounded-xl border border-border bg-card/60 p-3" data-naru="board-slot" data-slot={slot}>
      <header className="mb-2 flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-foreground">{t(`themeBoard.slots.${slot}.title`)}</h3>
          <span className="text-xs text-muted-foreground">{t(`themeBoard.slots.${slot}.hint`)}</span>
          <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-medium', isEmpty ? 'bg-muted text-muted-foreground' : 'bg-primary/10 text-primary')}>
            {isEmpty ? t('themeBoard.slotEmptyBadge') : t('themeBoard.slotCountBadge', { count: state.options.length })}
          </span>
          {slotJobs.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300" data-naru="board-slot-drawing-badge">
              <Loader2 className="h-3 w-3 animate-spin" />
              {t('themeBoard.slotDrawingBadge', { count: slotJobs.length })}
            </span>
          )}
        </div>
        {!isEmpty && (
          <button type="button" onClick={() => onPin(slot, !state.pinned)} data-naru="board-pin" aria-pressed={state.pinned}
            className={cn('inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs', state.pinned ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent')}>
            {state.pinned ? <Pin className="h-3.5 w-3.5" /> : <PinOff className="h-3.5 w-3.5" />}{state.pinned ? t('themeBoard.pinned') : t('themeBoard.pin')}
          </button>
        )}
      </header>
      <div className="flex items-stretch gap-2.5 overflow-x-auto pb-1">
        {!hasCards ? (
          <div className="flex min-h-[5.5rem] flex-1 items-center gap-2.5 rounded-lg border border-dashed border-border bg-background/40 px-4 py-3 text-xs text-muted-foreground" data-naru="board-slot-empty">
            {aiBuilding ? (
              <>
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
                <span>{t('themeBoard.slotBuilding')}</span>
              </>
            ) : (
              <span className="leading-relaxed break-keep">{t(`themeBoard.slots.${slot}.empty`)}</span>
            )}
          </div>
        ) : (
          <>
            {shownOrder(state.options).map((option) => {
              const picked = option.id === state.picked;
              const isNew = recentOptionIds.has(option.id);
              const zoomTarget = lightboxInfoFor(view, slot, option, picked);
              return (
                <div
                  key={option.id}
                  className={cn(
                    'group relative flex flex-shrink-0 flex-col rounded-lg border transition-all',
                    isWords ? 'w-64 sm:w-72' : isPictureSlot ? 'w-48' : 'w-44',
                    picked ? 'border-primary bg-accent/50' : 'border-border hover:border-foreground/30',
                    isNew && 'ring-2 ring-amber-500/60',
                  )}
                >
                  {isNew && (
                    <span className="pointer-events-none absolute left-2.5 top-2.5 z-10 rounded-full bg-amber-600 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-sm" data-naru="board-option-new">
                      {t('themeBoard.skeleton.justArrived')}
                    </span>
                  )}
                  {zoomTarget && (
                    <button
                      type="button"
                      onClick={(event) => { event.stopPropagation(); onZoom(zoomTarget); }}
                      data-naru="board-option-zoom"
                      title={t('themeBoard.lightbox.zoom')}
                      className="absolute right-2.5 top-2.5 z-10 inline-flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-80 backdrop-blur-xs transition-opacity hover:opacity-100 group-hover:opacity-100"
                    >
                      <Maximize2 className="h-3 w-3" />
                      {t('themeBoard.lightbox.zoom')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onPick(slot, option.id)}
                    disabled={busy}
                    data-naru="board-option"
                    data-option={option.id}
                    aria-pressed={picked}
                    className={cn('flex flex-1 flex-col gap-1.5 text-left', isWords ? 'p-2' : 'p-1.5')}
                  >
                    <OptionFace view={view} slot={slot} option={option} />
                    <span className="flex items-start justify-between gap-1 px-0.5">
                      <span className="min-w-0">
                        <span className={cn('block text-[13px] font-medium text-foreground', !isWords && 'truncate')}>{option.name}</span>
                        {option.line && (
                          <span className={cn('text-[11px] leading-snug text-muted-foreground', isWords ? 'mt-0.5 block whitespace-normal break-keep' : 'line-clamp-2')}>
                            {option.line}
                          </span>
                        )}
                      </span>
                      {picked && <Check className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-primary" />}
                    </span>
                  </button>
                </div>
              );
            })}
            {slotJobs.map((job) => (
              <div
                key={`job-${job.id}`}
                data-naru="board-slot-skeleton"
                className={cn(
                  'flex flex-shrink-0 flex-col gap-1.5 rounded-lg border border-dashed border-amber-500/60 bg-amber-500/5 p-1.5',
                  isPictureSlot ? 'w-48' : 'w-44',
                )}
              >
                <div className="flex h-24 flex-col items-center justify-center gap-1.5 rounded-md bg-amber-500/10 px-2 text-center animate-pulse">
                  <Loader2 className="h-4 w-4 animate-spin text-amber-700 dark:text-amber-300" />
                  <span className="line-clamp-2 text-[11px] font-medium text-amber-800 dark:text-amber-200">
                    {t('themeBoard.skeleton.drawing', { name: job.name || t('themeBoard.skeleton.fallbackName') })}
                  </span>
                </div>
                <span className="px-0.5 text-[11px] text-amber-700/90 dark:text-amber-300/90">
                  {pictureLabel ? t('themeBoard.skeleton.serviceNote', { label: pictureLabel }) : t('themeBoard.skeleton.workingNote')}
                </span>
              </div>
            ))}
            {slotFailures.map((failure) => (
              <div
                key={failure.id}
                data-naru="board-slot-failure"
                className={cn(
                  'flex flex-shrink-0 flex-col justify-between gap-2 rounded-lg border border-dashed border-destructive/50 bg-destructive/5 p-2.5 text-left',
                  isPictureSlot ? 'w-48' : 'w-44',
                )}
              >
                <div>
                  <div className="text-xs font-semibold text-destructive">{t('themeBoard.retry.failedTitle', { name: failure.name })}</div>
                  <p className="mt-1 line-clamp-3 text-[11px] leading-snug text-muted-foreground break-keep">{failure.why}</p>
                </div>
                {failure.canRetry && (
                  <button
                    type="button"
                    disabled={busy || retryingId === failure.id}
                    onClick={() => onRetryFailure(failure.id)}
                    data-naru="board-slot-retry"
                    className="inline-flex w-full items-center justify-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-50"
                  >
                    <RotateCcw className={cn('h-3 w-3', retryingId === failure.id && 'animate-spin')} />
                    {retryingId === failure.id ? t('themeBoard.retry.retrying') : t('themeBoard.retry.button')}
                  </button>
                )}
              </div>
            ))}
          </>
        )}
        <button type="button" onClick={() => onMore(slot)} disabled={!aiReady || busy} data-naru="board-more" title={aiReady ? '' : t('themeBoard.moreOptionsDisabled')}
          className="flex w-28 flex-shrink-0 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border px-2 text-center text-xs text-muted-foreground hover:bg-accent/40 disabled:opacity-50">
          <Sparkles className="h-4 w-4" />{isEmpty ? t('themeBoard.fillSlotWithAi') : t('themeBoard.moreOptions')}
        </button>
      </div>
      {slot === 'concept' && <ColorVariants view={view} busy={busy} onVariant={onVariant} />}
      {slot === 'icon' && <IconDockPreview view={view} option={pickedOption} chip={pickedConcept} />}
      {isWords && <WordsDetailPreview option={pickedOption} />}
      <SlotHandTools view={view} slot={slot} busy={busy} run={run} />
      <form className="mt-2 flex gap-2" onSubmit={(event) => { event.preventDefault(); if (text.trim()) { onAsk(slot, text); setText(''); } }}>
        <input value={text} onChange={(event) => setText(event.target.value)} disabled={!aiReady} placeholder={aiReady ? t('themeBoard.askPlaceholder') : t('themeBoard.askPlaceholderDisabled')}
          className="min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground disabled:opacity-60" />
        <button type="submit" disabled={!aiReady || !text.trim()} className="rounded-md border border-border px-3 text-sm text-foreground hover:bg-accent disabled:opacity-50">{t('themeBoard.askButton')}</button>
      </form>
    </section>
  );
}

/**
 * The order a slot shows its options in (2026-12-02; requirement: what the AI made shows first):
 * the AI's options first, in the order the AI made them (its first is its lead); then the user's
 * own (an uploaded photo), then what the board started with. Only the view: the draft keeps its order.
 */
const SOURCE_RANK: Record<string, number> = { ai: 0, user: 1, server: 2 };
export function shownOrder<T extends { source: string }>(options: T[]): T[] {
  return options
    .map((option, index) => ({ option, index }))
    .sort((a, b) => (SOURCE_RANK[a.option.source] ?? 2) - (SOURCE_RANK[b.option.source] ?? 2) || a.index - b.index)
    .map(({ option }) => option);
}

type FontIds = Record<FontRole, string>;
const familyOf = (id: string) => { const font = findFont(id); return font ? `"${fontFamilyName(font)}", ${font.fallback}` : null; };
/** What an empty pick shows, per base look (index.css · tailwind.config.js: 수묵 heads in 궁서, the others in the body face). */
const defaultFont = (role: FontRole, base: string | undefined, lang: string, sameAsBody: string) => {
  if (role === 'body') {
    const f = findFont('pretendard');
    return { name: f ? pickLocale(f.name, lang) : 'Pretendard', family: '"Pretendard Variable", sans-serif' };
  }
  if (role === 'heading' && base !== 'sumuk') return { name: sameAsBody, family: null };
  const g = findFont('gungseo');
  return { name: g ? pickLocale(g.name, lang) : 'Chosun Gungseo', family: '"Chosun Gungseo", serif' };
};

function FontSpecimen({ ids, base, chip, verse, listLabel, flash }: { ids: FontIds; base: string | undefined; chip?: { background: string; foreground: string; primary: string }; verse: [string, string]; listLabel: string; flash: FontRole | null }) {
  const { t, i18n } = useTranslation('settings');
  const family = (role: FontRole) => (ids[role] ? familyOf(ids[role]) : null) ?? defaultFont(role, base, i18n.language, t('themeBoard.fonts.sameAsBody')).family ?? (familyOf(ids.body) ?? '"Pretendard Variable", sans-serif');
  const part = (role: FontRole) => cn('rounded transition-shadow duration-500', flash === role ? 'shadow-[0_0_0_2px_hsl(var(--primary))]' : 'shadow-none');
  const tag = (role: FontRole) => <span className="mb-1 block text-[10px] font-medium uppercase tracking-wide opacity-55" style={{ fontFamily: '"Pretendard Variable", sans-serif' }}>{t(FONT_ROLE_KEYS[role].labelKey)}</span>;
  return (
    <div className="mb-3 grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] overflow-hidden rounded-lg border border-border" style={{ background: chip?.background, color: chip?.foreground }} data-naru="font-specimen">
      <div className="space-y-2 border-r border-current/10 p-3" style={{ borderColor: 'color-mix(in srgb, currentColor 12%, transparent)' }}>
        <div className={part('brush')}>{tag('brush')}<span className="block text-[34px] leading-[38px]" style={{ fontFamily: family('brush') }} data-naru="specimen-wordmark">{t('themeBoard.fonts.specimenWordmark')}</span></div>
        <div className={part('heading')}>
          {tag('heading')}
          <span className="block text-[11px] font-semibold opacity-70" style={{ fontFamily: family('heading') }}>{t('themeBoard.fonts.specimenRunning')}</span>
          <span className="block truncate text-[15px] leading-6" style={{ fontFamily: family('heading') }} data-naru="specimen-project">{t('themeBoard.fonts.specimenProject1')}</span>
          <span className="block truncate text-[15px] leading-6" style={{ fontFamily: family('heading') }}>{t('themeBoard.fonts.specimenProject2')}</span>
        </div>
      </div>
      <div className="space-y-2 p-3">
        <div className={part('brush')}>{tag('brush')}<span className="block text-[21px] leading-8" style={{ fontFamily: family('brush') }} data-naru="specimen-verse">{verse[0]}<br />{verse[1]}</span></div>
        <div className={part('heading')}>{tag('heading')}<span className="block truncate text-[17px] font-semibold" style={{ fontFamily: family('heading') }}>{listLabel}</span></div>
        <div className={part('body')}>{tag('body')}<span className="block text-sm leading-relaxed opacity-90" style={{ fontFamily: family('body') }} data-naru="specimen-body">{t('themeBoard.fonts.specimenBody')}</span></div>
      </div>
    </div>
  );
}

function BoardFonts({ view, busy, showSpecimen = true, onFont }: { view: DraftView; busy: boolean; showSpecimen?: boolean; onFont: (role: FontRole, id: string) => Promise<void> }) {
  const { t, i18n } = useTranslation('settings');
  const [installed, setInstalled] = useState<Record<string, boolean>>({});
  const [working, setWorking] = useState<FontRole | null>(null);
  const [flash, setFlash] = useState<FontRole | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [override] = useState(readFontOverride);
  useEffect(() => { void fetchFontStatus().then(setInstalled); }, []);
  const pickedConcept = view.draft.slots.concept.options.find((o) => o.id === view.draft.slots.concept.picked);
  const concept = pickedConcept?.value as { base?: string; fonts?: Record<string, string> } | undefined;
  const current = (role: FontRole) => {
    const own = view.draft.fonts?.[role];
    return own !== undefined ? own : (concept?.fonts?.[role] ?? '');
  };
  const ids: FontIds = { body: current('body'), heading: current('heading'), brush: current('brush') };
  useEffect(() => { for (const id of Object.values(ids)) if (id) void loadCatalogFont(id); });
  const lang = normalizeLocale(i18n.language);
  const wordMap = (view.draft.slots.words.options.find((o) => o.id === view.draft.slots.words.picked)?.value as { words?: Record<string, { verses?: [string, string][]; listLabel?: string }> } | undefined)?.words;
  const words = wordMap?.[lang] ?? wordMap?.en ?? wordMap?.ko;
  const verse: [string, string] = words?.verses?.[0] ?? [t('themeBoard.fonts.specimenVerse1'), t('themeBoard.fonts.specimenVerse2')];
  const chip = pickedConcept ? view.concepts[pickedConcept.id] : undefined;
  const choose = async (role: FontRole, id: string) => {
    setError(null);
    setWorking(role);
    try {
      if (id && !installed[id]) {
        await installCatalogFont(id);
        setInstalled((value) => ({ ...value, [id]: true }));
      }
      if (id) await loadCatalogFont(id);
      await onFont(role, id);
      setFlash(role);
      window.setTimeout(() => setFlash((now) => (now === role ? null : now)), 1600);
    } catch (e) {
      setError(t('themeSettings.fontDownloadError', { message: (e as Error).message }));
    } finally {
      setWorking(null);
    }
  };
  const overridden = FONT_ROLES.filter((role) => override[role]);
  const overriddenList = overridden
    .map((role) => {
      const f = findFont(override[role]);
      return `${t(FONT_ROLE_KEYS[role].labelKey)} '${f ? pickLocale(f.name, i18n.language) : ''}'`;
    })
    .join(', ');
  return (
    <section className="rounded-xl border border-border bg-card/60 p-3" data-naru="board-fonts">
      <header className="mb-2 flex items-baseline gap-2">
        <h3 className="text-sm font-semibold text-foreground">{t('themeBoard.fonts.title')}</h3>
        <span className="text-xs text-muted-foreground">{t('themeBoard.fonts.hint')}</span>
      </header>
      {showSpecimen && <FontSpecimen ids={ids} base={concept?.base} chip={chip} verse={verse} listLabel={words?.listLabel ?? t('themeBoard.fonts.specimenList')} flash={flash} />}
      <div className="grid gap-3 sm:grid-cols-3">
        {FONT_ROLES.map((role) => (
          <div key={role} className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground" data-naru="board-font" data-role={role}>
            <span className="font-medium text-foreground">{t(FONT_ROLE_KEYS[role].labelKey)}</span>
            <span className="truncate">{t(FONT_ROLE_KEYS[role].whereKey)}</span>
            <FontPicker role={role} value={ids[role]} installed={installed} disabled={busy || working === role}
              defaultLabel={working === role ? t('themeSettings.fontLoading') : t('themeBoard.fonts.defaultOf', { name: defaultFont(role, concept?.base, i18n.language, t('themeBoard.fonts.sameAsBody')).name })} onChoose={(id) => void choose(role, id)} />
          </div>
        ))}
      </div>
      {overridden.length > 0 && (
        <p className="mt-2 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs text-foreground" data-naru="board-font-override">
          {t('themeBoard.fonts.overrideNotice', { list: overriddenList })}
        </p>
      )}
      {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
    </section>
  );
}

function Preview({ draftId, round }: { draftId: string; round: number }) {
  const { t } = useTranslation('settings');
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<'home' | 'chat' | 'deck'>('home');
  const [dark, setDark] = useState(false);
  const [scale, setScale] = useState(0.5);
  const [sessionPath, setSessionPath] = useState<string | null>(null);
  useEffect(() => {
    void authenticatedFetch('/api/projects').then((r) => r.json()).then((body: unknown) => {
      const list = (Array.isArray(body) ? body : (body as { projects?: unknown[] }).projects ?? []) as { sessions?: { id: string; lastActivity?: string; updated_at?: string }[] }[];
      const latest = list.flatMap((p) => p.sessions ?? []).sort((a, b) => String(b.lastActivity ?? b.updated_at ?? '').localeCompare(String(a.lastActivity ?? a.updated_at ?? '')))[0];
      if (latest?.id) setSessionPath(`/session/${latest.id}`);
    }).catch(() => {});
  }, []);
  useEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(() => setScale(element.clientWidth / PREVIEW_W));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const paint = useCallback(() => {
    const doc = frame.current?.contentDocument;
    // A frame still loading can have a document with no root yet: its onLoad paints it.
    if (!doc?.documentElement) return;
    doc.documentElement.classList.toggle('dark', dark);
    frame.current?.contentWindow?.postMessage({ type: 'naru-theme-draft-refresh' }, window.location.origin);
  }, [dark]);
  useEffect(() => { paint(); }, [paint, round]);
  // Day/night inside the preview: the app's own theme follows the user's setting, so the board holds it.
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.documentElement) return undefined;
    const observer = new MutationObserver(() => { if (doc.documentElement.classList.contains('dark') !== dark) doc.documentElement.classList.toggle('dark', dark); });
    observer.observe(doc.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, [dark, page]);
  const src = `${page === 'chat' && sessionPath ? sessionPath : '/'}?naruThemeDraft=${draftId}`;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {(['home', 'chat', 'deck'] as const).map((p) => (
          <button key={p} type="button" onClick={() => setPage(p)} disabled={p === 'chat' && !sessionPath} data-naru="board-preview-page" data-page={p} className={cn('rounded-md px-2.5 py-1', page === p ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent')}>{t(`themeBoard.preview.${p}`)}</button>
        ))}
        <span className="mx-1 h-4 w-px bg-border" />
        <button type="button" onClick={() => setDark(false)} className={cn('inline-flex items-center gap-1 rounded-md px-2.5 py-1', !dark ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent')}><Sun className="h-3.5 w-3.5" />{t('themeBoard.preview.day')}</button>
        <button type="button" onClick={() => setDark(true)} className={cn('inline-flex items-center gap-1 rounded-md px-2.5 py-1', dark ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent')}><Moon className="h-3.5 w-3.5" />{t('themeBoard.preview.night')}</button>
        <span className="ml-auto text-muted-foreground">{t('themeBoard.preview.note')}</span>
      </div>
      <div ref={box} className="relative w-full overflow-hidden rounded-xl border border-border bg-muted" style={{ height: PREVIEW_H * scale }}>
        {page === 'deck' ? <DeckPreview draftId={draftId} round={round} night={dark} /> : (
          <iframe ref={frame} key={src} src={src} title={t('themeBoard.preview.iframeTitle')} onLoad={paint} data-naru="board-preview"
            className="pointer-events-none absolute left-0 top-0 origin-top-left border-0" style={{ width: PREVIEW_W, height: PREVIEW_H, transform: `scale(${scale})` }} />
        )}
      </div>
    </div>
  );
}

const DECK_DEVICES: PreviewDeviceId[] = ['mirabox-n4pro', 'elgato-mk2', 'elgato-mini', 'elgato-neo', 'elgato-xl'];
const DECK_STATES: PreviewState[] = ['idle', 'banner', 'detail'];

/**
 * The deck in the draft's colours across devices & states (deck-universal §5.3):
 * uses the plugin's own renderer, never burdens users without a deck ("optional bonus").
 */
function DeckPreview({ draftId, round, night }: { draftId: string; round: number; night: boolean }) {
  const { t } = useTranslation('settings');
  const [usagePage, setUsagePage] = useState(-1);
  const [device, setDevice] = useState<PreviewDeviceId>('mirabox-n4pro');
  const [state, setState] = useState<PreviewState>('idle');
  const [deck, setDeck] = useState<DeckPreviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [genBusy, setGenBusy] = useState<'strip' | 'tiles' | 'reset' | null>(null);
  const [localRound, setLocalRound] = useState(0);

  useEffect(() => {
    let alive = true;
    boardApi.readDeck(draftId, night, usagePage, device, state)
      .then((next) => { if (alive) { setDeck(next); setError(null); } })
      .catch(() => { if (alive) setError(t('themeBoard.preview.deckError')); });
    return () => { alive = false; };
  }, [draftId, round, localRound, night, usagePage, device, state, t]);

  const step = () => setUsagePage((page) => (page + 1 >= (deck?.usagePages ?? 3) ? -1 : page + 1));
  const triggerArt = async (kind: 'strip' | 'tiles' | 'reset') => {
    setGenBusy(kind);
    setError(null);
    try {
      await boardApi.generateDeckArt(draftId, kind);
      setLocalRound((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('themeBoard.preview.deckError'));
    } finally {
      setGenBusy(null);
    }
  };

  const cols = deck?.cols ?? 5;
  const usageIdx = deck?.usageKeyIndex ?? 9;
  const frameMaxW = cols === 8 ? 'max-w-[760px]' : cols === 3 ? 'max-w-[340px]' : cols === 4 ? 'max-w-[460px]' : 'max-w-[660px]';

  return (
    <div className="absolute inset-0 flex flex-col items-center justify-between gap-2 overflow-auto bg-muted p-3" data-naru="board-deck">
      {/* Gentle user-journey banner: discovery for non-deck users, live-sync reassurance for deck owners */}
      <div className="flex w-full max-w-[940px] flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/80 px-3 py-1.5 text-[11px]">
        <span className="text-muted-foreground">
          {deck?.deckConnected ? t('themeBoard.preview.deckConnected') : t('themeBoard.preview.deckDiscovery')}
        </span>
        {deck && !deck.theme.sumuk && !deck.hasCustomStrip && !deck.hasCustomTiles && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
            {t('themeBoard.preview.deckAutoBadge')}
          </span>
        )}
      </div>

      {/* Device selector & preview state toggle */}
      <div className="flex w-full max-w-[940px] flex-wrap items-center justify-center gap-1.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-1" data-naru="board-deck-devices">
          {DECK_DEVICES.map((id) => (
            <button key={id} type="button" onClick={() => setDevice(id)} data-device={id}
              className={cn('rounded-md px-2 py-0.5 transition-colors', device === id ? 'bg-primary text-primary-foreground' : 'bg-background/70 text-muted-foreground hover:bg-accent')}>
              {t(`themeBoard.preview.deckDevice.${id}`)}
            </button>
          ))}
        </div>
        <span className="mx-1 h-3.5 w-px bg-border" />
        <div className="flex items-center gap-1" data-naru="board-deck-states">
          {DECK_STATES.map((st) => (
            <button key={st} type="button" onClick={() => setState(st)} data-state={st}
              className={cn('rounded-md px-2 py-0.5 transition-colors', state === st ? 'bg-primary text-primary-foreground' : 'bg-background/70 text-muted-foreground hover:bg-accent')}>
              {t(`themeBoard.preview.deckState.${st}`)}
            </button>
          ))}
        </div>
      </div>

      {error && <p className="text-xs text-destructive">{error}</p>}

      {deck && (
        <div className="flex w-full max-w-[940px] items-center justify-center gap-4">
          {deck.home && (
            <div className="flex w-[98px] flex-shrink-0 flex-col items-center gap-1.5">
              <div className="w-full rounded-[16px] bg-[#121110] p-2 shadow-lg">
                <div className="aspect-square overflow-hidden rounded-[12%]" data-naru="board-deck-home">
                  <img src={deck.home} alt="" className="h-full w-full" />
                </div>
              </div>
              <span className="text-center text-[10px] text-muted-foreground">{t('themeBoard.preview.deckHomeKey')}</span>
            </div>
          )}
          <div className={cn('min-w-0 flex-1 rounded-[20px] bg-[#121110] p-[2.4%] shadow-lg', frameMaxW)}>
            <div className="grid gap-[2.2%]" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
              {deck.keys.map((src, index) => (index === usageIdx ? (
                <button key={index} type="button" onClick={step} title={t('themeBoard.preview.deckUsageHint')} data-naru="board-deck-usage"
                  className="aspect-square overflow-hidden rounded-[12%] outline outline-2 outline-offset-2 outline-amber-400/80 focus-visible:outline-primary">
                  <img src={src} alt="" className="h-full w-full" />
                </button>
              ) : (
                <div key={index} className="aspect-square overflow-hidden rounded-[12%]"><img src={src} alt="" className="h-full w-full" /></div>
              )))}
            </div>
            {deck.strip.length > 0 && (
              <div className="mt-[2.4%] flex overflow-hidden rounded-lg" style={{ aspectRatio: '8 / 1' }}>
                {deck.strip.map((src, index) => <img key={index} src={src} alt="" className="h-full w-1/4" />)}
              </div>
            )}
            {deck.infobar && (
              <div className="mx-auto mt-[3%] w-[56%] overflow-hidden rounded-md border border-white/10" style={{ aspectRatio: '232 / 50' }} data-naru="board-deck-infobar">
                <img src={deck.infobar} alt="" className="h-full w-full" />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Opt-in art generation buttons (0 extra AI calls by default) + footer note */}
      <div className="flex w-full max-w-[940px] flex-wrap items-center justify-between gap-2 text-[11px]">
        <p className="text-muted-foreground">{deck?.theme.sumuk ? t('themeBoard.preview.deckSumuk') : t('themeBoard.preview.deckNote')}</p>
        {deck && !deck.theme.sumuk && deck.generationAvailable && (
          <div className="flex flex-wrap items-center gap-1.5" data-naru="board-deck-gen">
            <button type="button" disabled={genBusy !== null} onClick={() => { void triggerArt('strip'); }}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] hover:bg-accent disabled:opacity-50">
              {genBusy === 'strip' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
              {genBusy === 'strip' ? t('themeBoard.preview.deckGenWorking') : t('themeBoard.preview.deckGenStrip')}
            </button>
            <button type="button" disabled={genBusy !== null} onClick={() => { void triggerArt('tiles'); }}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] hover:bg-accent disabled:opacity-50">
              {genBusy === 'tiles' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
              {genBusy === 'tiles' ? t('themeBoard.preview.deckGenWorking') : t('themeBoard.preview.deckGenTiles')}
            </button>
            {(deck.hasCustomStrip || deck.hasCustomTiles) && (
              <button type="button" disabled={genBusy !== null} onClick={() => { void triggerArt('reset'); }}
                className="rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent disabled:opacity-50">
                {t('themeBoard.preview.deckGenReset')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

type ChatMessage = BoardChat['messages'][number];
type ChatGroup = { kind: 'tools'; key: string; names: string[] } | { kind: 'message'; key: string; message: ChatMessage };

/** Folds each run of tool calls into one line, so the chat reads as talk, not a log. */
function groupChatMessages(messages: ChatMessage[]): ChatGroup[] {
  const out: ChatGroup[] = [];
  messages.forEach((m, i) => {
    const last = out[out.length - 1];
    if (m.kind === 'tool_use') {
      if (last?.kind === 'tools') last.names.push(m.text);
      else out.push({ kind: 'tools', key: `t${i}`, names: [m.text] });
    } else {
      out.push({ kind: 'message', key: `m${i}`, message: m });
    }
  });
  return out;
}

export function SideChat({ draftId, aiReady, onClose, onSent }: { draftId: string; aiReady: boolean; onClose: () => void; onSent: () => void }) {
  const { t } = useTranslation('settings');
  const [chat, setChat] = useState<BoardChat | null>(null);
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    const load = () => boardApi.readChat(draftId).then((next) => { if (alive) setChat(next); }).catch(() => {});
    void load();
    const timer = window.setInterval(load, 2000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [draftId]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [chat?.messages.length]);
  const lastUser = [...(chat?.messages ?? [])].reverse().findIndex((m) => m.role === 'user');
  // The board's own first message is not shown, so a started chat with nothing yet is waiting too.
  const waiting = Boolean(chat?.running) || (lastUser === 0) || Boolean(chat?.sessionId && !chat.messages.length);
  return (
    <aside className="flex h-full w-[360px] flex-shrink-0 flex-col border-l border-border bg-background" data-naru="board-chat">
      <header className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground"><MessageSquare className="h-4 w-4" />{t('themeBoard.chat.title')}</span>
        <button type="button" onClick={onClose} className="rounded-md p-1 text-muted-foreground hover:bg-accent" aria-label={t('themeBoard.chat.close')}><X className="h-4 w-4" /></button>
      </header>
      <div className="flex-1 space-y-2 overflow-y-auto px-3 py-3 text-sm">
        {!chat?.messages.length && !chat?.sessionId && <p className="text-xs text-muted-foreground">{aiReady ? t('themeBoard.chat.emptyReady') : t('themeBoard.chat.emptyNoAi')}</p>}
        {groupChatMessages(chat?.messages ?? []).map((g) => g.kind === 'tools'
          ? (
            <details key={g.key} className="group rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground" data-naru="board-chat-tools">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
                <span>{t('themeBoard.chat.toolSteps', { count: g.names.length })}</span>
                <span className="group-open:hidden">{t('themeBoard.chat.toolShow')}</span>
                <span className="hidden group-open:inline">{t('themeBoard.chat.toolHide')}</span>
              </summary>
              <ul className="mt-1.5 space-y-0.5 font-mono text-[11px]">
                {g.names.map((name, j) => <li key={j}>{name}</li>)}
              </ul>
            </details>
          )
          : g.message.role === 'user'
            ? <div key={g.key} className="ml-6 whitespace-pre-wrap rounded-lg bg-primary/10 px-2.5 py-1.5 text-foreground">{g.message.text}</div>
            : <div key={g.key} className="mr-4 rounded-lg bg-muted px-2.5 py-1.5 text-foreground"><MarkdownContent content={g.message.text} className="prose prose-sm max-w-none text-foreground dark:prose-invert" /></div>)}
        {waiting && <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t('themeBoard.chat.working')}</div>}
        <div ref={end} />
      </div>
      <form className="flex gap-2 border-t border-border p-2" onSubmit={(event) => { event.preventDefault(); if (!text.trim()) return; void boardApi.chat(draftId, text).then(onSent); setText(''); }}>
        <input value={text} onChange={(event) => setText(event.target.value)} disabled={!aiReady} placeholder={t('themeBoard.chat.placeholder')} className="min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm" />
        <button type="submit" disabled={!aiReady || !text.trim()} className="rounded-md bg-primary px-2.5 text-primary-foreground disabled:opacity-50" aria-label={t('themeBoard.chat.send')}><Send className="h-4 w-4" /></button>
      </form>
    </aside>
  );
}

export function ThemeBoardRoute() {
  const { t, i18n } = useTranslation('settings');
  const { draftId = '' } = useParams<{ draftId: string }>();
  const navigate = useNavigate();
  const { setUiStyle } = useUiStyle();
  const [view, setView] = useState<DraftView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const [chatOpen, setChatOpen] = useState(true);
  const [models, setModels] = useState<MakerChoice[]>([]);
  const [concept, setConcept] = useState('');
  const [draggingPhoto, setDraggingPhoto] = useState(false);
  const [applied, setApplied] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<LightboxTarget | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [previewOutOfView, setPreviewOutOfView] = useState(false);
  const [recentOptionIds, setRecentOptionIds] = useState<Set<string>>(() => new Set());
  const seenOptionIds = useRef<Set<string> | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const previewAnchorRef = useRef<HTMLDivElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const lastStamp = useRef<string>('');
  // theme-pictures §4-F: the AI's chat state, for keeping [이대로 바꾸기] shut until it is done.
  const [boardChat, setBoardChat] = useState<BoardChat | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const emptySince = useRef<number | null>(null);

  const take = useCallback((next: DraftView) => {
    const allIds = SLOT_ORDER.flatMap((slot) => next.draft.slots[slot].options.map((o) => o.id));
    if (seenOptionIds.current === null) {
      seenOptionIds.current = new Set(allIds);
    } else {
      const arrived = allIds.filter((id) => !seenOptionIds.current!.has(id));
      for (const id of arrived) seenOptionIds.current.add(id);
      if (arrived.length > 0) {
        setRecentOptionIds((prev) => new Set([...prev, ...arrived]));
        window.setTimeout(() => {
          setRecentOptionIds((prev) => {
            const copy = new Set(prev);
            for (const id of arrived) copy.delete(id);
            return copy;
          });
        }, 6500);
      }
    }
    setView(next);
    if (next.draft.updatedAt !== lastStamp.current) {
      lastStamp.current = next.draft.updatedAt;
      setRound((n) => n + 1);
    }
  }, []);
  const load = useCallback(() => {
    void boardApi.readChat(draftId).then((chat) => {
      const now = Date.now();
      if (chat.sessionId && !chat.messages.length) emptySince.current ??= now;
      else emptySince.current = null;
      setBoardChat(chat);
      setClock(now);
    }).catch(() => undefined);
    return boardApi.get(draftId).then(take).catch((e: Error) => setError(e.message));
  }, [draftId, take]);
  useEffect(() => { void load().then(() => setConcept((c) => c)); }, [load]);
  useEffect(() => { if (view && !concept) setConcept(view.draft.materials.concept); }, [view, concept]);
  // The AI adds options from its own chat: the board keeps up.
  useEffect(() => {
    if (applied) return undefined;
    const timer = window.setInterval(() => { void load(); }, 3000);
    return () => window.clearInterval(timer);
  }, [load, applied]);
  useEffect(() => {
    void loadMakerChoices().then(({ choices }) => setModels(choices));
  }, []);
  const previewMounted = Boolean(view && SLOT_ORDER.some((slot) => view.draft.slots[slot].options.length > 0));
  useEffect(() => {
    const target = previewAnchorRef.current;
    const root = mainRef.current;
    if (!previewMounted || !target || typeof IntersectionObserver === 'undefined') {
      setPreviewOutOfView(false);
      return undefined;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setPreviewOutOfView(!entry.isIntersecting),
      { root, threshold: 0.15 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [previewMounted]);

  const act = async (run: () => Promise<DraftView>) => {
    setBusy(true);
    setError(null);
    try { take(await run()); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const aiReady = Boolean(view?.draft.model);

  if (applied) {
    const appliedChip = view ? (view.concepts[view.draft.slots.concept.picked ?? ''] ?? Object.values(view.concepts)[0]) : undefined;
    const appliedName = view ? pickLocale(view.draft.name, i18n.language) : '';
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 bg-background px-6 text-foreground" data-naru="board-applied">
        <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Check className="h-6 w-6" />
          </div>
          <div>
            <p className="text-lg font-semibold">{t('themeBoard.appliedTitle')}</p>
            {appliedName && <p className="mt-0.5 text-sm font-medium text-foreground">{appliedName}</p>}
            <p className="mt-1 text-sm text-muted-foreground">{t('themeBoard.appliedBody')}</p>
          </div>
          {appliedChip && (
            <div className="flex items-center gap-2 rounded-full border border-border bg-background/80 px-3 py-1.5">
              {[appliedChip.background, appliedChip.foreground, appliedChip.primary, appliedChip.accent].map((hex, i) => (
                <span key={i} className="h-4 w-4 rounded-full border border-black/15" style={{ background: hex }} />
              ))}
            </div>
          )}
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            <button type="button" onClick={() => navigate('/')} className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90">{t('themeBoard.backToNaruFull')}</button>
            <button
              type="button"
              onClick={() => {
                const packId = applied;
                void boardApi.create({ basedOn: packId, ai: false }).then((reopened) => {
                  setApplied(null);
                  setBusy(false);
                  take(reopened);
                }).catch(() => {
                  setApplied(null);
                  setBusy(false);
                  void load();
                });
              }}
              className="rounded-md border border-border px-4 py-2 text-sm text-foreground hover:bg-accent"
            >
              {t('themeBoard.appliedSummary.keepEditing')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!view) {
    return (
      <div className="flex h-screen items-center justify-center bg-background text-sm text-muted-foreground">
        {error ? <span>{error} <button type="button" className="ml-2 underline" onClick={() => navigate('/')}>{t('themeBoard.backToNaru')}</button></span> : <Loader2 className="h-5 w-5 animate-spin" />}
      </div>
    );
  }
  const { draft, assets } = view;
  const photoFile = draft.materials.photo ? assets[draft.materials.photo]?.file : undefined;
  const filledCount = SLOT_ORDER.filter((slot) => draft.slots[slot].options.length > 0).length;
  const hasAnyContent = filledCount > 0;
  const hasMaterials = Boolean(photoFile || concept.trim() || draft.materials.concept.trim());
  const aiWorking = aiReady && boardAiWorking(boardChat, clock, emptySince.current);
  const picturesRunning = view.pictures?.running ?? 0;
  const applyLocked = aiWorking || picturesRunning > 0;
  const pictureJobs = view.pictures?.jobs ?? [];
  const pictureLabel = view.pictures?.service?.label ?? null;
  const makerName = MAKER_PROVIDERS.find((provider) => provider.id === draft.provider)?.label ?? 'Claude';
  const failedPictures = view.pictures?.failed ?? [];
  const remainingEmptySlots = SLOT_ORDER.length - filledCount;
  const showPhotoNextBanner = !draft.chatSessionId && Boolean(photoFile) && aiReady && remainingEmptySlots > 0;
  const exampleConcepts = t('themeBoard.startGuide.examples', { returnObjects: true }) as string[];

  const retryFailure = async (failureId: string) => {
    setRetryingId(failureId);
    try {
      take(await boardApi.retryPicture(draft.id, failureId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRetryingId(null);
    }
  };

  const uploadBoardPhoto = (file: File | undefined) => {
    if (!file) return;
    void act(async () => boardApi.photo(draft.id, await fileToBase64(file)));
  };

  const startFirstFill = () => {
    void act(async () => {
      const trimmed = concept.trim();
      if (trimmed !== draft.materials.concept) await boardApi.patch(draft.id, { concept: trimmed });
      return boardApi.first(draft.id);
    });
  };

  const triggerRefill = () => {
    void act(async () => {
      const trimmed = concept.trim();
      if (trimmed !== draft.materials.concept) await boardApi.patch(draft.id, { concept: trimmed });
      return boardApi.refill(draft.id);
    });
  };

  const apply = async () => {
    setBusy(true);
    try {
      const { id } = await boardApi.apply(draft.id);
      if (themeTryId()) endThemeTry();
      setApplied(id);
      setUiStyle(id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const Toolbar = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap items-center gap-2">{children}</div>;

  const lang = normalizeLocale(i18n.language);
  const draftName = pickLocale(draft.name, i18n.language);
  const basedOnDisplay = view.basedOnName ? pickLocale(view.basedOnName, i18n.language) : draft.basedOn;
  const startedFromDisplay = draft.startedFrom ? pickLocale(draft.startedFrom.name, i18n.language) : '';
  return (
    <div className="flex h-screen flex-col bg-background text-foreground" data-naru="theme-board" data-draft={draft.id}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <Toolbar>
          <button type="button" onClick={() => navigate('/')} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent"><ArrowLeft className="h-4 w-4" />{t('themeBoard.backToNaru')}</button>
          <span className="h-4 w-px bg-border" />
          <input key={`${draft.id}-${lang}`} defaultValue={draftName} onBlur={(event) => { const next = event.target.value.trim(); if (next && next !== draftName) void act(() => boardApi.patch(draft.id, { name: lang === 'ko' ? { ko: next } : { en: next } })); }}
            aria-label={t('themeBoard.themeNameAria')} className="w-44 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-base font-semibold hover:border-border focus:border-input" />
          <span className="text-xs text-muted-foreground" data-naru="board-origin">{draft.basedOn ? t('themeBoard.origin.editing', { name: basedOnDisplay }) : draft.from ? t('themeBoard.origin.builtinCopy') : draft.startedFrom ? t('themeBoard.origin.startedFrom', { name: startedFromDisplay }) : t('themeBoard.origin.fresh')}</span>
        </Toolbar>
        <Toolbar>
          <button type="button" onClick={() => void act(() => boardApi.undo(draft.id))} disabled={busy || !hasAnyContent} data-naru="board-undo" className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm hover:bg-accent disabled:opacity-50"><Undo2 className="h-4 w-4" />{t('themeBoard.undo')}</button>
          <button type="button" onClick={() => setChatOpen((open) => !open)} className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm hover:bg-accent"><MessageSquare className="h-4 w-4" />{chatOpen ? t('themeBoard.closeChat') : t('themeBoard.openChat')}</button>
          <button type="button" onClick={() => { startThemeTry(draft.id); navigate('/'); }} disabled={!hasAnyContent} data-naru="board-try" title={!hasAnyContent ? t('themeBoard.applyEmpty') : t('themeBoard.tryOnTitle')}
            className="inline-flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"><Shirt className="h-4 w-4" />{t('themeBoard.tryOn')}</button>
          <button type="button" onClick={() => navigate('/')} className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent" title={t('themeBoard.leaveTitle')} data-naru="board-leave">{t('themeBoard.leave')}</button>
          {applyLocked && (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" data-naru="board-working">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              {picturesRunning > 0 ? t('themeBoard.picturesMaking', { count: picturesRunning }) : t('themeBoard.aiMaking')}
            </span>
          )}
          <button type="button" onClick={() => void apply()} disabled={busy || applyLocked || !hasAnyContent} title={applyLocked ? t('themeBoard.applyLocked') : !hasAnyContent ? t('themeBoard.applyEmpty') : undefined} data-naru="board-apply" className="rounded-md bg-primary px-3.5 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50">{t('themeBoard.apply')}</button>
        </Toolbar>
      </header>
      {error && <div className="border-b border-destructive/30 bg-destructive/10 px-4 py-1.5 text-sm text-destructive">{error}</div>}
      <div className="flex min-h-0 flex-1">
        <main ref={mainRef} className="min-w-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {hasAnyContent ? (
            <div ref={previewAnchorRef}>
              <Preview draftId={draft.id} round={round} />
            </div>
          ) : (
            <section className="rounded-xl border border-border bg-card/70 p-5" data-naru="board-start-guide">
              <div className="space-y-1">
                <h2 className="text-lg font-semibold text-foreground">{t('themeBoard.startGuide.title')}</h2>
                <p className="text-sm text-muted-foreground" data-naru={!photoFile && !draft.materials.concept && !draft.basedOn && !draft.from ? 'board-empty-hint' : undefined}>{t('themeBoard.startGuide.subtitle')}</p>
              </div>
              <div className="mt-4">
                <div className="mb-2 text-xs font-medium text-muted-foreground">{t('themeBoard.startGuide.photoGuideTitle')}</div>
                <div className="grid gap-2.5 sm:grid-cols-3">
                  <div className="rounded-lg border border-border/80 bg-background/70 p-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Smile className="h-4 w-4 text-primary" />
                      {t('themeBoard.startGuide.petTitle')}
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground break-keep">{t('themeBoard.startGuide.petBody')}</p>
                  </div>
                  <div className="rounded-lg border border-border/80 bg-background/70 p-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Camera className="h-4 w-4 text-primary" />
                      {t('themeBoard.startGuide.sceneTitle')}
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground break-keep">{t('themeBoard.startGuide.sceneBody')}</p>
                  </div>
                  <div className="rounded-lg border border-border/80 bg-background/70 p-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Wand2 className="h-4 w-4 text-primary" />
                      {t('themeBoard.startGuide.textOnlyTitle')}
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground break-keep">{t('themeBoard.startGuide.textOnlyBody')}</p>
                  </div>
                </div>
                <p className="mt-2.5 text-xs text-muted-foreground">{t('themeBoard.startGuide.photoTip')}</p>
              </div>
            </section>
          )}

          <section className="flex flex-wrap items-stretch gap-3 rounded-xl border border-border bg-card/60 p-3" data-naru="board-materials">
            {hasAnyContent && !photoFile && !draft.materials.concept && !draft.basedOn && !draft.from && (
              <p className="w-full text-sm text-foreground" data-naru="board-empty-hint">{t('themeBoard.emptyHint')}</p>
            )}
            <div className="flex items-center gap-2.5">
              {photoFile ? (
                <>
                  <AssetThumb draftId={draft.id} file={photoFile} className="h-16 w-24 rounded-md border border-border bg-muted" />
                  <div className="flex flex-col gap-1 text-xs">
                    <button type="button" onClick={() => photoInput.current?.click()} className="rounded-md border border-border px-2 py-1 hover:bg-accent">{t('themeBoard.changePhoto')}</button>
                    <button type="button" onClick={() => void act(() => boardApi.photo(draft.id, null))} className="rounded-md px-2 py-1 text-muted-foreground hover:bg-accent">{t('themeBoard.removePhoto')}</button>
                    {pictureLabel && (
                      <label className="flex items-center gap-1.5 px-1 text-muted-foreground" title={t('themeBoard.photoForPicturesHint', { label: pictureLabel })} data-naru="board-photo-for-pictures">
                        <input type="checkbox" className="h-3.5 w-3.5 accent-primary" checked={draft.materials.photoForPictures !== false} disabled={busy}
                          onChange={(event) => { const on = event.target.checked; void act(() => boardApi.patch(draft.id, { photoForPictures: on })); }} />
                        {t('themeBoard.photoForPictures')}
                      </label>
                    )}
                  </div>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => photoInput.current?.click()}
                  onDragOver={(event) => { event.preventDefault(); setDraggingPhoto(true); }}
                  onDragLeave={() => setDraggingPhoto(false)}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDraggingPhoto(false);
                    uploadBoardPhoto(event.dataTransfer.files?.[0]);
                  }}
                  data-naru="board-photo-drop"
                  className={cn(
                    'flex flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed px-3 py-2 text-center transition-colors hover:border-primary/60 hover:bg-accent/40',
                    hasAnyContent ? 'h-16 w-36' : 'h-24 w-48',
                    draggingPhoto ? 'border-primary bg-primary/10' : 'border-border bg-background/50',
                  )}
                >
                  <ImagePlus className="h-5 w-5 text-primary" />
                  <span className="text-xs font-medium text-foreground">{hasAnyContent ? t('themeBoard.addPhoto') : t('themeBoard.startGuide.dropTitle')}</span>
                  {!hasAnyContent && <span className="text-[10px] text-muted-foreground">{t('themeBoard.startGuide.dropHint')}</span>}
                </button>
              )}
              <input ref={photoInput} type="file" accept="image/*,.heic,.heif" className="hidden" onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                uploadBoardPhoto(file);
              }} />
            </div>
            <div className="flex min-w-[240px] flex-1 flex-col gap-1.5">
              <label className="flex flex-1 flex-col gap-1 text-xs text-muted-foreground">
                {t('themeBoard.conceptLabel')}
                <textarea value={concept} onChange={(event) => setConcept(event.target.value)} onBlur={() => { if (concept !== draft.materials.concept) void act(() => boardApi.patch(draft.id, { concept })); }}
                  rows={2} autoFocus={!draft.materials.concept && !draft.materials.photo && !draft.basedOn && !draft.from} data-naru="board-concept" placeholder={t('themeBoard.conceptPlaceholder')} className="resize-none rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground" />
              </label>
              {!hasAnyContent && !concept.trim() && Array.isArray(exampleConcepts) && exampleConcepts.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-muted-foreground">{t('themeBoard.startGuide.examplesLabel')}:</span>
                  {exampleConcepts.map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => {
                        setConcept(sample);
                        void act(() => boardApi.patch(draft.id, { concept: sample }));
                      }}
                      className="rounded-full border border-border bg-background px-2 py-0.5 text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              {t('themeBoard.makerLabel')}
              <select value={draft.model ? `${draft.provider ?? 'claude'}|${draft.model}` : ''} onChange={(event) => { const maker = splitMaker(event.target.value); void act(() => boardApi.patch(draft.id, { model: maker.model, provider: maker.provider })); }} data-naru="board-model"
                className="rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground">
                <option value="">{t('themeBoard.makerNone')}</option>
                {models.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
              {draft.chatSessionId && <span className="text-[11px]">{t('themeBoard.makerSwitchNote')}</span>}
            </label>
            <div className="flex flex-col justify-end gap-1.5">
              {aiReady && !draft.chatSessionId && (
                <button
                  type="button"
                  onClick={startFirstFill}
                  disabled={busy || !hasMaterials}
                  title={!hasMaterials ? t('themeBoard.fillNeedsInput') : undefined}
                  data-naru="board-first"
                  className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50"
                >
                  <Sparkles className="h-4 w-4" />{t('themeBoard.fillWithAi')}
                </button>
              )}
              {(draft.chatSessionId || hasAnyContent) && (
                <button type="button" onClick={triggerRefill} disabled={busy} data-naru="board-refill" className="inline-flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50">
                  <RefreshCw className="h-4 w-4" />{t('themeBoard.refill')}
                </button>
              )}
            </div>
            <p className="w-full text-[11px] text-muted-foreground" data-naru="board-picture-service">
              {pictureLabel
                ? (makerName !== pictureLabel ? t('themeBoard.pictureService.split', { maker: makerName, label: pictureLabel }) : t('themeBoard.pictureService.by', { label: pictureLabel }))
                : t('themeBoard.pictureService.none')}
            </p>
            {failedPictures.filter((f) => !f.slot).length > 0 && (
              <p className="w-full text-[11px] text-destructive" title={failedPictures.map((f) => `${f.name}: ${f.why}`).join('\n')} data-naru="board-pictures-failed">
                {t('themeBoard.picturesFailed', { count: failedPictures.filter((f) => !f.slot).length, names: failedPictures.filter((f) => !f.slot).map((f) => f.name).join(', ') })}
              </p>
            )}
          </section>

          {showPhotoNextBanner && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-primary/70 bg-primary/5 px-4 py-3" data-naru="board-next-ai-banner">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-foreground">{t('themeBoard.nextStep.title')}</div>
                <p className="mt-0.5 text-xs text-muted-foreground break-keep">{t('themeBoard.nextStep.body', { count: remainingEmptySlots })}</p>
              </div>
              <button
                type="button"
                onClick={startFirstFill}
                disabled={busy}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" />
                {t('themeBoard.nextStep.action', { count: remainingEmptySlots })}
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-card/40 px-3 py-2 text-xs" data-naru="board-progress">
            <span className="mr-1 font-medium text-foreground">{t('themeBoard.progressLabel', { filled: filledCount, total: SLOT_ORDER.length })}</span>
            {SLOT_ORDER.map((slot) => {
              const filled = draft.slots[slot].options.length > 0;
              const drawingCount = pictureJobs.filter((job) => job.slot === slot).length;
              return (
                <button
                  key={slot}
                  type="button"
                  onClick={() => document.getElementById(`board-slot-${slot}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                    drawingCount > 0
                      ? 'border-amber-500/50 bg-amber-500/10 font-medium text-amber-700 dark:text-amber-300'
                      : filled
                        ? 'border-primary/30 bg-primary/10 text-primary'
                        : 'border-border bg-background/60 text-muted-foreground hover:border-foreground/30',
                  )}
                >
                  {drawingCount > 0 ? <Loader2 className="h-3 w-3 animate-spin" /> : filled ? <Check className="h-3 w-3" /> : null}
                  {t(`themeBoard.slots.${slot}.title`)}
                  {drawingCount > 0 && <span>({t('themeBoard.progressWorkingChip', { count: drawingCount })})</span>}
                </button>
              );
            })}
          </div>

          {SLOT_ORDER.map((slot) => (
            <SlotRow
              key={slot}
              view={view}
              slot={slot}
              busy={busy}
              aiReady={aiReady}
              aiBuilding={applyLocked}
              slotJobs={pictureJobs.filter((job) => job.slot === slot)}
              slotFailures={failedPictures.filter((failure) => failure.slot === slot)}
              recentOptionIds={recentOptionIds}
              pictureLabel={pictureLabel}
              retryingId={retryingId}
              onPick={(s, option) => void act(() => boardApi.pick(draft.id, s, option))}
              onPin={(s, pinned) => void act(() => boardApi.pin(draft.id, s, pinned))}
              onMore={(s) => { setChatOpen(true); void act(() => boardApi.more(draft.id, s)); }}
              onAsk={(s, text) => { setChatOpen(true); void act(() => boardApi.ask(draft.id, s, text)); }}
              onVariant={(index) => void act(() => boardApi.variant(draft.id, index))}
              onZoom={setLightbox}
              onRetryFailure={(failureId) => void retryFailure(failureId)}
              run={(call) => void act(call)}
            />
          ))}

          <BoardFonts view={view} busy={busy} showSpecimen={hasAnyContent} onFont={async (role, id) => { await act(() => boardApi.patch(draft.id, { fonts: { [role]: id } })); }} />
          <p className="pb-6 text-xs text-muted-foreground">{t('themeBoard.footerNote')}</p>
        </main>
        {chatOpen && <SideChat draftId={draft.id} aiReady={aiReady} onClose={() => setChatOpen(false)} onSent={() => void load()} />}
      </div>
      <FloatingPipPreview
        draftId={draft.id}
        round={round}
        visible={hasAnyContent && previewOutOfView}
        chatOpen={chatOpen}
        onScrollTop={() => mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}
      />
      <AssetLightboxModal
        draftId={draft.id}
        target={lightbox}
        onClose={() => setLightbox(null)}
        onPick={(s, option) => void act(() => boardApi.pick(draft.id, s, option))}
      />
    </div>
  );
}

export default ThemeBoardRoute;

export const useDraftList = () => {
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const reload = useCallback(() => boardApi.list().then((body) => setDrafts(body.drafts)).catch(() => setDrafts([])), []);
  useEffect(() => { void reload(); }, [reload]);
  return useMemo(() => ({ drafts, reload }), [drafts, reload]);
};
