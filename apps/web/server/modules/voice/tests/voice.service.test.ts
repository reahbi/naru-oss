import assert from 'node:assert/strict';
import test from 'node:test';

import { createVoiceService, dropRepeatedSegments, fitAudioContext, wavSeconds } from '../voice.service.js';

const defaults = {
  baseUrl: 'https://voice.example/v1',
  apiKey: 'server-key',
  sttModel: 'whisper-1',
  ttsModel: 'tts-1',
  ttsVoice: 'alloy',
};

test('reports whether the server-controlled backend is configured', () => {
  const service = createVoiceService({
    defaults: { ...defaults, baseUrl: '' },
    timeoutMs: 1_000,
    fetchBackend: async () => {
      throw new Error('fetch should not run');
    },
  });

  assert.deepEqual(service.getHealth(), { configured: false, speech: false });
});

test('reports a dictation-only backend (VOICE_TTS=off) as not reading aloud', () => {
  const make = (speech?: boolean) => createVoiceService({ defaults, timeoutMs: 1_000, speech, fetchBackend: async () => new Response('') });
  assert.deepEqual(make().getHealth(), { configured: true, speech: true });
  assert.deepEqual(make(false).getHealth(), { configured: true, speech: false });
});

test('transcribes with injected fetch and request-level credential/model overrides', async () => {
  let requestedUrl = '';
  let requestedOptions: RequestInit | undefined;
  const service = createVoiceService({
    defaults,
    timeoutMs: 1_000,
    fetchBackend: async (url, options) => {
      requestedUrl = url;
      requestedOptions = options;
      return new Response(JSON.stringify({ text: 'hello' }), { status: 200 });
    },
  });

  const result = await service.transcribe({
    audio: {
      bytes: Buffer.from('audio'),
      mimeType: 'audio/webm',
      fileName: 'recording.webm',
    },
    overrides: { apiKey: 'request-key', sttModel: 'custom-whisper' },
  });

  assert.deepEqual(result, { ok: true, value: { text: 'hello' } });
  assert.equal(requestedUrl, 'https://voice.example/v1/audio/transcriptions');
  assert.ok(requestedOptions, 'fetchBackend should receive request options');
  assert.equal((requestedOptions.headers as Record<string, string>).Authorization, 'Bearer request-key');
  assert.equal((requestedOptions.body as FormData).get('model'), 'custom-whisper');
});

test('forwards the explicit TTS format and maps backend authentication failures', async () => {
  let requestBody = '';
  const service = createVoiceService({
    defaults,
    timeoutMs: 1_000,
    fetchBackend: async (_url, options) => {
      requestBody = String(options.body);
      return new Response('unauthorized', { status: 401 });
    },
  });

  const result = await service.synthesizeSpeech({
    text: 'Read this',
    overrides: { ttsFormat: 'wav' },
  });

  assert.deepEqual(JSON.parse(requestBody), {
    model: 'tts-1',
    voice: 'alloy',
    input: 'Read this',
    response_format: 'wav',
  });
  assert.deepEqual(result, {
    ok: false,
    status: 502,
    error: 'Voice backend rejected the request (check the API key).',
  });
});

test('blocks link-local metadata destinations before calling the fetch adapter', async () => {
  let fetchCalls = 0;
  const service = createVoiceService({
    defaults: { ...defaults, baseUrl: 'http://169.254.169.254/latest' },
    timeoutMs: 1_000,
    fetchBackend: async () => {
      fetchCalls += 1;
      return new Response();
    },
  });

  const result = await service.synthesizeSpeech({ text: 'hello', overrides: {} });

  assert.deepEqual(result, { ok: false, status: 400, error: 'Invalid voice backend URL.' });
  assert.equal(fetchCalls, 0);
});

/** A 16 kHz mono 16-bit WAV of `seconds` silence (header as the browser's recordingToWav writes it). */
function wav16k(seconds: number, extraChunk = false): Buffer {
  const samples = Math.round(seconds * 16_000);
  const extra = extraChunk ? Buffer.concat([Buffer.from('LIST'), Buffer.from([3, 0, 0, 0]), Buffer.from('abc\0')]) : Buffer.alloc(0);
  const header = Buffer.alloc(36);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(28 + extra.length + 8 + samples * 2, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  const data = Buffer.alloc(8);
  data.write('data', 0, 'ascii');
  data.writeUInt32LE(samples * 2, 4);
  return Buffer.concat([header, extra, data, Buffer.alloc(samples * 2)]);
}

test('reads a WAV length from its header, skipping other chunks; null for other formats', () => {
  assert.equal(wavSeconds(wav16k(7.25)), 7.25);
  assert.equal(wavSeconds(wav16k(2, true)), 2);
  assert.equal(wavSeconds(Buffer.from('not a wav file at all, just some webm bytes here..')), null);
  assert.equal(wavSeconds(Buffer.alloc(10)), null);
});

test('sizes whisper audio_ctx for short clips only', () => {
  // Measured on the Windows engine: 1-8 s clips at these sizes gave the full-context text, 3x faster.
  assert.equal(fitAudioContext(7.29), 512);
  assert.equal(fitAudioContext(8.28), 576);
  assert.equal(fitAudioContext(1), 512);
  assert.equal(fitAudioContext(10), 640);
  assert.equal(fitAudioContext(10.5), null);
  assert.equal(fitAudioContext(19), null);
  assert.equal(fitAudioContext(null), null);
  assert.equal(fitAudioContext(0), null);
});

test('sends audio_ctx to a whisper.cpp backend for a short WAV, never otherwise', async () => {
  const bodies: FormData[] = [];
  const make = (fitContext: boolean) => createVoiceService({
    defaults,
    timeoutMs: 1_000,
    fitContext,
    fetchBackend: async (_url, options) => {
      bodies.push(options.body as FormData);
      return new Response(JSON.stringify({ text: ' 지금 서버 다시 켜줘.\n 지금 서버 다시 켜줘.\n' }), { status: 200 });
    },
  });
  const wav = { bytes: wav16k(7.29), mimeType: 'audio/wav', fileName: 'recording.wav' };
  const overrides = {};

  // The repeat a cut context produced (2 s clip at 384 frames) is dropped only when audio_ctx was sent.
  assert.deepEqual(await make(true).transcribe({ audio: wav, overrides }), { ok: true, value: { text: ' 지금 서버 다시 켜줘.\n' } });
  await make(true).transcribe({ audio: { ...wav, bytes: wav16k(19) }, overrides });
  await make(true).transcribe({ audio: { bytes: Buffer.from('webm'), mimeType: 'audio/webm', fileName: 'recording.webm' }, overrides });
  assert.deepEqual(await make(false).transcribe({ audio: wav, overrides }), { ok: true, value: { text: ' 지금 서버 다시 켜줘.\n 지금 서버 다시 켜줘.\n' } });

  assert.deepEqual(bodies.map((body) => body.get('audio_ctx')), ['512', null, null, null]);
});

test('drops only exact back-to-back repeated segments', () => {
  assert.equal(dropRepeatedSegments(' 가.\n 가.\n 나.\n'), ' 가.\n 나.\n');
  assert.equal(dropRepeatedSegments(' 가.\n 나.\n 가.\n'), ' 가.\n 나.\n 가.\n');
  assert.equal(dropRepeatedSegments(' 네 네.\n'), ' 네 네.\n');
});

test('removes leading and inline Korean fillers for both desktop composer and phone transcriptions', async () => {
  const prevSettings = process.env.NARU_DICTATION_SETTINGS;
  process.env.NARU_DICTATION_SETTINGS = '/nonexistent-naru-dictation-settings-for-test.json';
  try {
    const service = createVoiceService({
      defaults,
      timeoutMs: 1_000,
      fetchBackend: async () => new Response(JSON.stringify({ text: '어, 한글 입력할 때 어... 계속 들어가' }), { status: 200 }),
    });
    const audio = {
      bytes: Buffer.from('audio'),
      mimeType: 'audio/wav',
      fileName: 'recording.wav',
    };

    assert.deepEqual(
      await service.transcribe({ audio, overrides: { source: 'composer' } }),
      { ok: true, value: { text: '한글 입력할 때 계속 들어가' } },
    );
    assert.deepEqual(
      await service.transcribe({ audio, overrides: {} }),
      { ok: true, value: { text: '한글 입력할 때 계속 들어가' } },
    );
    assert.deepEqual(
      await service.transcribe({ audio, overrides: { source: 'phone' } }),
      { ok: true, value: { text: '한글 입력할 때 계속 들어가' } },
    );
  } finally {
    if (prevSettings === undefined) delete process.env.NARU_DICTATION_SETTINGS;
    else process.env.NARU_DICTATION_SETTINGS = prevSettings;
  }
});
