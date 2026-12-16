import { Check, Loader2, Palette, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import { useUiStyle } from '@/shared/context/UiStyleContext';
import { THEME_TRY_EVENT, endThemeTry, framePreviewId, themeTryId } from '@/shared/uiStyle';
import { boardAiWorking, boardApi } from '@/modules/theme-board/themeBoardApi';
import { pickLocale } from '@shared/locales';

const POLL_MS = 4000;

/**
 * naru (theming §3, 2026-12-01 "입어 보고 일하기", "try it on while you work"): while a board's draft is worn over the
 * whole app, a small bar says so — whether the board's AI is still making it, and the
 * three ways out: back to the board, keep it, take it off. Each change on the board
 * (the AI's new picks, a tap on another computer) is put on within a few seconds.
 */
export function ThemeTryBar() {
  const { t, i18n } = useTranslation('settings');
  const [draftId, setDraftId] = useState<string | null>(() => (framePreviewId() ? null : themeTryId()));
  const location = useLocation();
  const navigate = useNavigate();
  const { setUiStyle } = useUiStyle();
  const [nameMap, setNameMap] = useState<{ ko: string; en: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [checked, setChecked] = useState(false);
  const [finished, setFinished] = useState(false);
  const [busy, setBusy] = useState(false);
  const seen = useRef<string | null>(null);
  const wasRunning = useRef(false);
  const emptySince = useRef<number | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  useEffect(() => {
    const onTry = () => setDraftId(framePreviewId() ? null : themeTryId());
    window.addEventListener(THEME_TRY_EVENT, onTry);
    return () => window.removeEventListener(THEME_TRY_EVENT, onTry);
  }, []);

  useEffect(() => {
    if (!draftId) return undefined;
    let stopped = false;
    seen.current = null;
    wasRunning.current = false;
    setChecked(false);
    const poll = async () => {
      try {
        const [view, chat] = await Promise.all([boardApi.get(draftId), boardApi.readChat(draftId).catch(() => null)]);
        if (stopped) return;
        setNameMap(view.draft.name);
        if (seen.current && seen.current !== view.draft.updatedAt) window.postMessage({ type: 'naru-theme-draft-refresh' }, window.location.origin);
        seen.current = view.draft.updatedAt;
        // theme-pictures §4-F: the same "still working" as the board — the turn, a message with no answer yet, pictures in progress.
        const clock = Date.now();
        if (chat?.sessionId && !chat.messages.length) emptySince.current ??= clock;
        else emptySince.current = null;
        const now = boardAiWorking(chat, clock, emptySince.current) || (view.pictures?.running ?? 0) > 0;
        if (wasRunning.current && !now) setFinished(true);
        if (now) setFinished(false);
        wasRunning.current = now;
        setRunning(now);
        setChecked(true);
      } catch (error) {
        // Applied or deleted elsewhere: back to the user's own look.
        if (!stopped && /no such draft|HTTP 404/.test((error as Error).message)) endThemeTry();
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), POLL_MS);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [draftId]);

  if (!draftId || location.pathname.startsWith('/theme-board/')) return null;

  const keep = async () => {
    setBusy(true);
    try {
      const { id } = await boardApi.apply(draftId);
      endThemeTry();
      setUiStyle(id);
    } catch (error) {
      setRefused((error as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="pointer-events-none fixed inset-x-0 top-[60px] z-50 flex justify-center px-4" data-naru="theme-try-bar">
      <div className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full border border-border bg-card/95 py-1 pl-3 pr-1 text-sm shadow-lg backdrop-blur">
        {running ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" /> : finished ? <Check className="h-4 w-4 shrink-0 text-primary" /> : <Palette className="h-4 w-4 shrink-0 text-primary" />}
        <span className="truncate" data-naru="theme-try-status">
          <b className="font-semibold">{(nameMap ? pickLocale(nameMap, i18n.language) : '') || t('themeBoard.newTheme')}</b>
          <span className="text-muted-foreground">{refused && !running ? ` · ${refused}` : running ? t('themeBoard.tryBar.tryingAndWorking') : finished ? t('themeBoard.tryBar.finished') : t('themeBoard.tryBar.trying')}</span>
        </span>
        <button type="button" onClick={() => navigate(`/theme-board/${draftId}`)} className="shrink-0 rounded-full px-2.5 py-1 hover:bg-accent" data-naru="theme-try-board">{t('themeBoard.tryBar.openBoard')}</button>
        <button type="button" onClick={() => void keep()} disabled={busy || running || !checked} title={running ? t('themeBoard.tryBar.applyDisabled') : undefined} className="shrink-0 rounded-full bg-primary px-2.5 py-1 text-primary-foreground hover:opacity-90 disabled:opacity-50" data-naru="theme-try-keep">{t('themeBoard.tryBar.apply')}</button>
        <button type="button" onClick={() => endThemeTry()} title={t('themeBoard.tryBar.takeOffTitle')} className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-muted-foreground hover:bg-accent" data-naru="theme-try-off"><X className="h-3.5 w-3.5" />{t('themeBoard.tryBar.takeOff')}</button>
      </div>
    </div>
  );
}
