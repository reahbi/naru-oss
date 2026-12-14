import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Loader2, MessageCircleQuestion, Send, X } from 'lucide-react';

import { api } from '@/shared/api';
import { Button } from '@/shared/ui';
import { MarkdownContent } from '@/modules/chat/tools/ContentRenderers/MarkdownContent';

/**
 * naru (T7-3): `[잠깐 묻기]` compact ephemeral side-chat drawer.
 * Reads the current conversation's 28K snapshot without interrupting an active turn.
 * Works identically across Claude, Gemini, and Codex; closes cleanly without polluting the sidebar,
 * or promotes to a full conversation with 1 click.
 */

type SideTurn = { id: string; role: 'user' | 'assistant'; text: string };

type Props = {
  parentSessionId: string;
  open: boolean;
  onClose: () => void;
  onPromoted: (newSessionId: string) => void;
};

export default function SideChatDrawer({ parentSessionId, open, onClose, onPromoted }: Props) {
  const { t } = useTranslation('chat');
  const [sideSessionId, setSideSessionId] = useState<string | null>(null);
  const [turns, setTurns] = useState<SideTurn[]>([]);
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleClose = () => {
    const idToClean = sideSessionId;
    setSideSessionId(null);
    setTurns([]);
    setQuestion('');
    setError(null);
    onClose();
    if (idToClean) {
      void api.sideChat.close(parentSessionId, idToClean).catch(() => undefined);
    }
  };

  const handlePromote = async () => {
    if (!sideSessionId || promoting) return;
    setPromoting(true);
    try {
      const res = await api.sideChat.promote(parentSessionId, sideSessionId);
      if (res.ok) {
        const promotedId = sideSessionId;
        setSideSessionId(null);
        setTurns([]);
        setQuestion('');
        onClose();
        onPromoted(promotedId);
      }
    } finally {
      setPromoting(false);
    }
  };

  const handleAsk = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || loading) return;
    setQuestion('');
    setError(null);
    setTurns((prev) => [...prev, { id: `u-${Date.now()}`, role: 'user', text: trimmed }]);
    setLoading(true);
    try {
      const res = await api.sideChat.ask(parentSessionId, trimmed, sideSessionId);
      const body = await res.json().catch(() => null) as { data?: { sideSessionId?: string; answer?: string }; error?: string } | null;
      if (!res.ok || !body?.data) {
        setError(body?.error || t('sideChat.failed', { defaultValue: 'Could not get an answer.' }));
        return;
      }
      if (body.data.sideSessionId) setSideSessionId(body.data.sideSessionId);
      setTurns((prev) => [...prev, { id: `a-${Date.now()}`, role: 'assistant', text: body.data?.answer || '' }]);
    } catch {
      setError(t('sideChat.failed', { defaultValue: 'Could not get an answer.' }));
    } finally {
      setLoading(false);
    }
  };

  return (
    <aside
      className="absolute bottom-4 right-4 z-40 flex h-[min(520px,74%)] w-[min(400px,90%)] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
      data-naru="side-chat-drawer"
      aria-label={t('sideChat.title', { defaultValue: 'Quick side question' })}
    >
      <header className="flex items-center gap-2 border-b border-border/70 px-3.5 py-2.5">
        <MessageCircleQuestion className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-foreground">
            {t('sideChat.title', { defaultValue: 'Quick side question' })}
          </h3>
          <p className="truncate text-[11px] text-muted-foreground">
            {t('sideChat.subtitle', { defaultValue: 'Reads this chat context without interrupting it' })}
          </p>
        </div>
        {sideSessionId && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2 text-xs"
            disabled={promoting}
            onClick={() => void handlePromote()}
            data-naru="side-chat-promote"
          >
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            {t('sideChat.promote', { defaultValue: 'Keep as chat' })}
          </Button>
        )}
        <button
          type="button"
          onClick={handleClose}
          data-naru="side-chat-close"
          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={t('sideChat.close', { defaultValue: 'Close' })}
        >
          <X className="h-4 w-4" />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3.5 py-3 text-[13px]">
        {turns.length === 0 ? (
          <p className="rounded-lg bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
            {t('sideChat.empty', { defaultValue: 'Ask a quick question about this conversation without interrupting the main turn. When you close this drawer, it disappears cleanly.' })}
          </p>
        ) : (
          turns.map((turn) => (
            <div
              key={turn.id}
              className={turn.role === 'user'
                ? 'ml-8 rounded-lg bg-primary/10 px-3 py-2 text-foreground'
                : 'rounded-lg border border-border/60 bg-background px-3 py-2 text-foreground'}
            >
              {turn.role === 'user' ? (
                <p className="whitespace-pre-wrap">{turn.text}</p>
              ) : (
                <MarkdownContent content={turn.text} className="prose prose-sm max-w-none text-[13px] dark:prose-invert" />
              )}
            </div>
          ))
        )}
        {loading && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {t('sideChat.thinking', { defaultValue: 'Thinking…' })}
          </div>
        )}
        {error && <p className="text-xs text-destructive">{error}</p>}
      </div>

      <form onSubmit={(e) => void handleAsk(e)} className="flex items-center gap-2 border-t border-border/70 px-3 py-2.5">
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={t('sideChat.placeholder', { defaultValue: 'Ask something quick…' })}
          disabled={loading}
          autoFocus
          className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-[13px] text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
          data-naru="side-chat-input"
        />
        <Button type="submit" size="sm" className="h-9 px-3" disabled={loading || !question.trim()} data-naru="side-chat-send">
          <Send className="h-3.5 w-3.5" />
        </Button>
      </form>
    </aside>
  );
}
