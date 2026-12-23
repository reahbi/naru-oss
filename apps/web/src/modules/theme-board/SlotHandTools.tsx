import { Ban, Image as ImageIcon, ImagePlus, Palette, PenLine, Stamp } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import { boardApi, fileToBase64 } from '@/modules/theme-board/themeBoardApi';
import type { DraftView, SlotName } from '@/modules/theme-board/themeBoardApi';
import { normalizeLocale } from '@shared/locales';

/**
 * naru (theming §3, 2026-12-01): what each slot lets the user change by hand,
 * without the AI — their own colours, a picture of their own for every picture
 * slot, no picture, a seal, the icon's tile, the words. Each makes an option
 * of the user's own, puts it on and pins the slot.
 */
export function SlotHandTools({ view, slot, busy, run }: { view: DraftView; slot: SlotName; busy: boolean; run: (call: () => Promise<DraftView>) => void }) {
  const { t } = useTranslation('settings');
  const id = view.draft.id;
  const [open, setOpen] = useState<null | 'colours' | 'words'>(null);
  const file = useRef<HTMLInputElement>(null);
  const picked = view.draft.slots[slot].options.find((option) => option.id === view.draft.slots[slot].picked)?.value as Record<string, unknown> | undefined;
  const upload = (label: string) => (
    <>
      <Tool icon={<ImagePlus className="h-3.5 w-3.5" />} label={label} busy={busy} onClick={() => file.current?.click()} hand="upload" />
      <input ref={file} type="file" accept="image/*,.heic,.heif" className="hidden" data-naru="board-hand-file" onChange={(event) => {
        const chosen = event.target.files?.[0];
        event.target.value = '';
        if (chosen) run(async () => boardApi.upload(id, slot, await fileToBase64(chosen)));
      }} />
    </>
  );

  let tools: ReactNode = null;
  if (slot === 'concept') {
    tools = <Tool icon={<Palette className="h-3.5 w-3.5" />} label={t('themeBoard.hand.pickColours')} busy={busy} active={open === 'colours'} onClick={() => setOpen(open === 'colours' ? null : 'colours')} hand="colours" />;
  } else if (slot === 'landscape') {
    tools = <>{upload(t('themeBoard.hand.myPhoto'))}<Tool icon={<Ban className="h-3.5 w-3.5" />} label={t('themeBoard.hand.noPicture')} busy={busy} onClick={() => run(() => boardApi.own(id, 'landscape', t('themeBoard.hand.noPicture'), { kind: 'none' }))} hand="none" /></>;
  } else if (slot === 'chat') {
    tools = (
      <>
        {upload(t('themeBoard.hand.myPhoto'))}
        <Tool icon={<ImageIcon className="h-3.5 w-3.5" />} label={t('themeBoard.hand.chatSameAsLandscape')} busy={busy} onClick={() => run(() => boardApi.own(id, 'chat', t('themeBoard.hand.chatSameAsLandscape'), { kind: 'landscape' }))} hand="landscape" />
        <Tool icon={<Ban className="h-3.5 w-3.5" />} label={t('themeBoard.hand.chatNone')} busy={busy} onClick={() => run(() => boardApi.own(id, 'chat', t('themeBoard.hand.chatNone'), { kind: 'none' }))} hand="none" />
      </>
    );
  } else if (slot === 'character') {
    tools = upload(t('themeBoard.hand.myImage'));
  } else if (slot === 'runner') {
    tools = <>{upload(t('themeBoard.hand.myImage'))}<Tool icon={<Ban className="h-3.5 w-3.5" />} label={t('themeBoard.hand.noRunner')} busy={busy} onClick={() => run(() => boardApi.own(id, 'runner', t('themeBoard.hand.noRunner'), { kind: 'none' }))} hand="none" /></>;
  } else if (slot === 'icon') {
    tools = <>{upload(t('themeBoard.hand.myImage'))}<SealTool busy={busy} onSeal={(text) => run(() => boardApi.seal(id, text))} /><TileTool view={view} busy={busy} picked={picked} run={run} /></>;
  } else if (slot === 'words') {
    tools = <Tool icon={<PenLine className="h-3.5 w-3.5" />} label={t('themeBoard.hand.editWords')} busy={busy} active={open === 'words'} onClick={() => setOpen(open === 'words' ? null : 'words')} hand="words" />;
  }

  return (
    <div className="mt-2" data-naru="board-hand" data-slot={slot}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-0.5 text-xs text-muted-foreground">{t('themeBoard.hand.prefix')}</span>
        {tools}
      </div>
      {open === 'colours' && <ColourEditor view={view} busy={busy} onSave={(value) => { setOpen(null); run(() => boardApi.own(id, 'concept', t('themeBoard.hand.ownColoursName'), value)); }} />}
      {open === 'words' && <WordsEditor picked={picked} busy={busy} onSave={(value) => { setOpen(null); run(() => boardApi.own(id, 'words', t('themeBoard.hand.ownWordsName'), value)); }} />}
    </div>
  );
}

function Tool({ icon, label, busy, onClick, active = false, hand }: { icon: ReactNode; label: string; busy: boolean; onClick: () => void; active?: boolean; hand: string }) {
  return (
    <button type="button" onClick={onClick} disabled={busy} data-naru="board-hand-tool" data-hand={hand} aria-pressed={active}
      className={cn('inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs disabled:opacity-50', active ? 'border-primary bg-accent' : 'border-border hover:bg-accent')}>
      {icon}{label}
    </button>
  );
}

function SealTool({ busy, onSeal }: { busy: boolean; onSeal: (text: string) => void }) {
  const { t } = useTranslation('settings');
  const [text, setText] = useState('');
  const letters = [...text.trim()];
  return (
    <form className="inline-flex items-center gap-1" onSubmit={(event) => { event.preventDefault(); if (letters.length >= 1 && letters.length <= 2) { onSeal(text.trim()); setText(''); } }}>
      <input value={text} onChange={(event) => setText(event.target.value)} placeholder={t('themeBoard.hand.sealPlaceholder')} aria-label={t('themeBoard.hand.sealAria')} data-naru="board-seal-text"
        className="w-20 rounded-md border border-input bg-background px-2 py-1 text-xs" />
      <button type="submit" disabled={busy || letters.length < 1 || letters.length > 2} data-naru="board-seal"
        className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50"><Stamp className="h-3.5 w-3.5" />{t('themeBoard.hand.sealButton')}</button>
    </form>
  );
}

/** The picked icon's mark on another tile: the theme's ground, its main colour, or any colour. */
function TileTool({ view, busy, picked, run }: { view: DraftView; busy: boolean; picked: Record<string, unknown> | undefined; run: (call: () => Promise<DraftView>) => void }) {
  const { t } = useTranslation('settings');
  const [colour, setColour] = useState(typeof picked?.tile === 'string' && picked.tile.startsWith('#') ? picked.tile : '#ffffff');
  if (!picked || picked.mark === 'current') return null;
  const put = (tile: string, name: string) => run(() => boardApi.own(view.draft.id, 'icon', name, { ...picked, tile }));
  const chip = view.concepts[view.draft.slots.concept.picked ?? ''];
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" data-naru="board-tile">
      {t('themeBoard.hand.tileLabel')}
      <button type="button" disabled={busy} onClick={() => put('background', t('themeBoard.hand.tileGroundName'))} title={t('themeBoard.hand.tileGround')} className="h-5 w-5 rounded border border-border" style={{ background: chip?.background }} />
      <button type="button" disabled={busy} onClick={() => put('primary', t('themeBoard.hand.tilePrimaryName'))} title={t('themeBoard.hand.tilePrimary')} className="h-5 w-5 rounded border border-border" style={{ background: chip?.primary }} />
      <input type="color" disabled={busy} aria-label={t('themeBoard.hand.tileCustomAria')} value={colour} onChange={(event) => setColour(event.target.value)}
        className="h-5 w-6 cursor-pointer rounded border border-border bg-transparent p-0" />
      <button type="button" disabled={busy} onClick={() => put(colour, t('themeBoard.hand.tileCustomName'))} data-naru="board-tile-colour" className="rounded-md border border-border px-1.5 py-0.5 hover:bg-accent disabled:opacity-50">{t('themeBoard.hand.tileApply')}</button>
    </span>
  );
}

const SEED_FIELD_KEYS = ['ground', 'ink', 'primary', 'accent'] as const;

const DEFAULT_SEED: Record<string, string> = {
  ground: '#f8f6f2',
  ink: '#1f1d1a',
  primary: '#3b6ea5',
  accent: '#d97b4a',
  first: 'light',
  corners: 'soft',
  surface: 'paper',
};

function ColourEditor({ view, busy, onSave }: { view: DraftView; busy: boolean; onSave: (value: unknown) => void }) {
  const { t } = useTranslation('settings');
  const concept = view.draft.slots.concept;
  const picked = (concept.options.find((option) => option.id === concept.picked) ?? concept.options[0])?.value as { base: string; seed: Record<string, string>; scenes?: unknown; fonts?: unknown } | undefined;
  const [seed, setSeed] = useState<Record<string, string>>(() => ({ ...DEFAULT_SEED, ...(picked?.seed ?? {}) }));
  const base = picked?.base ?? 'warm';
  return (
    <div className="mt-2 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-background/60 p-2.5" data-naru="board-colours">
      {SEED_FIELD_KEYS.map((key) => (
        <label key={key} className="flex flex-col items-center gap-1 text-xs text-muted-foreground">
          <input type="color" value={seed[key] ?? '#888888'} onChange={(event) => setSeed({ ...seed, [key]: event.target.value })} data-naru="board-colour" data-key={key}
            className="h-8 w-10 cursor-pointer rounded border border-border bg-transparent p-0" />
          {t(`themeBoard.hand.colourFields.${key}`)}
        </label>
      ))}
      <Choice label={t('themeBoard.hand.firstMode')} value={seed.first} onChange={(first) => setSeed({ ...seed, first })} options={[['light', t('themeBoard.hand.modeLight')], ['dark', t('themeBoard.hand.modeDark')]]} />
      <Choice label={t('themeBoard.hand.corners')} value={seed.corners} onChange={(corners) => setSeed({ ...seed, corners })} options={[['square', t('themeBoard.hand.cornerSquare')], ['soft', t('themeBoard.hand.cornerSoft')], ['round', t('themeBoard.hand.cornerRound')]]} />
      <Choice label={t('themeBoard.hand.surface')} value={seed.surface} onChange={(surface) => setSeed({ ...seed, surface })} options={[['paper', t('themeBoard.hand.surfacePaper')], ['glass', t('themeBoard.hand.surfaceGlass')]]} />
      <button type="button" disabled={busy} data-naru="board-colours-save" onClick={() => onSave({ base, seed, scenes: picked?.scenes ?? {}, ...(picked?.fonts ? { fonts: picked.fonts } : {}) })}
        className="ml-auto rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground disabled:opacity-50">{t('themeBoard.hand.saveColours')}</button>
      <p className="w-full text-[11px] text-muted-foreground">{t('themeBoard.hand.coloursHint')}</p>
    </div>
  );
}

function Choice({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: [string, string][] }) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      <select value={value} onChange={(event) => onChange(event.target.value)} className="min-w-[6.5rem] rounded-md border border-input bg-background py-1.5 pl-2 pr-7 text-xs text-foreground">
        {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
      {label}
    </label>
  );
}

/** The words a theme changes (shared/themeSlots WORD_KEYS), in plain names. */
export const WORD_FIELDS: [string, number][] = [
  ['emptyDescription', 60], ['listLabel', 20], ['quiet', 60], ['chatEmptyTitle', 30],
  ['flowOnRiver', 16], ['flowJournal', 16], ['flowQuiet', 12], ['flowQuietCount', 24],
];

function WordsEditor({ picked, busy, onSave }: { picked: Record<string, unknown> | undefined; busy: boolean; onSave: (value: unknown) => void }) {
  const { t, i18n } = useTranslation('settings');
  const lang = normalizeLocale(i18n.language);
  const own = picked?.kind === 'own' ? (picked.words as Record<string, Record<string, unknown>>) : {};
  const current = own[lang] ?? {};
  const [verses, setVerses] = useState(() => (Array.isArray(current.verses) ? (current.verses as string[][]).map((pair) => pair.join(' / ')).join('\n') : ''));
  const [fields, setFields] = useState<Record<string, string>>(() => Object.fromEntries(WORD_FIELDS.map(([key]) => [key, typeof current[key] === 'string' ? String(current[key]) : ''])));
  const save = () => {
    const next: Record<string, unknown> = {};
    const pairs = verses.split('\n').map((line) => line.split('/').map((part) => part.trim())).filter((pair) => pair.length === 2 && pair[0] && pair[1]).slice(0, 6);
    if (pairs.length) next.verses = pairs;
    for (const [key] of WORD_FIELDS) if (fields[key]?.trim()) next[key] = fields[key].trim();
    onSave({ kind: 'own', words: { ...own, [lang]: next } });
  };
  return (
    <div className="mt-2 space-y-2 rounded-lg border border-border bg-background/60 p-2.5" data-naru="board-words">
      <label className="block text-xs text-muted-foreground">
        {t('themeBoard.hand.versesLabel')}
        <textarea value={verses} onChange={(event) => setVerses(event.target.value)} rows={3} placeholder={t('themeBoard.hand.versesPlaceholder')} data-naru="board-verses"
          className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 font-brush text-sm text-foreground" />
      </label>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {WORD_FIELDS.map(([key, max]) => (
          <label key={key} className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="w-40 flex-shrink-0">{t(`themeBoard.hand.wordFields.${key}`)}</span>
            <input value={fields[key]} maxLength={max} onChange={(event) => setFields({ ...fields, [key]: event.target.value })} placeholder={key === 'flowQuietCount' ? t('themeBoard.hand.wordQuietCountPlaceholder') : t('themeBoard.hand.wordPlaceholder')} data-naru="board-word" data-key={key}
              className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground" />
          </label>
        ))}
      </div>
      <div className="flex justify-end">
        <button type="button" disabled={busy} onClick={save} data-naru="board-words-save" className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground disabled:opacity-50">{t('themeBoard.hand.saveWords')}</button>
      </div>
    </div>
  );
}
