/**
 * naru (M13, docs/specs/browser-login.md §6.2): "sending + latest-1 slot"
 * backpressure for live browser frames. The idea comes from steel-dev/steel-browser
 * (Apache-2.0); this is naru's own code, nothing was copied.
 *
 * At most one frame is on its way to a socket. A frame that arrives while one is
 * still being written overwrites the single waiting slot, so a slow link (phone on
 * LTE, a remote computer through the hub) always gets the newest picture next and
 * memory never holds more than two frames per viewer.
 */
export type FrameSink = {
  /** Writes one binary message; `done` runs once it has left the process (ws `send` callback). */
  send(data: Buffer, done: (error?: Error) => void): void;
  /** Whether the sink can still take data (an open socket). */
  isOpen(): boolean;
};

export class LatestFrameSender {
  private sending = false;
  private waiting: Buffer | null = null;
  sent = 0;
  dropped = 0;
  bytes = 0;

  constructor(private readonly sink: FrameSink) {}

  /** Queues a frame; returns false when it replaced a frame that never went out. */
  push(frame: Buffer): boolean {
    if (!this.sink.isOpen()) return false;
    if (this.sending) {
      const replaced = this.waiting !== null;
      if (replaced) this.dropped += 1;
      this.waiting = frame;
      return !replaced;
    }
    this.write(frame);
    return true;
  }

  get busy(): boolean {
    return this.sending;
  }

  get hasWaiting(): boolean {
    return this.waiting !== null;
  }

  /** Forgets the waiting frame (the viewer switched tabs or left). */
  clear(): void {
    this.waiting = null;
  }

  private write(frame: Buffer): void {
    this.sending = true;
    this.sent += 1;
    this.bytes += frame.length;
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      this.sending = false;
      const next = this.waiting;
      this.waiting = null;
      if (next && this.sink.isOpen()) this.write(next);
    };
    try {
      this.sink.send(frame, done);
    } catch {
      done();
    }
  }
}
