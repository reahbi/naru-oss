import { describe, expect, it } from 'vitest';

import { encodeWav16, recordingToWav16k } from '@/modules/chat/utils/recordingToWav';

// jsdom's Blob has no arrayBuffer(); FileReader reads it.
function readBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

describe('recordingToWav', () => {
  it('writes a 16 kHz mono 16-bit PCM WAV with clipped samples', async () => {
    const blob = encodeWav16(new Float32Array([0, 1, -1, 2, -2, 0.5]));
    expect(blob.type).toBe('audio/wav');
    const bytes = await readBytes(blob);
    const view = new DataView(bytes.buffer);
    const tag = (offset: number) => String.fromCharCode(...bytes.slice(offset, offset + 4));
    expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint32(40, true)).toBe(12);
    expect(bytes.length).toBe(56);
    expect([0, 1, 2, 3, 4, 5].map((i) => view.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32768, 32767, -32768, 16383]);
  });

  it('gives null without Web Audio so the original recording is uploaded', async () => {
    const g = globalThis as Record<string, unknown>;
    const saved = { a: g.AudioContext, o: g.OfflineAudioContext };
    delete g.AudioContext;
    delete g.OfflineAudioContext;
    try {
      expect(await recordingToWav16k(new Blob(['x'], { type: 'audio/webm' }))).toBeNull();
    } finally {
      if (saved.a) g.AudioContext = saved.a;
      if (saved.o) g.OfflineAudioContext = saved.o;
    }
  });
});
