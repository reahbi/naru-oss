import { Check, ChevronDown, Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import { fontSizeLabel, fontsFor } from '@/shared/fontChoice';
import { findFont, fontFamilyName, fontPreviewUrl } from '@shared/fontCatalog';
import type { CatalogFont, FontRole } from '@shared/fontCatalog';
import { pickLocale } from '@shared/locales';

/**
 * naru (2026-12-02; requirement: a font change must be easy to see at a glance): a font list that
 * shows every font in its own letters before it is downloaded — a picture of its name
 * (public/fonts/preview) painted in the text colour — instead of a plain select of names.
 * Used by the theme board and Settings › 테마 › 글씨체.
 */

/** A font's name in that font: the two fonts in the app as text, the others as their picture. */
export function FontName({ font, className, height = 20 }: { font: CatalogFont; className?: string; height?: number }) {
  const { i18n } = useTranslation('settings');
  const label = pickLocale(font.name, i18n.language);
  const url = fontPreviewUrl(font);
  // The pictures are cut to the letters, so they share one height; the in-app/latin-only fonts can render as text.
  const tall = Math.round(height * 0.8);
  if (!url) {
    return <span className={cn('truncate leading-none', className)} style={{ fontFamily: `"${fontFamilyName(font)}", ${font.fallback}`, fontSize: height * 0.85 }}>{label}</span>;
  }
  const mask = `url("${url}") left center / contain no-repeat`;
  const style: CSSProperties = { height: tall, background: 'currentColor', WebkitMask: mask, mask };
  return <span role="img" aria-label={label} className={cn('block w-full min-w-0', className)} style={style} />;
}

export function FontPicker({ role, value, installed, disabled = false, defaultLabel, onChoose }: {
  role: FontRole;
  value: string;
  installed: Record<string, boolean>;
  disabled?: boolean;
  /** The first row: what an empty pick means here ("Default (Chosun Gungseo)", "Follow theme"). */
  defaultLabel: string;
  onChoose: (id: string) => void;
}) {
  const { t, i18n } = useTranslation('settings');
  const [open, setOpen] = useState(false);
  const [upward, setUpward] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    // Escape closes the list only, not the settings dialog around it (window capture runs before the dialog's).
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); } };
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('keydown', key, true); };
  }, [open]);
  /** Opens upward when the scrolling box around it has no room below (Settings' dialog). */
  const toggle = () => {
    if (!open && box.current) {
      let clip = window.innerHeight;
      for (let node = box.current.parentElement; node; node = node.parentElement) {
        if (/(auto|scroll|hidden)/.test(getComputedStyle(node).overflowY)) { clip = Math.min(clip, node.getBoundingClientRect().bottom); break; }
      }
      const rect = box.current.getBoundingClientRect();
      setUpward(clip - rect.bottom < 330 && rect.top - 330 > 0);
    }
    setOpen((o) => !o);
  };
  const current = value ? findFont(value) : null;
  const pick = (id: string) => { setOpen(false); if (id !== value) onChoose(id); };
  const missing = (font: CatalogFont) => font.source.kind === 'google' && !installed[font.id];

  return (
    <div ref={box} className="relative" data-naru="font-picker" data-role={role}>
      <button type="button" disabled={disabled} onClick={toggle} aria-haspopup="listbox" aria-expanded={open} data-naru="font-picker-button" data-value={value}
        className="flex h-10 w-full items-center gap-2 rounded-md border border-input bg-background px-2.5 text-left text-sm text-foreground hover:border-foreground/30 disabled:opacity-60">
        <span className="min-w-0 flex-1">{current ? <FontName font={current} /> : <span className="text-muted-foreground">{defaultLabel}</span>}</span>
        {current && <span className="flex-shrink-0 text-[11px] text-muted-foreground">{pickLocale(current.name, i18n.language)}</span>}
        <ChevronDown className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
      </button>
      {open && (
        <div role="listbox" className={cn('absolute left-0 right-0 z-50 max-h-80', upward ? 'bottom-full mb-1' : 'top-full mt-1', ' overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-lg')} data-naru="font-picker-list">
          <button type="button" role="option" aria-selected={!value} onClick={() => pick('')} data-naru="font-option" data-font=""
            className={cn('flex w-full items-center gap-2 rounded px-2 py-2 text-left text-sm hover:bg-accent', !value && 'bg-accent/60')}>
            <span className="flex-1 text-muted-foreground">{defaultLabel}</span>
            {!value && <Check className="h-4 w-4 text-primary" />}
          </button>
          {fontsFor(role, i18n.language).map((font) => (
            <button key={font.id} type="button" role="option" aria-selected={font.id === value} onClick={() => pick(font.id)} data-naru="font-option" data-font={font.id}
              className={cn('flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent', font.id === value && 'bg-accent/60')}>
              <span className="min-w-0 flex-1"><FontName font={font} height={22} /></span>
              {missing(font)
                ? <span className="inline-flex flex-shrink-0 items-center gap-0.5 text-[11px] text-muted-foreground" title={t('themeSettings.fontDownloadTooltip')}><Download className="h-3 w-3" />{fontSizeLabel(font)}</span>
                : font.id === value && <Check className="h-4 w-4 flex-shrink-0 text-primary" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
