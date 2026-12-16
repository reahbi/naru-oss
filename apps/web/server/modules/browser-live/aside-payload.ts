import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * naru (docs/specs/side-view.md §16): how pictures come out of Aside's REPL whole.
 *
 * Aside cuts a call's printed output at 32 KB (seen 2026-12-16, Aside 2.26: every frame in the
 * hub's log was 23.9 KB), and a page's picture printed as base64 is several times that. The
 * JPEG arrived without its end: the side view showed a strip of the page or nothing, blinking with
 * every frame. So only small payloads are printed; a big one is posted by the REPL to this
 * loopback box, which holds it in memory until the call that asked for it takes it. Nothing is
 * written to disk. Where the REPL cannot post, the payload is printed in pieces, a call each.
 */

/** What one call may print in all, below Aside's 32 KB with room for its own lines. */
export const PRINT_BUDGET = 24_000;
export const PART_CHARS = 30_000;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_WAITING = 16;

export class AsideDropbox {
  private server: http.Server | null = null;
  private starting: Promise<string | null> | null = null;
  private readonly waiting = new Map<string, Buffer>();

  /** `http://127.0.0.1:<port>/<secret>/`, or null when it could not open. */
  url(): Promise<string | null> {
    this.starting ??= new Promise((resolve) => {
      const secret = crypto.randomBytes(24).toString('hex');
      const prefix = `/${secret}/`;
      const server = http.createServer((request, response) => {
        const refuse = (status: number) => {
          response.writeHead(status, { connection: 'close' }).end();
          request.destroy();
        };
        if (request.method !== 'POST' || !request.url?.startsWith(prefix)) return refuse(404);
        const key = request.url.slice(prefix.length);
        const parts: Buffer[] = [];
        let size = 0;
        request.on('data', (part: Buffer) => {
          size += part.length;
          if (size > MAX_BYTES) refuse(413);
          else parts.push(part);
        });
        request.on('end', () => {
          if (size > MAX_BYTES) return;
          this.waiting.set(key, Buffer.concat(parts));
          while (this.waiting.size > MAX_WAITING) this.waiting.delete(this.waiting.keys().next().value as string);
          response.writeHead(204).end();
        });
        request.on('error', () => undefined);
      });
      server.once('error', () => resolve(null));
      server.listen(0, '127.0.0.1', () => {
        server.unref();
        resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}${prefix}`);
      });
      this.server = server;
    });
    return this.starting;
  }

  take(key: string): Buffer | null {
    const payload = this.waiting.get(key) ?? null;
    this.waiting.delete(key);
    return payload;
  }

  close(): void {
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
    this.starting = null;
    this.waiting.clear();
  }
}

export const PRINTED = 'NARU_DATA:';
export const POSTED = 'NARU_POSTED:';
export const IN_PARTS = 'NARU_PARTS:';

/** REPL code defining `naruSend(key, buffer)` for one call; `box` null: never post. */
export function payloadHelper(box: string | null): string {
  return `let naruLeft = ${PRINT_BUDGET};
    const naruSend = async (key, data) => {
      const text = data.toString('base64');
      if (text.length <= naruLeft) { naruLeft -= text.length; console.log(${JSON.stringify(PRINTED)} + key + ':' + text); return; }
      const box = ${JSON.stringify(box)};
      if (box) {
        try {
          // The REPL has no AbortSignal: a post that hangs is left behind after 3 s.
          const answer = await Promise.race([fetch(box + key, { method: 'POST', body: data }), sleep(3000)]);
          if (answer && answer.status === 204) { console.log(${JSON.stringify(POSTED)} + key + ':' + data.length); return; }
        } catch {}
      }
      (globalThis.__naruParts ??= {})[key] = text;
      console.log(${JSON.stringify(IN_PARTS)} + key + ':' + text.length);
    };`;
}

/** Prints one piece of a payload left in the REPL; the last one lets it go. */
export function partCode(key: string, from: number, total: number): string {
  const to = Math.min(total, from + PART_CHARS);
  const name = JSON.stringify(key);
  return `console.log(${JSON.stringify(PRINTED)} + ${name} + ':' + (globalThis.__naruParts?.[${name}] ?? '').slice(${from}, ${to}));${to >= total ? ` delete globalThis.__naruParts?.[${name}];` : ''}`;
}
