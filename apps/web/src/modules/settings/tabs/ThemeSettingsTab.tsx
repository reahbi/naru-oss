import { Check, History, Loader2, Pencil, Sparkles, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { FontPicker, assetUrl, boardApi, loadMakerChoices, splitMaker, useDraftList } from '@/modules/theme-board';

import { useThemeArt, useThemeRunner, useUiStyle } from '@/shared/context/UiStyleContext';
import {
  CHAT_BACKDROPS,
  UI_STYLES,
  fetchPackArtUrl,
  fetchPackListing,
  isBuiltinUiStyle,
  loadRunnerAssetUrl,
  readThemeHistory,
  readTokenRunnerEnabled,
  readTokenRunnerVariant,
  undoUiStyle,
  writeChatBackdrop,
  writeTokenRunnerEnabled,
  writeTokenRunnerVariant,
} from '@/shared/uiStyle';
import type { ChatBackdrop } from '@/shared/uiStyle';
import { useChatBackdrop } from '@/shared/ui';
import SettingsRow from '@/modules/settings/SettingsRow';
import { FONT_ROLES, FONT_ROLE_KEYS, fetchFontStatus, installCatalogFont, loadCatalogFont, readFontPick, writeFontPick } from '@/shared/fontChoice';
import type { FontPick } from '@/shared/fontChoice';
import { findFont } from '@shared/fontCatalog';
import type { FontRole } from '@shared/fontCatalog';
import { pickLocale } from '@shared/locales';
import type { PackListing, PackPreview, PackSummary, ThemeHistoryEntry, UiStyle } from '@/shared/uiStyle';
import { subscribeToUserPreferences } from '@/shared/userSettings';
import { cn } from '@/shared/utils';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsSection from '@/modules/settings/SettingsSection';
import { BUILTIN_THEMES } from '@shared/builtinThemes';
import type { Scenes } from '@shared/themeSlots';

/**
 * naru (docs/specs/theming.md §3.1, P1): Settings › 화면·입력 › 테마.
 *
 * The look the app wears, chosen by pressing a small picture of it: the built-in
 * looks and the theme packs (made on the hub, copied to every computer). Pressing
 * one puts it on at once; the look left behind goes into 바꾼 기록, and the top of
 * that list is one press away (되돌리기). The theme board that makes new packs from
 * a photo or a few words comes in P3 and starts from here.
 */

type Card = {
  id: UiStyle;
  name: string;
  preview: PackPreview;
  scenes: Scenes;
  note: string;
  swatch?: string[];
  hasLandscape?: boolean;
  landscapeMode?: 'mask' | 'photo';
  hasCharacter?: boolean;
  characterMode?: 'mask' | 'colour';
  deletable?: boolean;
};

function usePackArtUrl(packId: string, slot: 'landscape' | 'character' | 'characterSmall', enabled: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled || isBuiltinUiStyle(packId)) {
      setUrl(null);
      return undefined;
    }
    let alive = true;
    let made: string | null = null;
    void fetchPackArtUrl(packId, slot).then((next) => {
      if (!alive) {
        if (next) URL.revokeObjectURL(next);
        return;
      }
      made = next;
      setUrl(next);
    });
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [packId, slot, enabled]);
  return url;
}

function DraftPhotoThumb({ draftId, file }: { draftId: string; file?: string | null }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) { setUrl(null); return undefined; }
    let alive = true;
    let made: string | null = null;
    void assetUrl(draftId, file).then((next) => {
      if (!alive) { if (next) URL.revokeObjectURL(next); return; }
      made = next;
      setUrl(next);
    });
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [draftId, file]);
  if (!url) return null;
  return <img src={url} alt="" className="h-9 w-12 shrink-0 rounded-md border border-border object-cover" />;
}

/** A real-art card preview (landscape + character badge + swatch dots) with abstract miniature fallback. */
function ThemePicture({ card }: { card: Card }) {
  const p = card.preview;
  const isSumuk = card.id === 'sumuk';
  const packLandUrl = usePackArtUrl(card.id, 'landscape', Boolean(card.hasLandscape));
  const packCharUrl = usePackArtUrl(card.id, 'characterSmall', Boolean(card.hasCharacter));
  const landUrl = isSumuk ? '/brand-landscape.webp' : packLandUrl;
  const charUrl = isSumuk ? '/brand-mark.png' : packCharUrl;
  const landIsMask = isSumuk || card.landscapeMode === 'mask';
  const charIsMask = isSumuk || card.characterMode === 'mask';
  const swatches = card.swatch?.length ? card.swatch : [p.background, p.primary, p.river];

  if (landUrl || charUrl) {
    return (
      <div aria-hidden className="relative flex h-[92px] items-end justify-end overflow-hidden rounded-md border" style={{ background: p.background, borderColor: p.border }}>
        {landUrl && (
          landIsMask ? (
            <span
              className="pointer-events-none absolute inset-0"
              style={{
                background: p.foreground,
                opacity: 0.72,
                WebkitMask: `url("${landUrl}") right bottom / contain no-repeat`,
                mask: `url("${landUrl}") right bottom / contain no-repeat`,
              }}
            />
          ) : (
            <img src={landUrl} alt="" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-cover" />
          )
        )}
        <div className="absolute left-1.5 top-1.5 z-10 flex items-center gap-1 rounded-full bg-background/80 px-1.5 py-1 shadow-sm backdrop-blur-sm">
          {swatches.slice(0, 3).map((hex, i) => (
            <span key={i} className="h-2.5 w-2.5 rounded-full border border-black/15" style={{ background: hex }} />
          ))}
        </div>
        {charUrl && (
          <div className="relative z-10 m-1.5 flex h-9 w-9 items-center justify-center overflow-hidden rounded-lg border border-border/80 shadow-sm" style={{ background: p.card }}>
            {charIsMask ? (
              <span
                className="block h-6 w-7"
                style={{
                  background: p.foreground,
                  WebkitMask: `url("${charUrl}") center / contain no-repeat`,
                  mask: `url("${charUrl}") center / contain no-repeat`,
                }}
              />
            ) : (
              <img src={charUrl} alt="" draggable={false} className="h-full w-full object-contain p-0.5" />
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div aria-hidden className="relative flex h-[92px] overflow-hidden rounded-md border" style={{ background: p.background, borderColor: p.border }}>
      <div className="flex w-[30%] flex-col gap-1.5 border-r p-2" style={{ background: p.card, borderColor: p.border }}>
        <span className="h-1.5 w-8 rounded-full" style={{ background: p.foreground }} />
        <span className="h-1 w-10 rounded-full opacity-60" style={{ background: p.muted }} />
        <span className="h-1 w-7 rounded-full opacity-60" style={{ background: p.muted }} />
        <span className="h-1 w-9 rounded-full opacity-60" style={{ background: p.muted }} />
      </div>
      <div className="relative flex-1 p-2.5">
        {card.scenes.flowMap === 'river' && <span className="absolute bottom-0 left-2 top-0 w-[3px] rounded-full opacity-70" style={{ background: p.river }} />}
        <div className={cn('flex flex-col gap-1.5', card.scenes.flowMap === 'river' && 'pl-3')}>
          <span className="h-2 w-16 rounded-full" style={{ background: p.foreground }} />
          <span className="h-1 w-20 rounded-full opacity-70" style={{ background: p.muted }} />
          <span className="h-1 w-14 rounded-full opacity-70" style={{ background: p.muted }} />
          <span className={cn('mt-1 h-3.5 w-12', card.scenes.tabs === 'stroke' ? 'rounded-[2px]' : 'rounded-full')} style={{ background: p.primary }} />
        </div>
        {card.scenes.firstScreen === 'landscape' && (
          <svg viewBox="0 0 60 26" className="absolute bottom-0 right-0 h-[30px] w-[70px]" fill={p.foreground} opacity={0.22}>
            <path d="M0 26 L14 8 L22 16 L33 2 L46 17 L52 12 L60 20 L60 26 Z" />
          </svg>
        )}
      </div>
    </div>
  );
}

function ThemeCardButton({
  card,
  current,
  confirmDelete,
  deleting,
  onPick,
  onEdit,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  card: Card;
  current: boolean;
  confirmDelete?: boolean;
  deleting?: boolean;
  onPick: (id: UiStyle) => void;
  onEdit?: () => void;
  onRequestDelete?: () => void;
  onConfirmDelete?: () => void;
  onCancelDelete?: () => void;
}) {
  const { t } = useTranslation('settings');
  const button = (
    <button
      type="button"
      onClick={() => onPick(card.id)}
      aria-pressed={current}
      data-naru="theme-card"
      data-theme-id={card.id}
      className={cn(
        'group flex flex-col gap-2 rounded-lg border p-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        current ? 'border-primary bg-accent/40' : 'border-border hover:border-foreground/30 hover:bg-accent/30',
      )}
    >
      <ThemePicture card={card} />
      <span className="flex items-center justify-between gap-2 px-0.5">
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-foreground">{card.name}</span>
          <span className="block truncate text-xs text-muted-foreground">{card.note}</span>
        </span>
        {current && <Check className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden />}
      </span>
    </button>
  );
  if (!onEdit && !card.deletable) return button;
  return (
    <div className="flex flex-col gap-1">
      {button}
      <div className="flex flex-wrap items-center gap-1.5 px-0.5">
        {onEdit && (
          <button type="button" onClick={onEdit} data-naru="theme-edit" className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
            <Pencil className="h-3 w-3" aria-hidden />{t('themeSettings.edit')}
          </button>
        )}
        {card.deletable && (
          confirmDelete ? (
            <>
              <button
                type="button"
                disabled={deleting}
                onClick={onConfirmDelete}
                data-naru="theme-delete-confirm"
                className="inline-flex items-center gap-1 rounded-md bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-destructive hover:bg-destructive/20 disabled:opacity-50"
              >
                {deleting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" aria-hidden />}
                {t('themeSettings.deleteConfirm')}
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={onCancelDelete}
                className="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent"
              >
                {t('themeSettings.deleteCancel')}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onRequestDelete}
              data-naru="theme-delete"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="h-3 w-3" aria-hidden />{t('themeSettings.delete')}
            </button>
          )
        )}
      </div>
    </div>
  );
}

/**
 * Start a new theme (§3.1, §3.5; 2026-12-02 the user: just a button and a line here,
 * the photo and the words go in on the board). The board opens empty, with the
 * default AI ready but not started, so nothing runs before there is something to go on.
 */
function NewThemeCard() {
  const { t } = useTranslation('settings');
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const { defaultValue } = await loadMakerChoices();
      const maker = splitMaker(defaultValue ?? '');
      // Fresh board starts empty without pre-populating Sumuk or the previous theme.
      const view = await boardApi.create({ model: maker.model, provider: maker.provider, ai: false });
      navigate(`/theme-board/${view.draft.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div data-naru="theme-new">
    {/* 2026-12-02: the banner reads "당신의 가장 소중한 것으로 꾸며 보세요" ("decorate it with what you treasure most") — option C, without its picture (the tab stays simple). */}
    <SettingsCard className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 px-5 py-5">
      <div className="min-w-[220px] flex-1">
        <p className="font-brush text-2xl leading-snug text-foreground">{t('themeSettings.newBannerTitleLine1')}<br />{t('themeSettings.newBannerTitleLine2')}</p>
        <p className="mt-2 text-sm text-muted-foreground">{t('themeSettings.newBannerBody')}</p>
      </div>
      <button type="button" onClick={() => void start()} disabled={busy} data-naru="theme-new-start"
        className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}{t('themeSettings.newButton')}
      </button>
      {error && <p className="w-full text-xs text-destructive">{error}</p>}
    </SettingsCard>
    </div>
  );
}

/**
 * Settings › 테마 › 글씨체 (2026-12-01): body, heading and brush fonts over the theme's.
 * Picking a font this computer does not have downloads it first (size shown), then
 * puts it on; every computer downloads it itself when it first needs it.
 */
function FontRows() {
  const { t } = useTranslation('settings');
  const [pick, setPick] = useState<FontPick>(readFontPick);
  const [installed, setInstalled] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<FontRole | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void fetchFontStatus().then(setInstalled); }, []);
  useEffect(() => subscribeToUserPreferences(() => setPick(readFontPick())), []);
  // The picker's own samples are drawn in the picked font once it is in the page.
  useEffect(() => { for (const id of Object.values(pick)) if (id) void loadCatalogFont(id); }, [pick]);

  const choose = async (role: FontRole, id: string) => {
    setError(null);
    const next: FontPick = { ...pick };
    if (!id) delete next[role]; else next[role] = id;
    if (id && !installed[id]) {
      setBusy(role);
      try {
        await installCatalogFont(id);
        setInstalled((current) => ({ ...current, [id]: true }));
      } catch (e) {
        setError(t('themeSettings.fontDownloadError', { message: (e as Error).message }));
        setBusy(null);
        return;
      }
      setBusy(null);
    }
    setPick(next);
    writeFontPick(next);
  };

  return (
    <>
      {FONT_ROLES.map((role) => {
        const current = pick[role] ? findFont(pick[role]) : null;
        return (
          <SettingsRow key={role} label={t(FONT_ROLE_KEYS[role].labelKey)} description={t(FONT_ROLE_KEYS[role].whereKey)}>
            <div className="flex w-full flex-col items-stretch gap-1.5 sm:w-64" data-naru="font-pick" data-role={role}>
              <FontPicker role={role} value={pick[role] ?? ''} installed={installed} disabled={busy === role}
                defaultLabel={busy === role ? t('themeSettings.fontLoading') : t('themeSettings.fontFollowTheme')} onChoose={(id) => void choose(role, id)} />
              {current && <span className="truncate text-[11px] text-muted-foreground" data-naru="font-sample">{t('themeSettings.fontOverrideHint')}</span>}
            </div>
          </SettingsRow>
        );
      })}
      {error && <p className="px-4 py-2 text-xs text-destructive">{error}</p>}
      <p className="px-4 py-2.5 text-xs text-muted-foreground">{t('themeSettings.fontLicenseNote')}</p>
    </>
  );
}

/** The theme's picture behind the chat, faint — off unless chosen (2026-12-01). */
function ChatBackdropRow() {
  const { t } = useTranslation('settings');
  const value = useChatBackdrop();
  const { landscape, chat } = useThemeArt();
  const label = (choice: ChatBackdrop) => t(`themeSettings.chatBackdrop.${choice}`, { defaultValue: { off: 'Off', faint: 'Very faint', soft: 'Faint' }[choice] });
  return (
    <SettingsRow
      label={t('themeSettings.chatBackdrop.label', { defaultValue: 'Chat background' })}
      description={chat === 'own'
        ? t('themeSettings.chatBackdrop.own', { defaultValue: "Lays the theme's own chat picture blurred and faint behind the chat. Turn it off if text gets harder to read." })
        : chat === 'none'
          ? t('themeSettings.chatBackdrop.none', { defaultValue: 'This theme leaves the chat background empty.' })
          : landscape
            ? t('themeSettings.chatBackdrop.description', { defaultValue: "Lays the theme's first-screen picture faintly behind the chat. Turn it off if text gets harder to read." })
            : t('themeSettings.chatBackdrop.noPicture', { defaultValue: 'This theme has no first-screen picture, so there is nothing to lay behind the chat.' })}
    >
      <select
        value={value}
        onChange={(event) => writeChatBackdrop(event.target.value as ChatBackdrop)}
        aria-label={t('themeSettings.chatBackdrop.label', { defaultValue: 'Chat background' })}
        data-naru="chat-backdrop-setting"
        className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-36"
      >
        {CHAT_BACKDROPS.map((choice) => <option key={choice} value={choice}>{label(choice)}</option>)}
      </select>
    </SettingsRow>
  );
}

/** naru (token-runner): toggle the animated token-velocity runner and pick its style with live thumbnails. */
function TokenRunnerRow() {
  const { t, i18n } = useTranslation('settings');
  const activeRunner = useThemeRunner();
  const themeId = activeRunner?.id ?? null;
  const [enabled, setEnabled] = useState(readTokenRunnerEnabled);
  const [pickedVariant, setPickedVariant] = useState<string | null>(() => (
    themeId ? readTokenRunnerVariant(themeId) : null
  ));
  const [thumbs, setThumbs] = useState<Record<string, string>>({});

  useEffect(() => subscribeToUserPreferences(() => {
    setEnabled(readTokenRunnerEnabled());
    if (themeId) setPickedVariant(readTokenRunnerVariant(themeId));
  }), [themeId]);

  useEffect(() => {
    setPickedVariant(themeId ? readTokenRunnerVariant(themeId) : null);
  }, [themeId]);

  // One array for as long as the theme's own list is the same: a fresh `[]` on every render
  // re-ran the effect below, which set state, which rendered again — without end on a theme
  // that has no runner.
  const runnerVariants = activeRunner?.runner.variants;
  const variants = useMemo(() => runnerVariants ?? [], [runnerVariants]);
  useEffect(() => {
    if (!themeId || variants.length === 0) {
      setThumbs((current) => (Object.keys(current).length > 0 ? {} : current));
      return undefined;
    }
    let cancelled = false;
    void Promise.all(
      variants.map(async (v) => {
        const file = v.idle?.file ?? v.run.file;
        const url = await loadRunnerAssetUrl(themeId, file);
        return [v.id, url] as const;
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, string> = {};
      for (const [id, url] of entries) if (url) next[id] = url;
      setThumbs(next);
    });
    return () => { cancelled = true; };
  }, [themeId, variants]);

  const activeId = (pickedVariant && variants.some((v) => v.id === pickedVariant))
    ? pickedVariant
    : (activeRunner?.runner.defaultVariant ?? variants[0]?.id ?? null);

  return (
    <div className="px-4 py-3.5" data-naru="token-runner-setting">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">
            {t('themeSettings.tokenRunner.label', { defaultValue: 'Token speed runner' })}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {variants.length > 0
              ? t('themeSettings.tokenRunner.descriptionWithTheme', { defaultValue: 'Shows the theme character running faster as tokens burn. Click the character in chat to switch styles too.' })
              : t('themeSettings.tokenRunner.description', { defaultValue: 'Shows live token burn speed above the chat box while AI is working.' })}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          data-naru="token-runner-toggle"
          onClick={() => writeTokenRunnerEnabled(!enabled)}
          className={cn(
            'relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            enabled ? 'bg-primary' : 'bg-muted',
          )}
        >
          <span
            aria-hidden
            className={cn(
              'pointer-events-none inline-block h-5 w-5 rounded-full bg-background shadow-sm transition-transform',
              enabled ? 'translate-x-5' : 'translate-x-0',
            )}
          />
        </button>
      </div>

      {enabled && themeId && variants.length > 1 && (
        <div className="mt-3 grid grid-cols-3 gap-2" data-naru="token-runner-variants">
          {variants.map((variant) => {
            const selected = variant.id === activeId;
            const thumbUrl = thumbs[variant.id];
            const frames = variant.idle ? 1 : variant.run.frames;
            const h = 44;
            const w = Math.round(h * (
              variant.idle
                ? variant.idle.frameWidth / variant.idle.frameHeight
                : variant.run.frameWidth / variant.run.frameHeight
            ));
            const isInkMask = Boolean(variant.inkMask);
            return (
              <button
                key={variant.id}
                type="button"
                aria-pressed={selected}
                onClick={() => writeTokenRunnerVariant(themeId, variant.id)}
                className={cn(
                  'flex flex-col items-center gap-1.5 rounded-xl border px-2 py-2.5 text-xs font-medium transition-colors',
                  selected
                    ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary/20'
                    : 'border-border bg-background/60 text-muted-foreground hover:border-foreground/30 hover:text-foreground',
                )}
              >
                {thumbUrl && (
                  <div
                    aria-hidden
                    className={isInkMask ? 'bg-foreground' : 'bg-no-repeat'}
                    style={isInkMask ? {
                      width: `${w}px`,
                      height: `${h}px`,
                      WebkitMaskImage: `url("${thumbUrl}")`,
                      maskImage: `url("${thumbUrl}")`,
                      WebkitMaskSize: `${frames * w}px ${h}px`,
                      maskSize: `${frames * w}px ${h}px`,
                      WebkitMaskPosition: '0px 0px',
                      maskPosition: '0px 0px',
                      WebkitMaskRepeat: 'no-repeat',
                      maskRepeat: 'no-repeat',
                    } : {
                      width: `${w}px`,
                      height: `${h}px`,
                      backgroundImage: `url("${thumbUrl}")`,
                      backgroundSize: `${frames * w}px ${h}px`,
                      backgroundPosition: '0px 0px',
                      imageRendering: variant.pixelated ? 'pixelated' : 'auto',
                    }}
                  />
                )}
                <span className="truncate">{pickLocale(variant.label, i18n.language)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function ThemeSettingsTab() {
  const { t, i18n } = useTranslation('settings');
  const navigate = useNavigate();
  const { drafts, reload: reloadDrafts } = useDraftList();
  const editPack = async (id: string) => {
    // A built-in look opens as a copy ("내 수묵"); an open copy of it is reopened rather than made twice.
    const existing = drafts.find((draft) => draft.packId === id || (isBuiltinUiStyle(id) && draft.from === id));
    if (existing) { navigate(`/theme-board/${existing.id}`); return; }
    const view = await boardApi.create({ basedOn: id });
    navigate(`/theme-board/${view.draft.id}`);
  };
  const { uiStyle, setUiStyle } = useUiStyle();
  const [listing, setListing] = useState<PackListing>({ packs: [], problems: [] });
  const [history, setHistory] = useState<ThemeHistoryEntry[]>(readThemeHistory);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const reloadListing = () => void fetchPackListing().then((next) => setListing(next));
  useEffect(() => {
    let cancelled = false;
    void fetchPackListing().then((next) => { if (!cancelled) setListing(next); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => subscribeToUserPreferences(() => setHistory(readThemeHistory())), []);

  const handleDeletePack = async (id: string) => {
    setDeletingId(id);
    setDeleteError(null);
    try {
      const res = await boardApi.deletePack(id);
      setConfirmDeleteId(null);
      if (res.switchedTo) setUiStyle(res.switchedTo);
      reloadListing();
      reloadDrafts();
    } catch (error) {
      setDeleteError((error as Error).message);
    } finally {
      setDeletingId(null);
    }
  };

  const builtinName = (id: string) => t(`appearanceSettings.uiStyle.options.${id}`, { defaultValue: { warm: 'Warm', classic: 'Plain', sumuk: 'Ink wash' }[id] ?? id });
  const baseNote = (pack: PackSummary) => t('themeSettings.basedOn', { name: builtinName(pack.base), defaultValue: 'On {{name}}' });

  const builtinCards: Card[] = useMemo(() => ['sumuk', 'classic'].filter((id) => UI_STYLES.includes(id as never)).map((id) => {
    const theme = BUILTIN_THEMES[id as keyof typeof BUILTIN_THEMES];
    return {
      id,
      name: builtinName(id),
      preview: theme.preview,
      scenes: theme.scenes,
      note: t(`themeSettings.builtinNote.${id}`, { defaultValue: { sumuk: 'Hanji, ink and the river map', warm: 'Warm paper and terracotta', classic: 'Stock CloudCLI' }[id] }),
      ...(id === 'sumuk' ? { hasLandscape: true, landscapeMode: 'mask' as const, hasCharacter: true, characterMode: 'mask' as const } : {}),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [i18n.language]);
  const shippedNotes: Record<string, string> = {
    'kitty-coding': 'Pastel tones and coding kitty',
    'deep-sea': 'Deep night sea and clear blue',
  };
  const toCard = (pack: PackSummary): Card => ({
    id: pack.id,
    name: pickLocale(pack.name, i18n.language),
    preview: pack.preview as PackPreview,
    scenes: pack.scenes ?? BUILTIN_THEMES[pack.base].scenes,
    note: pack.shipped && shippedNotes[pack.id]
      ? t(`themeSettings.shippedNote.${pack.id}`, { defaultValue: shippedNotes[pack.id] })
      : baseNote(pack),
    swatch: pack.swatch,
    hasLandscape: pack.hasLandscape,
    landscapeMode: pack.landscapeMode,
    hasCharacter: pack.hasCharacter,
    characterMode: pack.characterMode,
    deletable: !pack.shipped,
  });
  const shippedCards = listing.packs.filter((pack) => pack.preview && pack.shipped).map(toCard);
  const packCards = listing.packs.filter((pack) => pack.preview && !pack.shipped).map(toCard);
  const CURATED_ORDER = ['sumuk', 'kitty-coding', 'classic', 'deep-sea'];
  const featuredCards = [...builtinCards, ...shippedCards].sort((a, b) => {
    const ai = CURATED_ORDER.indexOf(a.id);
    const bi = CURATED_ORDER.indexOf(b.id);
    return (ai === -1 ? CURATED_ORDER.length : ai) - (bi === -1 ? CURATED_ORDER.length : bi);
  });

  const nameOf = (id: string) => {
    if (isBuiltinUiStyle(id)) return builtinName(id);
    const pack = listing.packs.find((entry) => entry.id === id);
    return pack ? pickLocale(pack.name, i18n.language) : id;
  };
  const when = (iso: string) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(i18n.language || undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  };
  const previous = history[0];

  return (
    <div className="space-y-8" data-naru="theme-settings">
      <SettingsSection title={t('themeSettings.current', { defaultValue: 'Theme in use' })}>
        <SettingsCard className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="min-w-0">
            <div className="text-base font-semibold text-foreground" data-naru="theme-current">{nameOf(uiStyle)}</div>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {t('themeSettings.currentDescription', { defaultValue: 'Colours, pictures, character and wording change with the theme; the name naru and the menus stay. Every computer wears the same one.' })}
            </p>
          </div>
          {previous && (
            <button
              type="button"
              onClick={() => undoUiStyle()}
              data-naru="theme-undo"
              className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm text-foreground transition-colors hover:bg-accent"
            >
              <Undo2 className="h-4 w-4" aria-hidden />
              {t('themeSettings.undo', { name: nameOf(previous.id), defaultValue: 'Back to {{name}}' })}
            </button>
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('themeSettings.new', { defaultValue: 'New theme' })}>
        <NewThemeCard />
        {drafts.length > 0 && (
          <SettingsCard divided className="mt-3">
            {drafts.map((draft) => {
              const filled = draft.filledSlots ?? 0;
              const total = draft.totalSlots ?? 7;
              const pct = Math.round((filled / Math.max(1, total)) * 100);
              return (
                <div key={draft.id} className="flex items-center justify-between gap-3 px-4 py-2.5" data-naru="theme-draft-row">
                  <div className="flex min-w-0 items-center gap-3">
                    <DraftPhotoThumb draftId={draft.id} file={draft.photoFile} />
                    <div className="min-w-0">
                      <span className="block truncate text-sm text-foreground">
                        {pickLocale(draft.name, i18n.language)}
                        <span className="text-xs text-muted-foreground">
                          {' '}· {t('themeSettings.draftBadge')}{draft.basedOn ? t('themeSettings.draftEditing', { name: draft.basedOnName ? pickLocale(draft.basedOnName, i18n.language) : draft.basedOn }) : ''}
                        </span>
                      </span>
                      {draft.filledSlots !== undefined && (
                        <div className="mt-1 flex items-center gap-2">
                          <span className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
                            <span className="block h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                          </span>
                          <span className="text-[11px] text-muted-foreground">{t('themeSettings.draftProgress', { filled, total })}</span>
                        </div>
                      )}
                    </div>
                  </div>
                  <span className="flex flex-shrink-0 gap-1">
                    <button type="button" onClick={() => navigate(`/theme-board/${draft.id}`)} className="rounded-md px-2 py-1 text-xs text-primary hover:bg-accent">{t('themeSettings.draftResume')}</button>
                    <button type="button" onClick={() => void boardApi.remove(draft.id).then(reloadDrafts)} aria-label={t('themeSettings.draftDelete')} className="rounded-md p-1 text-muted-foreground hover:bg-accent"><Trash2 className="h-3.5 w-3.5" /></button>
                  </span>
                </div>
              );
            })}
          </SettingsCard>
        )}
      </SettingsSection>

      <SettingsSection title={t('themeSettings.mine', { defaultValue: 'Your themes' })}>
        {packCards.length > 0 ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {packCards.map((card) => (
              <ThemeCardButton
                key={card.id}
                card={card}
                current={card.id === uiStyle}
                confirmDelete={confirmDeleteId === card.id}
                deleting={deletingId === card.id}
                onPick={setUiStyle}
                onEdit={() => void editPack(card.id)}
                onRequestDelete={() => setConfirmDeleteId(card.id)}
                onConfirmDelete={() => void handleDeletePack(card.id)}
                onCancelDelete={() => setConfirmDeleteId(null)}
              />
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground" data-naru="theme-none">{t('themeSettings.none', { defaultValue: 'No themes of your own yet.' })}</p>
        )}
        {deleteError && <p className="mt-2 text-xs text-destructive">{deleteError}</p>}
        {listing.problems.length > 0 && (
          <details className="mt-3 text-sm" data-naru="theme-problems">
            <summary className="cursor-pointer text-muted-foreground">
              {t('themeSettings.problems', { count: listing.problems.length, defaultValue: '{{count}} theme folder(s) could not be read' })}
            </summary>
            <ul className="mt-2 space-y-1 pl-4 text-xs text-muted-foreground">
              {listing.problems.map((problem) => <li key={problem.folder}><span className="font-mono">{problem.folder}</span> — {problem.reason}</li>)}
            </ul>
          </details>
        )}
      </SettingsSection>

      <SettingsSection title={t('themeSettings.builtin', { defaultValue: 'Built-in themes' })}>
        <div className="grid grid-cols-2 gap-3">
          {featuredCards.map((card) => <ThemeCardButton key={card.id} card={card} current={card.id === uiStyle} onPick={setUiStyle} onEdit={() => void editPack(card.id)} />)}
        </div>
      </SettingsSection>

      <SettingsSection title={t('themeSettings.chatBackdrop.section', { defaultValue: 'In the chat' })}>
        <SettingsCard divided>
          <TokenRunnerRow />
          <ChatBackdropRow />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('themeSettings.fonts', { defaultValue: 'Fonts' })}>
        <SettingsCard divided>
          <FontRows />
        </SettingsCard>
      </SettingsSection>

      {history.length > 0 && (
        <SettingsSection title={t('themeSettings.history', { defaultValue: 'Recently worn' })}>
          <SettingsCard divided>
            {history.map((entry) => (
              <div key={`${entry.id}-${entry.at}`} className="flex items-center justify-between gap-3 px-4 py-2.5" data-naru="theme-history-row">
                <span className="flex min-w-0 items-center gap-2 text-sm text-foreground">
                  <History className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{nameOf(entry.id)}</span>
                  <span className="flex-shrink-0 text-xs text-muted-foreground">{t('themeSettings.wornUntil', { when: when(entry.at), defaultValue: 'until {{when}}' })}</span>
                </span>
                {entry.id !== uiStyle && (
                  <button type="button" onClick={() => setUiStyle(entry.id)} className="flex-shrink-0 rounded-md px-2 py-1 text-xs text-primary hover:bg-accent">
                    {t('themeSettings.wearAgain', { defaultValue: 'Wear again' })}
                  </button>
                )}
              </div>
            ))}
          </SettingsCard>
        </SettingsSection>
      )}
    </div>
  );
}
