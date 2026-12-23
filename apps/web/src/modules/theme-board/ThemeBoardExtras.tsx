import { ArrowUp, Check, Eye, Moon, Sun, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { assetUrl } from '@/modules/theme-board/themeBoardApi';
import type { ConceptChip, DraftOption, DraftView, SlotName } from '@/modules/theme-board/themeBoardApi';

const PIP_W = 280;
const PIP_H = 175;
const PREVIEW_W = 1440;
const PREVIEW_H = 900;

export function useDraftAssetUrl(draftId: string, file: string | undefined) {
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

/**
 * Floating mini live preview (Option B1): automatically appears in the bottom-right
 * when the main top preview scrolls out of view, letting users watch characters, icons,
 * wording and fonts update live without scrolling back up.
 */
export function FloatingPipPreview({
  draftId,
  round,
  visible,
  chatOpen,
  onScrollTop,
}: {
  draftId: string;
  round: number;
  visible: boolean;
  chatOpen: boolean;
  onScrollTop: () => void;
}) {
  const { t } = useTranslation('settings');
  const [collapsed, setCollapsed] = useState(false);
  const [dark, setDark] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  const paint = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.documentElement) return;
    doc.documentElement.classList.toggle('dark', dark);
    frame.current?.contentWindow?.postMessage({ type: 'naru-theme-draft-refresh' }, window.location.origin);
  }, [dark]);

  useEffect(() => {
    if (visible && !collapsed) paint();
  }, [visible, collapsed, paint, round]);

  if (!visible) return null;

  const rightOffset = chatOpen ? 'right-[380px]' : 'right-5';

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        data-naru="board-pip-expand"
        className={`fixed bottom-5 ${rightOffset} z-40 inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-card/95 px-3.5 py-2 text-xs font-medium text-foreground shadow-lg backdrop-blur transition-colors hover:bg-accent`}
      >
        <Eye className="h-3.5 w-3.5 text-primary" />
        {t('themeBoard.pip.expand')}
      </button>
    );
  }

  const scale = PIP_W / PREVIEW_W;
  const src = `/?naruThemeDraft=${draftId}`;

  return (
    <div
      data-naru="board-pip-preview"
      className={`fixed bottom-5 ${rightOffset} z-40 overflow-hidden rounded-xl border-2 border-primary/80 bg-card shadow-2xl`}
      style={{ width: PIP_W }}
    >
      <div className="flex items-center justify-between gap-1 bg-primary px-2.5 py-1.5 text-[11px] font-medium text-primary-foreground">
        <span className="truncate">{t('themeBoard.pip.title')}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            title={dark ? t('themeBoard.preview.day') : t('themeBoard.preview.night')}
            className="rounded p-0.5 hover:bg-white/15"
            data-naru="board-pip-theme"
          >
            {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onScrollTop}
            title={t('themeBoard.pip.scrollTop')}
            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] hover:bg-white/15"
            data-naru="board-pip-top"
          >
            <ArrowUp className="h-3 w-3" />
            {t('themeBoard.pip.scrollTop')}
          </button>
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            title={t('themeBoard.pip.collapse')}
            aria-label={t('themeBoard.pip.collapse')}
            className="rounded p-0.5 hover:bg-white/15"
            data-naru="board-pip-collapse"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <div className="relative overflow-hidden bg-muted" style={{ width: PIP_W, height: PIP_H }}>
        <iframe
          ref={frame}
          src={src}
          title={t('themeBoard.preview.iframeTitle')}
          onLoad={paint}
          className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
          style={{ width: PREVIEW_W, height: PREVIEW_H, transform: `scale(${scale})` }}
        />
      </div>
    </div>
  );
}

export type LightboxTarget = {
  slot: SlotName;
  option: DraftOption;
  file?: string;
  staticUrl?: string;
  picked: boolean;
  tint?: string;
};

/** Full-resolution lightbox preview for any picture option card (Option D1). */
export function AssetLightboxModal({
  draftId,
  target,
  onClose,
  onPick,
}: {
  draftId: string;
  target: LightboxTarget | null;
  onClose: () => void;
  onPick: (slot: SlotName, optionId: string) => void;
}) {
  const { t } = useTranslation('settings');
  const assetSrc = useDraftAssetUrl(draftId, target?.file);
  const src = assetSrc ?? target?.staticUrl ?? null;

  useEffect(() => {
    if (!target) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  if (!target) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6 backdrop-blur-xs"
      onClick={onClose}
      data-naru="board-lightbox"
      role="dialog"
      aria-modal="true"
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className="flex min-h-[260px] flex-1 items-center justify-center overflow-hidden bg-muted/60 p-4"
          style={target.tint ? { background: target.tint } : undefined}
        >
          {src ? (
            <img src={src} alt={target.option.name} className="max-h-[65vh] max-w-full rounded-lg object-contain shadow-sm" />
          ) : (
            <div className="h-48 w-72 animate-pulse rounded-lg bg-muted" />
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3.5">
          <div className="min-w-0">
            <div className="text-base font-semibold text-foreground">{target.option.name}</div>
            {target.option.line && <p className="mt-0.5 text-xs text-muted-foreground">{target.option.line}</p>}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-accent"
            >
              {t('themeBoard.lightbox.close')}
            </button>
            <button
              type="button"
              disabled={target.picked}
              onClick={() => {
                onPick(target.slot, target.option.id);
                onClose();
              }}
              data-naru="board-lightbox-pick"
              className="inline-flex items-center gap-1 rounded-md bg-primary px-3.5 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-60"
            >
              {target.picked && <Check className="h-4 w-4" />}
              {target.picked ? t('themeBoard.lightbox.picked') : t('themeBoard.lightbox.pick')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Real-world light/dark Dock & 32px/16px preview strip for the picked app icon (Option D1). */
export function IconDockPreview({
  view,
  option,
  chip,
}: {
  view: DraftView;
  option: DraftOption | undefined;
  chip: ConceptChip | undefined;
}) {
  const { t } = useTranslation('settings');
  const { draft, assets } = view;
  const value = (option?.value ?? {}) as Record<string, unknown>;

  let markFile: string | undefined;
  let isMono = false;
  if (value.mark === 'character') {
    const charOpt = draft.slots.character.options.find((o) => o.id === draft.slots.character.picked)?.value as { kind?: string; assetId?: string } | undefined;
    if (charOpt?.kind === 'asset' && charOpt.assetId) {
      markFile = assets[charOpt.assetId]?.small ?? assets[charOpt.assetId]?.file;
    }
  } else if (value.mark === 'asset' && typeof value.assetId === 'string') {
    const note = assets[value.assetId] as (typeof assets)[string] & { mono?: boolean } | undefined;
    markFile = note?.mono ? note.file : (note?.small ?? note?.file);
    isMono = Boolean(note?.mono);
  }
  const markUrl = useDraftAssetUrl(draft.id, markFile);

  if (!option) return null;

  const tile = value.tile === 'primary'
    ? chip?.primary
    : typeof value.tile === 'string' && value.tile.startsWith('#')
      ? value.tile
      : chip?.background ?? '#f4f0e7';
  const monoInk = value.tile === 'primary' ? '#ffffff' : (chip?.foreground ?? '#1f1d1a');

  const renderTile = (size: number, radius: string) => {
    if (value.mark === 'current') {
      return <img src="/logo-128.png" alt="" style={{ width: size, height: size, borderRadius: radius }} className="shadow-sm" />;
    }
    const innerSize = Math.round(size * 0.74);
    return (
      <div
        className="flex items-center justify-center shadow-sm"
        style={{ width: size, height: size, borderRadius: radius, background: tile }}
      >
        {markUrl ? (
          isMono ? (
            <span
              className="block"
              style={{
                width: innerSize,
                height: innerSize,
                background: monoInk,
                WebkitMask: `url("${markUrl}") center / contain no-repeat`,
                mask: `url("${markUrl}") center / contain no-repeat`,
              }}
            />
          ) : (
            <img src={markUrl} alt="" style={{ width: innerSize, height: innerSize }} className="object-contain" />
          )
        ) : (
          <span
            className="naru-brand-mark block"
            style={{ width: innerSize, height: Math.round(innerSize * 0.85), background: chip?.foreground ?? '#1f1d1a' }}
          />
        )}
      </div>
    );
  };

  return (
    <div className="mt-2.5 rounded-lg border border-border bg-background/70 p-2.5" data-naru="board-icon-dock-preview">
      <div className="mb-2 text-[11px] font-medium text-muted-foreground">{t('themeBoard.iconDock.title')}</div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-center">
        <div
          className="flex items-center justify-between gap-2 rounded-lg border border-black/10 px-3 py-2"
          style={{ background: 'linear-gradient(135deg, #e7eef6, #f5e9dc)' }}
        >
          <span className="text-[11px] font-medium text-[#33302b]">{t('themeBoard.iconDock.light')}</span>
          <div className="flex items-center gap-1.5 rounded-xl bg-white/55 px-2 py-1 backdrop-blur-sm">
            <span className="h-8 w-8 rounded-lg bg-[#9aa4b2]/45" />
            {renderTile(34, '8px')}
            <span className="h-8 w-8 rounded-lg bg-[#9aa4b2]/45" />
          </div>
        </div>
        <div
          className="flex items-center justify-between gap-2 rounded-lg px-3 py-2"
          style={{ background: 'linear-gradient(135deg, #1b2230, #2b2334)' }}
        >
          <span className="text-[11px] font-medium text-[#e9eef7]">{t('themeBoard.iconDock.dark')}</span>
          <div className="flex items-center gap-1.5 rounded-xl bg-white/15 px-2 py-1 backdrop-blur-sm">
            <span className="h-8 w-8 rounded-lg bg-white/20" />
            {renderTile(34, '8px')}
            <span className="h-8 w-8 rounded-lg bg-white/20" />
          </div>
        </div>
        <div className="flex items-end justify-center gap-3 px-2">
          <div className="flex flex-col items-center gap-1 text-[10px] text-muted-foreground">
            {renderTile(32, '7px')}
            <span>{t('themeBoard.iconDock.size32')}</span>
          </div>
          <div className="flex flex-col items-center gap-1 text-[10px] text-muted-foreground">
            {renderTile(16, '4px')}
            <span>{t('themeBoard.iconDock.size16')}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
