import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useThemeRunner } from '@/shared/context/UiStyleContext';
import {
  loadRunnerAssetUrl,
  readSessionRunnerEnabled,
  readTokenRunnerVariant,
  writeTokenRunnerVariant,
} from '@/shared/uiStyle';
import { subscribeToUserPreferences } from '@/shared/userSettings';
import { cn } from '@/shared/utils';
import { formatTokenCount, usedTokensOf } from '@/modules/chat/composer/TokenUsageSummary';
import { pickLocale } from '@shared/locales';
import type { RunnerStrip, RunnerVariant } from '@shared/themeSlots';
import type { TokenVelocityState } from '@/modules/chat/hooks/useTokenVelocity';

type TokenRunnerTrackProps = {
  /** Independent toggle scope: the session id for an existing chat, or null/undefined for the new-session screen. */
  scopeKey?: string | null;
  velocity: TokenVelocityState;
  isProcessing: boolean;
  /** Current session's token usage object so the runner displays this session's token total. */
  tokenUsage?: Record<string, unknown> | null;
  /** True when the ActivityIndicator tab is also rendered directly below this strip. */
  hasActivityBar?: boolean;
  /** Incremented when the user toggles the runner ON while idle to play a brief sprint preview. */
  previewNonce?: number;
};

type LoadedUrls = {
  run: string | null;
  turbo: string | null;
};

/**
 * Computes frames-per-second for the sprite strip from real-time tokens/sec.
 * Scales smoothly from a gentle stroll up to a full-speed sprint, normalized by
 * strip frame count so 6-frame ink-wash loops and 10–12-frame loops both feel natural.
 */
export function runnerFpsForVelocity(tokensPerSec: number, isTurboStrip: boolean, frameCount = 10): number {
  if (tokensPerSec <= 0) return 0;
  const clamped = Math.min(120, Math.max(1, tokensPerSec));
  const baseFps = isTurboStrip
    ? 14 + ((clamped - 60) / 60) * 10
    : 6.5 + (clamped / 90) * 15.5;
  const cadenceScale = Math.max(0.55, Math.min(1.15, frameCount / 10));
  return baseFps * cadenceScale;
}

const PREVIEW_DURATION_MS = 2600;

/**
 * naru (token-runner): taxi-horse-inspired animated token-velocity runner.
 *
 * Strictly scoped to THIS session and visible ONLY while this session is actively
 * burning tokens (or during a brief 2.6s preview right after toggling ON while idle).
 * Renders nothing (0px) while idle or while sprite assets are still decoding so an
 * empty shell can never appear above the composer.
 */
function TokenRunnerTrack({
  scopeKey = null,
  velocity,
  isProcessing,
  tokenUsage = null,
  hasActivityBar = false,
  previewNonce = 0,
}: TokenRunnerTrackProps) {
  const { t, i18n } = useTranslation('chat');
  const activeRunner = useThemeRunner();
  const themeId = activeRunner?.id ?? null;
  const [enabled, setEnabled] = useState(() => readSessionRunnerEnabled(scopeKey));
  const [pickedVariantId, setPickedVariantId] = useState<string | null>(() => (
    themeId ? readTokenRunnerVariant(themeId) : null
  ));
  const [previewUntil, setPreviewUntil] = useState<number>(0);
  const [previewSpeed, setPreviewSpeed] = useState<number>(0);
  const [urls, setUrls] = useState<LoadedUrls>({ run: null, turbo: null });
  const lastPreviewNonceRef = useRef(previewNonce);

  useEffect(() => subscribeToUserPreferences(() => {
    setEnabled(readSessionRunnerEnabled(scopeKey));
    if (themeId) setPickedVariantId(readTokenRunnerVariant(themeId));
  }), [themeId, scopeKey]);

  useEffect(() => {
    setEnabled(readSessionRunnerEnabled(scopeKey));
    setPreviewUntil(0);
    setPreviewSpeed(0);
  }, [scopeKey]);

  useEffect(() => {
    setPickedVariantId(themeId ? readTokenRunnerVariant(themeId) : null);
  }, [themeId]);

  const variants: RunnerVariant[] = activeRunner?.runner.variants ?? [];
  const activeVariant: RunnerVariant | null = useMemo(() => {
    if (variants.length === 0) return null;
    if (pickedVariantId) {
      const found = variants.find((v) => v.id === pickedVariantId);
      if (found) return found;
    }
    const defId = activeRunner?.runner.defaultVariant;
    if (defId) {
      const found = variants.find((v) => v.id === defId);
      if (found) return found;
    }
    return variants[0];
  }, [variants, pickedVariantId, activeRunner?.runner.defaultVariant]);

  const runFile = activeVariant?.run.file ?? null;
  const turboFile = activeVariant?.turbo?.file ?? null;

  // Strictly scoped to THIS session's live velocity.
  const liveSpeed = isProcessing || velocity.tokensPerSec > 0
    ? velocity.tokensPerSec
    : 0;

  // Trigger a short sprint preview when toggled ON while idle.
  useEffect(() => {
    if (previewNonce === lastPreviewNonceRef.current) return;
    lastPreviewNonceRef.current = previewNonce;
    if (previewNonce > 0 && enabled && liveSpeed <= 0) {
      setPreviewSpeed(44);
      setPreviewUntil(Date.now() + PREVIEW_DURATION_MS);
    }
  }, [previewNonce, enabled, liveSpeed]);

  // Clear preview immediately if disabled.
  useEffect(() => {
    if (!enabled) {
      setPreviewUntil(0);
      setPreviewSpeed(0);
    }
  }, [enabled]);

  // Fetch & pre-decode runner strip URLs; clear stale URLs immediately on variant/theme switch.
  useEffect(() => {
    setUrls({ run: null, turbo: null });
    if (!themeId || !runFile) return undefined;
    let cancelled = false;
    void Promise.all([
      loadRunnerAssetUrl(themeId, runFile),
      turboFile ? loadRunnerAssetUrl(themeId, turboFile) : Promise.resolve(null),
    ]).then(([run, turbo]) => {
      if (!cancelled) setUrls({ run, turbo });
    });
    return () => { cancelled = true; };
  }, [themeId, runFile, turboFile]);

  const isPreviewing = previewUntil > Date.now();
  useEffect(() => {
    if (!isPreviewing) {
      setPreviewSpeed(0);
      return undefined;
    }
    const start = Date.now();
    const totalMs = Math.max(1, previewUntil - start);
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (now >= previewUntil) {
        setPreviewUntil(0);
        setPreviewSpeed(0);
        return;
      }
      const progress = (now - start) / totalMs;
      // Ramp up from trot (44) to turbo (88) in the second half so both gears show cleanly.
      setPreviewSpeed(progress < 0.48 ? 44 : 88);
    }, 120);
    return () => window.clearInterval(timer);
  }, [previewUntil, isPreviewing]);

  const effectiveSpeed = liveSpeed > 0
    ? liveSpeed
    : isPreviewing ? previewSpeed : 0;
  const sessionTokens = usedTokensOf(tokenUsage);
  const isRunning = effectiveSpeed > 0;
  const isTurbo = effectiveSpeed >= 66;
  const activeStrip: RunnerStrip | null = activeVariant
    ? (isTurbo && activeVariant.turbo && urls.turbo ? activeVariant.turbo : activeVariant.run)
    : null;
  const activeStripUrl = activeVariant
    ? (isTurbo && activeVariant.turbo && urls.turbo ? urls.turbo : urls.run)
    : null;

  const spriteRef = useRef<HTMLDivElement | null>(null);
  const roadRef = useRef<HTMLDivElement | null>(null);
  const speedRef = useRef(effectiveSpeed);
  speedRef.current = effectiveSpeed;

  const activeStripFrames = activeStrip?.frames ?? 0;
  const isTurboStrip = Boolean(activeVariant?.turbo && activeStrip === activeVariant.turbo);
  const useInkMask = Boolean(activeVariant?.inkMask);

  // Smooth 60fps requestAnimationFrame loop updating sprite frame + scrolling road directly on DOM.
  useEffect(() => {
    if (!enabled || !isRunning || !activeStripFrames || !activeStripUrl) return undefined;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return undefined;
    }

    let rafId = 0;
    let last = performance.now();
    let phase = 0;
    let roadOffset = 0;
    let lastDrawnFrame = -1;
    const frameCount = activeStripFrames;

    const step = (now: number) => {
      const dt = Math.min(0.08, Math.max(0, (now - last) / 1000));
      last = now;
      if (!document.hidden) {
        const spd = speedRef.current;
        const fps = runnerFpsForVelocity(spd, isTurboStrip, frameCount);
        phase = (phase + dt * fps) % frameCount;
        const frameIdx = Math.floor(phase);
        const spriteEl = spriteRef.current;
        if (spriteEl && frameIdx !== lastDrawnFrame) {
          lastDrawnFrame = frameIdx;
          const cellW = spriteEl.clientWidth || 120;
          const pos = `${-frameIdx * cellW}px 0px`;
          if (useInkMask) {
            spriteEl.style.maskPosition = pos;
            spriteEl.style.webkitMaskPosition = pos;
          } else {
            spriteEl.style.backgroundPosition = pos;
          }
        }
        const roadEl = roadRef.current;
        if (roadEl && spd > 0) {
          roadOffset = (roadOffset + dt * (34 + spd * 2.4)) % 20;
          roadEl.style.backgroundPosition = `${-roadOffset.toFixed(1)}px 0px`;
        }
      }
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [enabled, isRunning, activeStripFrames, activeStripUrl, isTurboStrip, useInkMask]);

  const cycleVariant = useCallback(() => {
    if (!themeId || variants.length <= 1 || !activeVariant) return;
    const idx = variants.findIndex((v) => v.id === activeVariant.id);
    const next = variants[(idx + 1) % variants.length];
    setPickedVariantId(next.id);
    writeTokenRunnerVariant(themeId, next.id);
    if (liveSpeed <= 0) {
      setPreviewSpeed(44);
      setPreviewUntil(Date.now() + PREVIEW_DURATION_MS);
    }
  }, [themeId, variants, activeVariant, liveSpeed]);

  // Completely hidden (0px) when disabled or idle.
  if (!enabled || !isRunning) return null;

  // Fallback for themes without custom runner sprites: compact live tok/s pill while busy (or brief enabled notice).
  if (!activeVariant) {
    return (
      <div
        data-naru="token-runner-fallback"
        data-state={liveSpeed > 0 ? (isTurbo ? 'turbo' : 'running') : 'preview'}
        className={cn(
          'pointer-events-none flex items-center justify-end px-1',
          hasActivityBar ? 'mb-1' : 'mb-1.5',
        )}
      >
        <span
          className={cn(
            'pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-card/95 px-2.5 py-0.5 text-[11px] font-medium tabular-nums shadow-sm backdrop-blur-sm',
            isTurbo && liveSpeed > 0 ? 'border-primary/40 text-primary' : 'text-muted-foreground',
          )}
        >
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" aria-hidden />
          {liveSpeed > 0 ? (
            <>
              <span data-naru="token-runner-speed">{liveSpeed} tok/s</span>
              {velocity.turnTokens > 0 && (
                <span className="text-muted-foreground/80" data-naru="token-runner-turn">
                  +{formatTokenCount(velocity.turnTokens)}
                </span>
              )}
              {sessionTokens > 0 && (
                <span className="text-muted-foreground/75" data-naru="token-runner-session">
                  · {t('tokenRunner.sessionShort', {
                    count: formatTokenCount(sessionTokens) as unknown as number,
                    defaultValue: 'Session {{count}}',
                  })}
                </span>
              )}
            </>
          ) : (
            <span data-naru="token-runner-preview-label">
              {t('tokenRunner.enabledNotice', { defaultValue: 'Token runner on' })}
            </span>
          )}
        </span>
      </div>
    );
  }

  // Never paint an empty shell before the sprite strip is loaded and decoded.
  if (!activeStrip || !activeStripUrl) return null;

  const variantName = pickLocale(activeVariant.label, i18n.language);
  const spriteRatio = activeStrip.frameWidth / activeStrip.frameHeight;
  const runHeight = 88;
  const runWidth = Math.round(runHeight * spriteRatio);

  const tooltip = variants.length > 1
    ? t('tokenRunner.clickToSwitch', {
      name: variantName,
      defaultValue: '{{name}} · Click to switch runner style',
    })
    : variantName;

  // Active running compact stage: 88px running character + short scrolling road + clean speed pill (no ↻ or × clutter).
  return (
    <div
      data-naru="token-runner"
      data-state={liveSpeed > 0 ? (isTurbo ? 'turbo' : 'running') : 'preview'}
      data-variant={activeVariant.id}
      className={cn(
        'pointer-events-none flex items-end justify-end pr-2',
        hasActivityBar ? 'mb-0.5' : 'mb-1',
      )}
    >
      <div className="pointer-events-auto inline-flex items-end gap-2">
        <button
          type="button"
          onClick={cycleVariant}
          title={tooltip}
          aria-label={tooltip}
          className={cn(
            'group relative flex w-[136px] flex-col items-center justify-end pb-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            variants.length > 1 ? 'cursor-pointer' : 'cursor-default',
          )}
        >
          <div
            ref={spriteRef}
            aria-hidden
            data-ink-mask={useInkMask ? 'true' : 'false'}
            className={cn(
              'relative z-10 shrink-0 transition-transform duration-200',
              variants.length > 1 && 'group-hover:scale-[1.03]',
              useInkMask
                ? 'bg-foreground'
                : 'bg-no-repeat drop-shadow-[0_4px_8px_rgba(30,24,48,0.16)]',
            )}
            style={useInkMask ? {
              width: `${runWidth}px`,
              height: `${runHeight}px`,
              WebkitMaskImage: `url("${activeStripUrl}")`,
              maskImage: `url("${activeStripUrl}")`,
              WebkitMaskSize: `${activeStrip.frames * runWidth}px ${runHeight}px`,
              maskSize: `${activeStrip.frames * runWidth}px ${runHeight}px`,
              WebkitMaskPosition: '0px 0px',
              maskPosition: '0px 0px',
              WebkitMaskRepeat: 'no-repeat',
              maskRepeat: 'no-repeat',
            } : {
              width: `${runWidth}px`,
              height: `${runHeight}px`,
              backgroundImage: `url("${activeStripUrl}")`,
              backgroundSize: `${activeStrip.frames * runWidth}px ${runHeight}px`,
              backgroundPosition: '0px 0px',
              imageRendering: activeVariant.pixelated ? 'pixelated' : 'auto',
            }}
          />
          <div
            ref={roadRef}
            aria-hidden
            className="h-[3px] w-full rounded-full text-primary/60"
            style={{
              backgroundImage: 'repeating-linear-gradient(90deg, currentColor 0 10px, transparent 10px 20px)',
              backgroundSize: '20px 3px',
              WebkitMaskImage: 'linear-gradient(90deg, transparent, black 16%, black 84%, transparent)',
              maskImage: 'linear-gradient(90deg, transparent, black 16%, black 84%, transparent)',
            }}
          />
        </button>

        <div
          className={cn(
            'mb-1.5 inline-flex items-center gap-1.5 rounded-full border bg-card/95 px-2.5 py-1 text-[11.5px] font-semibold tabular-nums shadow-sm backdrop-blur-sm',
            liveSpeed > 0 && isTurbo
              ? 'border-primary/45 text-primary'
              : 'border-border/70 text-foreground/85',
          )}
        >
          <span
            className={cn(
              'h-2 w-2 shrink-0 rounded-full',
              liveSpeed > 0 && isTurbo ? 'animate-ping bg-primary' : 'animate-pulse bg-primary/80',
            )}
            aria-hidden
          />
          {liveSpeed > 0 ? (
            <>
              <span data-naru="token-runner-speed">{liveSpeed} tok/s</span>
              {velocity.turnTokens > 0 && (
                <span className="font-medium text-muted-foreground" data-naru="token-runner-turn">
                  +{formatTokenCount(velocity.turnTokens)}
                </span>
              )}
              {sessionTokens > 0 && (
                <span className="font-medium text-muted-foreground" data-naru="token-runner-session">
                  · {t('tokenRunner.sessionShort', {
                    count: formatTokenCount(sessionTokens) as unknown as number,
                    defaultValue: 'Session {{count}}',
                  })}
                </span>
              )}
            </>
          ) : (
            <span className="font-medium text-muted-foreground" data-naru="token-runner-preview-label">
              {t('tokenRunner.preview', { defaultValue: 'Preview' })}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export default memo(TokenRunnerTrack);
