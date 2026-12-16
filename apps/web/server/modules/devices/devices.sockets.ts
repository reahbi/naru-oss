/**
 * The websockets open per device (sec-devices). Revoking on the hub closes that device's sockets (`/ws`, `/secretary`, `/desktop-notifications` …).
 * Only sockets attached with a device token (the `dev` claim) are held; a socket on an old token knows no device.
 */

type Closable = { close(code?: number, reason?: string): void; once(event: 'close', fn: () => void): unknown };

export const DEVICE_REVOKED_CLOSE = 4401;

export function createDeviceSockets() {
  const byDevice = new Map<string, Set<Closable>>();
  return {
    track(deviceId: string | null | undefined, ws: Closable): void {
      if (!deviceId) return;
      let set = byDevice.get(deviceId);
      if (!set) byDevice.set(deviceId, (set = new Set()));
      set.add(ws);
      ws.once('close', () => {
        set!.delete(ws);
        if (!set!.size) byDevice.delete(deviceId);
      });
    },
    count: (deviceId: string): number => byDevice.get(deviceId)?.size ?? 0,
    close(deviceId: string, reason: string): number {
      const set = byDevice.get(deviceId);
      if (!set) return 0;
      const n = set.size;
      for (const ws of [...set]) {
        try { ws.close(DEVICE_REVOKED_CLOSE, reason); } catch { /* already closed */ }
      }
      byDevice.delete(deviceId);
      return n;
    },
  };
}
export type DeviceSockets = ReturnType<typeof createDeviceSockets>;
