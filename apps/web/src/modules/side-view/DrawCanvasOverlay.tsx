import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Check, Copy, Pencil, Send, Square, Trash2, Type, Undo2, X } from 'lucide-react';

import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';

/**
 * naru (T3b): high-readability Draw Mode overlay rendered directly on top of a frozen
 * masked screenshot of the real browser pane. Supports freehand pen, arrows, rectangles,
 * Korean IME text labels, 5 high-contrast ink colors, 2 stroke widths, undo/clear, and
 * compositing to attach directly into the conversation composer (never auto-sends).
 */

type DrawTool = 'pen' | 'arrow' | 'rect' | 'text';

type StrokeOp =
  | { kind: 'pen'; color: string; width: number; points: Array<{ x: number; y: number }> }
  | { kind: 'arrow'; color: string; width: number; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'rect'; color: string; width: number; x: number; y: number; w: number; h: number }
  | { kind: 'text'; color: string; width: number; x: number; y: number; text: string };

const INK_COLORS = [
  { id: 'vermilion', hex: '#c2410c' },
  { id: 'ink', hex: '#1c1917' },
  { id: 'indigo', hex: '#1d4ed8' },
  { id: 'pine', hex: '#15803d' },
  { id: 'paper', hex: '#ffffff' },
] as const;

const WIDTHS = [
  { id: 'thin', value: 2.5 },
  { id: 'thick', value: 5 },
] as const;

type Props = {
  backgroundDataUrl: string;
  onAttach: (pngDataUrl: string) => void;
  onClose: () => void;
};

function drawOp(ctx: CanvasRenderingContext2D, op: StrokeOp, scaleX: number, scaleY: number) {
  ctx.save();
  ctx.strokeStyle = op.color;
  ctx.fillStyle = op.color;
  ctx.lineWidth = op.width * ((scaleX + scaleY) / 2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (op.kind === 'pen') {
    if (op.points.length < 2) {
      ctx.restore();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(op.points[0].x * scaleX, op.points[0].y * scaleY);
    for (let i = 1; i < op.points.length; i += 1) {
      ctx.lineTo(op.points[i].x * scaleX, op.points[i].y * scaleY);
    }
    ctx.stroke();
  } else if (op.kind === 'rect') {
    ctx.strokeRect(op.x * scaleX, op.y * scaleY, op.w * scaleX, op.h * scaleY);
  } else if (op.kind === 'arrow') {
    const x1 = op.x1 * scaleX;
    const y1 = op.y1 * scaleY;
    const x2 = op.x2 * scaleX;
    const y2 = op.y2 * scaleY;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.max(10, ctx.lineWidth * 3.6);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
  } else if (op.kind === 'text') {
    const fontSize = Math.round((op.width >= 4 ? 20 : 15) * ((scaleX + scaleY) / 2));
    ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = 'top';
    // Subtle halo for crisp readability over any page background.
    ctx.lineWidth = Math.max(2, fontSize * 0.16);
    ctx.strokeStyle = op.color === '#ffffff' ? 'rgba(28,25,23,0.85)' : 'rgba(255,255,255,0.9)';
    ctx.strokeText(op.text, op.x * scaleX, op.y * scaleY);
    ctx.fillStyle = op.color;
    ctx.fillText(op.text, op.x * scaleX, op.y * scaleY);
  }
  ctx.restore();
}

export default function DrawCanvasOverlay({ backgroundDataUrl, onAttach, onClose }: Props) {
  const { t } = useTranslation('chat');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [tool, setTool] = useState<DrawTool>('arrow');
  const [color, setColor] = useState<string>(INK_COLORS[0].hex);
  const [strokeWidth, setStrokeWidth] = useState<number>(WIDTHS[0].value);
  const [ops, setOps] = useState<StrokeOp[]>([]);
  const [draft, setDraft] = useState<StrokeOp | null>(null);
  const [textDraft, setTextDraft] = useState<{ x: number; y: number; value: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const op of ops) drawOp(ctx, op, 1, 1);
    if (draft) drawOp(ctx, draft, 1, 1);
  }, [ops, draft]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return undefined;
    const syncSize = () => {
      const rect = container.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      redraw();
    };
    syncSize();
    const ro = new ResizeObserver(syncSize);
    ro.observe(container);
    return () => ro.disconnect();
  }, [redraw]);

  useEffect(() => {
    redraw();
  }, [redraw]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        if (textDraft) {
          setTextDraft(null);
        } else {
          onClose();
        }
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !textDraft) {
        event.preventDefault();
        setOps((prev) => prev.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, textDraft]);

  const pointOf = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const commitText = () => {
    if (!textDraft) return;
    const trimmed = textDraft.value.trim();
    if (trimmed) {
      setOps((prev) => [...prev, { kind: 'text', color, width: strokeWidth, x: textDraft.x, y: textDraft.y, text: trimmed }]);
    }
    setTextDraft(null);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    if (textDraft) commitText();
    const pt = pointOf(event);
    if (tool === 'text') {
      setTextDraft({ x: pt.x, y: pt.y, value: '' });
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    if (tool === 'pen') {
      setDraft({ kind: 'pen', color, width: strokeWidth, points: [pt] });
    } else if (tool === 'arrow') {
      setDraft({ kind: 'arrow', color, width: strokeWidth, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
    } else if (tool === 'rect') {
      setDraft({ kind: 'rect', color, width: strokeWidth, x: pt.x, y: pt.y, w: 0, h: 0 });
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draft) return;
    const pt = pointOf(event);
    if (draft.kind === 'pen') {
      setDraft({ ...draft, points: [...draft.points, pt] });
    } else if (draft.kind === 'arrow') {
      setDraft({ ...draft, x2: pt.x, y2: pt.y });
    } else if (draft.kind === 'rect') {
      setDraft({ ...draft, w: pt.x - draft.x, h: pt.y - draft.y });
    }
  };

  const onPointerUp = () => {
    if (!draft) return;
    setOps((prev) => [...prev, draft]);
    setDraft(null);
  };

  const exportComposite = (): string | null => {
    const img = imgRef.current;
    const canvas = canvasRef.current;
    if (!img || !canvas || !img.naturalWidth || !img.naturalHeight) return backgroundDataUrl;
    const out = document.createElement('canvas');
    out.width = img.naturalWidth;
    out.height = img.naturalHeight;
    const ctx = out.getContext('2d');
    if (!ctx) return backgroundDataUrl;
    ctx.drawImage(img, 0, 0, out.width, out.height);
    const imgRect = img.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    const offsetX = imgRect.left - canvasRect.left;
    const offsetY = imgRect.top - canvasRect.top;
    const scaleX = out.width / Math.max(1, imgRect.width);
    const scaleY = out.height / Math.max(1, imgRect.height);
    ctx.save();
    ctx.translate(-offsetX * scaleX, -offsetY * scaleY);
    for (const op of ops) drawOp(ctx, op, scaleX, scaleY);
    ctx.restore();
    return out.toDataURL('image/png');
  };

  const handleCopy = async () => {
    const dataUrl = exportComposite();
    if (!dataUrl) return;
    try {
      const res = await fetch(dataUrl);
      const blob = await res.blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard write unavailable; ignore gracefully.
    }
  };

  const handleAttach = () => {
    if (textDraft) commitText();
    const dataUrl = exportComposite();
    if (dataUrl) onAttach(dataUrl);
  };

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 z-20 flex flex-col bg-background/95"
      data-naru="side-view-draw-overlay"
    >
      <img
        ref={imgRef}
        src={backgroundDataUrl}
        alt=""
        className="pointer-events-none h-full w-full select-none object-contain object-top"
      />
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
      />

      {textDraft && (
        <input
          type="text"
          autoFocus
          value={textDraft.value}
          onChange={(e) => setTextDraft({ ...textDraft, value: e.target.value })}
          onBlur={commitText}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              commitText();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setTextDraft(null);
            }
          }}
          placeholder={t('naruSideView.draw.textPlaceholder', { defaultValue: 'Type label…' })}
          style={{ left: Math.max(8, textDraft.x), top: Math.max(8, textDraft.y) }}
          className="absolute z-30 min-w-[140px] rounded-md border border-primary bg-background/95 px-2 py-1 text-[13px] font-medium text-foreground shadow-md outline-none"
        />
      )}

      {/* High-readability floating naru-toned toolbar */}
      <div className="pointer-events-auto absolute bottom-3 left-1/2 z-30 flex max-w-[96%] -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-xl border border-border bg-card/95 px-2.5 py-1.5 shadow-lg backdrop-blur">
        <div className="flex items-center gap-0.5 rounded-lg bg-muted/60 p-0.5">
          {([
            ['pen', Pencil, t('naruSideView.draw.pen', { defaultValue: 'Pen' })],
            ['arrow', ArrowUpRight, t('naruSideView.draw.arrow', { defaultValue: 'Arrow' })],
            ['rect', Square, t('naruSideView.draw.rect', { defaultValue: 'Box' })],
            ['text', Type, t('naruSideView.draw.text', { defaultValue: 'Text' })],
          ] as const).map(([id, Icon, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTool(id)}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors',
                tool === id ? 'bg-primary text-primary-foreground shadow-sm' : 'text-foreground/80 hover:bg-background',
              )}
              title={label}
              data-naru={`draw-tool-${id}`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden />
              <span className="hidden md:inline">{label}</span>
            </button>
          ))}
        </div>

        <div className="h-4 w-px bg-border" />

        <div className="flex items-center gap-1" role="group" aria-label="Color">
          {INK_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setColor(c.hex)}
              style={{ backgroundColor: c.hex }}
              className={cn(
                'h-5 w-5 rounded-full border transition-transform',
                c.hex === '#ffffff' ? 'border-border' : 'border-transparent',
                color === c.hex && 'scale-110 ring-2 ring-primary ring-offset-1 ring-offset-card',
              )}
              aria-label={c.id}
            />
          ))}
        </div>

        <div className="flex items-center gap-0.5">
          {WIDTHS.map((w) => (
            <button
              key={w.id}
              type="button"
              onClick={() => setStrokeWidth(w.value)}
              className={cn(
                'rounded px-1.5 py-0.5 text-[11px] font-medium',
                strokeWidth === w.value ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {w.id === 'thin'
                ? t('naruSideView.draw.thin', { defaultValue: 'Thin' })
                : t('naruSideView.draw.thick', { defaultValue: 'Thick' })}
            </button>
          ))}
        </div>

        <div className="h-4 w-px bg-border" />

        <button
          type="button"
          onClick={() => setOps((prev) => prev.slice(0, -1))}
          disabled={ops.length === 0}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
          title={t('naruSideView.draw.undo', { defaultValue: 'Undo' })}
        >
          <Undo2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => { setOps([]); setTextDraft(null); }}
          disabled={ops.length === 0 && !textDraft}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
          title={t('naruSideView.draw.clear', { defaultValue: 'Clear' })}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>

        <div className="h-4 w-px bg-border" />

        <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => void handleCopy()}>
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
          {t('naruSideView.draw.copy', { defaultValue: 'Copy' })}
        </Button>
        <Button type="button" size="sm" className="h-7 gap-1 px-2.5 text-xs" onClick={handleAttach} data-naru="draw-attach">
          <Send className="h-3.5 w-3.5" />
          {t('naruSideView.draw.attach', { defaultValue: 'Attach to chat' })}
        </Button>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={t('naruSideView.draw.close', { defaultValue: 'Done' })}
          title={t('naruSideView.draw.close', { defaultValue: 'Done' })}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
