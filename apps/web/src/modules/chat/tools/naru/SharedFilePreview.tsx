import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Code2, Download, Eye, Loader2, X } from 'lucide-react';

import { Markdown } from '@/modules/chat/transcript/Markdown';
import { Button, Dialog, DialogContent, DialogTitle } from '@/shared/ui';

/** Text files the card previews in the app; PDFs still open in a window. */
export const TEXT_PREVIEW = /^(text\/plain|text\/markdown|text\/csv|application\/json)$/;

/**
 * naru (2026-11-22): a sent HTML page — a mock-up, a report, a saved page — is
 * previewed rendered, inside a sandboxed iframe.
 *
 * It is NOT added to the card's VIEWABLE list: opening the blob: URL in a tab
 * would run the page in naru's own origin, where its scripts could read the
 * stored token. The iframe below has no `allow-same-origin`, so the page gets
 * an opaque origin instead: no app cookies or storage, no reach into this
 * document, and no navigating naru away.
 */
export const HTML_PREVIEW = /^(text\/html|application\/xhtml\+xml)$/;

export const isHtmlPreview = (mimeType: string, name: string): boolean =>
  HTML_PREVIEW.test(mimeType) || /\.(html?|xhtml)$/i.test(name);

// Past this the renderer would stall; the download button is the way in.
const MAX_PREVIEW_BYTES = 5 * 1024 * 1024;

const isMarkdown = (mimeType: string, name: string) => mimeType === 'text/markdown' || /\.(md|markdown)$/i.test(name);

function displayText(text: string, mimeType: string): string {
  if (mimeType !== 'application/json') return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/**
 * naru: a sent text file opens in a dialog on the page — Markdown rendered the
 * way chat replies are, other text as-is. Opening the blob: URL in a window
 * instead fails in the desktop app on Windows ("find an app for 'blob'").
 */
export default function SharedFilePreview({
  name, mimeType, size, load, onDownload, onClose,
}: {
  name: string;
  mimeType: string;
  size: number;
  load: () => Promise<string>;
  onDownload: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('chat');
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState(false);
  const tooBig = size > MAX_PREVIEW_BYTES;
  const bodyRef = useRef<HTMLDivElement>(null);
  const html = isHtmlPreview(mimeType, name);
  // The page itself, not its markup: the default for HTML, until [원본].
  const rendered = html && !source && text !== null && !tooBig && !error;

  useEffect(() => {
    if (tooBig) return undefined;
    let active = true;
    load()
      .then((url) => fetch(url))
      .then((response) => response.text())
      .then((body) => { if (active) setText(displayText(body, mimeType)); })
      .catch((reason) => { if (active) setError((reason as Error).message); });
    return () => { active = false; };
  }, [load, mimeType, tooBig]);

  // The dialog focuses its first button on open; once the text is in, move focus
  // to the page so PageDown, Space and End scroll it like a document viewer.
  useEffect(() => {
    if (text === null || rendered) return undefined;
    // After the dialog's own focus, which also waits one frame.
    const frame = requestAnimationFrame(() => bodyRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [text, rendered]);

  let body;
  if (tooBig) {
    body = <p className="text-sm text-muted-foreground">{t('naruFile.tooBig', { defaultValue: 'Too large to preview. Download it instead.' })}</p>;
  } else if (error) {
    body = <p className="text-sm text-red-600 dark:text-red-400">{error}</p>;
  } else if (text === null) {
    body = <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />;
  } else if (rendered) {
    body = (
      <iframe
        title={name}
        srcDoc={text ?? ''}
        // No allow-same-origin: the page runs in an opaque origin, so its
        // scripts cannot touch naru's storage, this document, or the top frame.
        sandbox="allow-scripts allow-forms allow-modals allow-popups"
        className="h-full w-full border-0 bg-white"
        data-naru="shared-file-html"
      />
    );
  } else if (isMarkdown(mimeType, name)) {
    body = <Markdown className="prose prose-sm max-w-none font-serif [overflow-wrap:anywhere] dark:prose-invert">{text}</Markdown>;
  } else {
    body = <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground">{text}</pre>;
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className={`flex h-[85vh] flex-col overflow-hidden ${html ? 'w-[96vw] max-w-[1400px]' : 'max-w-3xl'}`}
        data-naru="shared-file-preview"
      >
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <DialogTitle className="not-sr-only min-w-0 flex-1 truncate text-sm font-medium text-foreground">{name}</DialogTitle>
          {html && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 gap-1.5"
              onClick={() => setSource((showing) => !showing)}
              data-naru="shared-file-html-toggle"
            >
              {source
                ? <><Eye className="h-3.5 w-3.5" />{t('naruFile.showPage', { defaultValue: 'Page' })}</>
                : <><Code2 className="h-3.5 w-3.5" />{t('naruFile.showSource', { defaultValue: 'Source' })}</>}
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5" onClick={onDownload}>
            <Download className="h-3.5 w-3.5" />{t('naruFile.download', { defaultValue: 'Download' })}
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-8 w-8 p-0" onClick={onClose} aria-label={t('naruFile.close', { defaultValue: 'Close' })}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div
          ref={bodyRef}
          tabIndex={-1}
          className={`min-h-0 flex-1 outline-none ${rendered ? 'overflow-hidden' : 'overflow-y-auto overflow-x-hidden px-6 py-5'}`}
        >{body}</div>
      </DialogContent>
    </Dialog>
  );
}
