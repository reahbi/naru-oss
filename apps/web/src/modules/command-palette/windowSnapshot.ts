/**
 * naru (T1 SnapShots): receives a foreground-window capture from the Electron
 * desktop app (`Alt+Shift+V`) and converts it into a composer attachment File.
 * Never auto-sends; always stages into the composer preview (which persists per
 * draft scope when switching conversations).
 */
export const WINDOW_SNAPSHOT_EVENT = 'naru:window-snapshot';

export type WindowSnapshotPayload = {
  dataUrl: string;
  mimeType?: string;
  appName?: string;
  windowTitle?: string;
  capturedAt?: number;
};

type WindowWithSnapshot = Window & { __naruWindowSnapshot?: WindowSnapshotPayload };

const PENDING_TTL_MS = 30_000;

let pendingSnapshot: { payload: WindowSnapshotPayload; at: number } | null = null;
let activeChatReceivers = 0;

export function registerActiveChatSnapshotReceiver(): () => void {
  activeChatReceivers += 1;
  return () => {
    activeChatReceivers = Math.max(0, activeChatReceivers - 1);
  };
}

export function hasActiveChatSnapshotReceiver(): boolean {
  return activeChatReceivers > 0;
}

export function setPendingWindowSnapshot(payload: WindowSnapshotPayload): void {
  pendingSnapshot = { payload, at: Date.now() };
}

export function takePendingWindowSnapshot(): WindowSnapshotPayload | null {
  const fromWindow = (typeof window !== 'undefined'
    ? (window as WindowWithSnapshot).__naruWindowSnapshot
    : undefined);
  if (fromWindow && Date.now() - (fromWindow.capturedAt ?? Date.now()) <= PENDING_TTL_MS) {
    (window as WindowWithSnapshot).__naruWindowSnapshot = undefined;
    return fromWindow;
  }
  if (!pendingSnapshot) return null;
  if (Date.now() - pendingSnapshot.at > PENDING_TTL_MS) {
    pendingSnapshot = null;
    return null;
  }
  const { payload } = pendingSnapshot;
  pendingSnapshot = null;
  return payload;
}

/** Converts a base64 dataUrl snapshot into a browser File ready for composer upload. */
export function snapshotPayloadToFile(payload: WindowSnapshotPayload): File | null {
  if (!payload?.dataUrl || !payload.dataUrl.startsWith('data:')) return null;
  const comma = payload.dataUrl.indexOf(',');
  if (comma < 0) return null;
  const header = payload.dataUrl.slice(5, comma);
  const mime = payload.mimeType || header.split(';')[0] || 'image/png';
  const base64 = payload.dataUrl.slice(comma + 1);
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const ext = mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : 'png';
    const rawSlug = (payload.appName || 'window')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'window';
    const ts = payload.capturedAt ?? Date.now();
    return new File([bytes], `snapshot-${rawSlug}-${ts}.${ext}`, { type: mime, lastModified: ts });
  } catch {
    return null;
  }
}
