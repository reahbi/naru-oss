/**
 * naru (win-voice, 2026-12-02): dictation is sent as 16 kHz mono 16-bit WAV.
 *
 * whisper.cpp's own server (the Windows voice engine, scripts/naru-voice-windows.ps1)
 * reads only WAV/MP3/FLAC, not the browser's webm/opus, and there is no ffmpeg on a
 * fresh Windows PC. The Mac voice wrapper already skips ffmpeg for this exact format
 * (the phone app sends it), and OpenAI-compatible backends accept WAV too.
 * The voice proxy also reads the length from this header to size whisper's audio
 * context for short clips (server voice.service `fitAudioContext`).
 */

export const WAV_SAMPLE_RATE = 16_000;
/** Longer recordings stay in their compressed format (WAV is 32 KB a second; the upload limit is 25 MB). */
const MAX_WAV_SECONDS = 600;

/** PCM samples (-1..1, mono, 16 kHz) as a 16-bit WAV file. */
export function encodeWav16(samples: Float32Array, sampleRate = WAV_SAMPLE_RATE): Blob {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

type AudioContextCtor = new () => BaseAudioContext & { close?: () => Promise<void> };
type OfflineCtor = new (channels: number, length: number, sampleRate: number) => OfflineAudioContext;

/**
 * Decodes a recording and resamples it to 16 kHz mono WAV. Null when the browser
 * cannot (no Web Audio, a format it cannot decode, too long): the caller then
 * uploads the original recording as before.
 */
export async function recordingToWav16k(recording: Blob): Promise<Blob | null> {
  const g = globalThis as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor; OfflineAudioContext?: OfflineCtor };
  const Ctx = g.AudioContext ?? g.webkitAudioContext;
  const Offline = g.OfflineAudioContext;
  if (!Ctx || !Offline) return null;
  const ctx = new Ctx();
  try {
    const decoded = await ctx.decodeAudioData(await recording.arrayBuffer());
    if (!decoded.duration || decoded.duration > MAX_WAV_SECONDS) return null;
    const length = Math.max(1, Math.ceil(decoded.duration * WAV_SAMPLE_RATE));
    const offline = new Offline(1, length, WAV_SAMPLE_RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded; // multi-channel input is down-mixed to the mono destination
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    return encodeWav16(rendered.getChannelData(0));
  } catch {
    return null;
  } finally {
    void ctx.close?.().catch(() => {});
  }
}
