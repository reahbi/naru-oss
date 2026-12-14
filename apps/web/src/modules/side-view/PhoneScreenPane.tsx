import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Circle, Loader2, Play, Power, RefreshCw, RotateCw, Send, Smartphone, Square } from 'lucide-react';

import { api } from '@/shared/api';
import { Button, Input } from '@/shared/ui';

/**
 * naru (T6): live Android phone & AVD emulator screen pane inside SideViewPanel.
 * Supports both physical USB/Wi-Fi adb phones and AVD emulators with direct click-to-tap,
 * drag-to-swipe, hardware navigation buttons, text input, and adaptive frame refresh.
 */

type AndroidDevice = {
  id: string;
  kind: 'physical_usb' | 'physical_wifi' | 'emulator' | 'avd_offline';
  name: string;
  model: string | null;
  status: 'online' | 'offline' | 'unauthorized';
  avdName?: string;
};

type Props = {
  switcher: ReactNode;
  panelTools: ReactNode;
};

export default function PhoneScreenPane({ switcher, panelTools }: Props) {
  const { t } = useTranslation('chat');
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [adbAvailable, setAdbAvailable] = useState(true);
  const [devices, setDevices] = useState<AndroidDevice[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [frameError, setFrameError] = useState<string | null>(null);
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('portrait');
  const [textInput, setTextInput] = useState('');
  const [busy, setBusy] = useState(false);

  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const fastUntilRef = useRef(0);
  const prevBlobRef = useRef<string | null>(null);

  const refreshDevices = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.phoneScreen.status();
      if (!res.ok) return;
      const body = await res.json() as {
        enabled?: boolean;
        adbAvailable?: boolean;
        devices?: AndroidDevice[];
      };
      setEnabled(Boolean(body.enabled));
      setAdbAvailable(body.adbAvailable !== false);
      const list = Array.isArray(body.devices) ? body.devices : [];
      setDevices(list);
      setSelectedId((prev) => {
        if (prev && list.some((d) => d.id === prev)) return prev;
        const online = list.find((d) => d.status === 'online');
        return online?.id || list[0]?.id || '';
      });
    } catch {
      // ignore transient network errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshDevices();
  }, [refreshDevices]);

  const activeDevice = devices.find((d) => d.id === selectedId) ?? null;
  const isOnline = Boolean(activeDevice && activeDevice.status === 'online');

  const fetchFrame = useCallback(async (serial: string) => {
    try {
      const res = await api.phoneScreen.frame(serial);
      if (!res.ok) {
        setFrameError(t('naruSideView.phone.frameFailed', { defaultValue: 'Could not read screen frame.' }));
        return;
      }
      const blob = await res.blob();
      const nextUrl = URL.createObjectURL(blob);
      if (prevBlobRef.current) URL.revokeObjectURL(prevBlobRef.current);
      prevBlobRef.current = nextUrl;
      setFrameUrl(nextUrl);
      setFrameError(null);
    } catch {
      setFrameError(t('naruSideView.phone.frameFailed', { defaultValue: 'Could not read screen frame.' }));
    }
  }, [t]);

  useEffect(() => {
    if (!enabled || !isOnline || !activeDevice) {
      return undefined;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const loop = async () => {
      if (!alive) return;
      if (document.visibilityState === 'visible') {
        await fetchFrame(activeDevice.id);
      }
      if (!alive) return;
      const interval = Date.now() < fastUntilRef.current ? 420 : 1200;
      timer = setTimeout(() => void loop(), interval);
    };
    void loop();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [enabled, isOnline, activeDevice, fetchFrame]);

  useEffect(() => () => {
    if (prevBlobRef.current) URL.revokeObjectURL(prevBlobRef.current);
  }, []);

  const toggleEnabled = async (next: boolean) => {
    setBusy(true);
    try {
      await api.phoneScreen.setEnabled(next);
      setEnabled(next);
      if (next) await refreshDevices();
    } finally {
      setBusy(false);
    }
  };

  const handleBootAvd = async () => {
    if (!activeDevice?.avdName) return;
    setBusy(true);
    try {
      await api.phoneScreen.bootAvd(activeDevice.avdName);
      setTimeout(() => void refreshDevices(), 3000);
    } finally {
      setBusy(false);
    }
  };

  const handleStopEmulator = async () => {
    if (!activeDevice || activeDevice.kind !== 'emulator') return;
    setBusy(true);
    try {
      await api.phoneScreen.stopAvd(activeDevice.id);
      setTimeout(() => void refreshDevices(), 1500);
    } finally {
      setBusy(false);
    }
  };

  const sendInput = async (payload: Record<string, unknown>) => {
    if (!activeDevice || !isOnline) return;
    fastUntilRef.current = Date.now() + 4_000;
    await api.phoneScreen.input(activeDevice.id, payload).catch(() => undefined);
    setTimeout(() => void fetchFrame(activeDevice.id), 220);
  };

  const normCoords = (event: React.PointerEvent<HTMLImageElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height)));
    return { x, y };
  };

  const onImgPointerDown = (event: React.PointerEvent<HTMLImageElement>) => {
    if (event.button !== 0 || !isOnline) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartRef.current = normCoords(event);
  };

  const onImgPointerUp = (event: React.PointerEvent<HTMLImageElement>) => {
    const start = dragStartRef.current;
    dragStartRef.current = null;
    if (!start || !isOnline) return;
    const end = normCoords(event);
    const dist = Math.hypot(end.x - start.x, end.y - start.y);
    if (dist > 0.04) {
      void sendInput({ kind: 'swipe', x1: start.x, y1: start.y, x2: end.x, y2: end.y, durationMs: 260 });
    } else {
      void sendInput({ kind: 'tap', x: end.x, y: end.y });
    }
  };

  const handleSendText = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = textInput.trim();
    if (!value || !isOnline) return;
    setTextInput('');
    await sendInput({ kind: 'type', text: value });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background" data-naru="side-view-phone">
      <header className="flex min-w-0 items-center gap-1.5 border-b border-border px-2.5 py-1.5">
        <Smartphone className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        <span className="truncate text-xs font-semibold text-foreground">
          {t('naruSideView.phone.title', { defaultValue: 'Phone Screen' })}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {switcher}
          {panelTools}
        </div>
      </header>

      {!enabled ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <Smartphone className="h-9 w-9 text-muted-foreground/70" aria-hidden />
          <p className="max-w-xs text-sm font-medium text-foreground">
            {t('naruSideView.phone.enableTitle', { defaultValue: 'Turn on Phone Screen to view and test Android devices here.' })}
          </p>
          <p className="max-w-xs text-xs text-muted-foreground">
            {t('naruSideView.phone.enableDesc', { defaultValue: 'Supports both USB/Wi-Fi phones (adb) and Android AVD emulators. AI tools stay off until turned on.' })}
          </p>
          <Button type="button" size="sm" disabled={busy} onClick={() => void toggleEnabled(true)} data-naru="phone-enable-btn">
            {t('naruSideView.phone.enableBtn', { defaultValue: 'Turn on Phone Screen' })}
          </Button>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1.5 border-b border-border/60 px-2.5 py-1.5">
            <select
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground"
              aria-label={t('naruSideView.phone.selectDevice', { defaultValue: 'Select Android device' })}
            >
              {devices.length === 0 && (
                <option value="">{t('naruSideView.phone.noDevices', { defaultValue: 'No devices found' })}</option>
              )}
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} · {d.kind === 'avd_offline' ? 'AVD (off)' : d.kind === 'emulator' ? 'AVD' : d.kind === 'physical_wifi' ? 'Wi-Fi' : 'USB'}
                </option>
              ))}
            </select>
            {activeDevice?.kind === 'avd_offline' && (
              <Button type="button" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={busy} onClick={() => void handleBootAvd()}>
                <Play className="h-3 w-3" />
                {t('naruSideView.phone.bootAvd', { defaultValue: 'Start' })}
              </Button>
            )}
            {activeDevice?.kind === 'emulator' && isOnline && (
              <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" disabled={busy} onClick={() => void handleStopEmulator()}>
                <Power className="h-3 w-3" />
                {t('naruSideView.phone.stopAvd', { defaultValue: 'Stop' })}
              </Button>
            )}
            {isOnline && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                title={t('naruSideView.phone.rotate', { defaultValue: 'Rotate' })}
                onClick={() => {
                  const next = orientation === 'portrait' ? 'landscape' : 'portrait';
                  setOrientation(next);
                  void sendInput({ kind: 'rotate', orientation: next });
                }}
              >
                <RotateCw className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={() => void refreshDevices()} title={t('naruSideView.reload')}>
              <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
            </Button>
          </div>

          <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/25 p-3">
            {!adbAvailable ? (
              <p className="max-w-xs text-center text-xs text-muted-foreground">
                {t('naruSideView.phone.noAdb', { defaultValue: 'Android adb was not found. Install Android Platform Tools or Android Studio on this computer.' })}
              </p>
            ) : !activeDevice ? (
              <p className="max-w-xs text-center text-xs text-muted-foreground">
                {t('naruSideView.phone.connectHint', { defaultValue: 'Connect an Android phone via USB/Wi-Fi debugging, or create an AVD emulator.' })}
              </p>
            ) : !isOnline ? (
              <div className="flex flex-col items-center gap-2 text-center">
                <p className="text-xs text-muted-foreground">
                  {activeDevice.kind === 'avd_offline'
                    ? t('naruSideView.phone.avdOffline', { defaultValue: 'This emulator is turned off. Press Start above to launch it.' })
                    : t('naruSideView.phone.deviceOffline', { defaultValue: 'Device is offline or waiting for USB debugging approval on the phone.' })}
                </p>
              </div>
            ) : frameUrl ? (
              <img
                src={frameUrl}
                alt={activeDevice.name}
                draggable={false}
                onPointerDown={onImgPointerDown}
                onPointerUp={onImgPointerUp}
                className="max-h-full max-w-full cursor-pointer select-none rounded-xl border border-border shadow-md"
              />
            ) : frameError ? (
              <p className="text-xs text-destructive">{frameError}</p>
            ) : (
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            )}
          </div>

          {isOnline && (
            <div className="space-y-1.5 border-t border-border px-2.5 py-2">
              <form className="flex items-center gap-1.5" onSubmit={(e) => void handleSendText(e)}>
                <Input
                  value={textInput}
                  onChange={(e) => setTextInput(e.target.value)}
                  placeholder={t('naruSideView.phone.typePlaceholder', { defaultValue: 'Type ASCII text into focused phone input…' })}
                  className="h-7 text-xs"
                />
                <Button type="submit" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={!textInput.trim()}>
                  <Send className="h-3 w-3" />
                </Button>
              </form>
              <div className="flex items-center justify-center gap-3">
                <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 px-3 text-xs" onClick={() => void sendInput({ kind: 'button', button: 'back' })}>
                  <ArrowLeft className="h-3.5 w-3.5" />
                  {t('naruSideView.phone.back', { defaultValue: 'Back' })}
                </Button>
                <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 px-3 text-xs" onClick={() => void sendInput({ kind: 'button', button: 'home' })}>
                  <Circle className="h-3.5 w-3.5" />
                  {t('naruSideView.phone.home', { defaultValue: 'Home' })}
                </Button>
                <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 px-3 text-xs" onClick={() => void sendInput({ kind: 'button', button: 'recents' })}>
                  <Square className="h-3.5 w-3.5" />
                  {t('naruSideView.phone.recents', { defaultValue: 'Recents' })}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
