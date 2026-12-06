/**
 * 기기마다 열린 웹소켓(sec-devices). 허브 쪽 폐기가 그 기기의 소켓(`/ws` · `/secretary` · `/desktop-notifications` …)을 닫는다.
 * 기기 토큰(`dev` 칸)으로 붙은 소켓만 든다 — 옛 토큰 소켓은 기기를 모른다.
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
        try { ws.close(DEVICE_REVOKED_CLOSE, reason); } catch { /* 이미 닫힘 */ }
      }
      byDevice.delete(deviceId);
      return n;
    },
  };
}
export type DeviceSockets = ReturnType<typeof createDeviceSockets>;
