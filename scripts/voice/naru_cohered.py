"""Cohere Transcribe 2 kept in memory, for the voice wrapper (naru_voice_server.py).

  python naru_cohered.py <model id or path> [threads]

Speaks naru-whisperd's pipe protocol so the wrapper drives both the same way:
  start:    reply (0, "ready") once the model is loaded and warmed
  request:  u32 len + language, u32 len + prompt (ignored: the model takes no prompt),
            u32 samples + s16le mono 16 kHz PCM
  reply:    i32 status, u32 len + UTF-8 text, u32 elapsed ms
Runs with the wrapper's venv (requirements.txt, mlx-audio >= 0.6.10) in its own process, so
MLX work here never shares a process with the wrapper's TTS. When the wrapper goes
away stdin closes and this exits. Measured on this Mac (M4 Max, 2026-12-08): 2.5-11 s Korean
clips in about 0.14 s, car-like noise at 5 dB SNR 2.4% CER (whisper large-v3-turbo 16.7%).
"""

import struct
import sys
import time

# The 14 languages the model knows; anything else lets it pick (it then reads short clips worse).
LANGUAGES = {"ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "vi", "zh"}

out, inp = sys.stdout.buffer, sys.stdin.buffer


def reply(status, text, elapsed_ms=0):
    data = text.encode("utf-8")
    out.write(struct.pack("<iI", status, len(data)) + data + struct.pack("<I", elapsed_ms))
    out.flush()


def read(size):
    data = b""
    while len(data) < size:
        piece = inp.read(size - len(data))
        if not piece:
            sys.exit(0)
        data += piece
    return data


def language_code(raw):
    base = (raw or "").strip().replace("_", "-").lower().split("-")[0]
    return base if base in LANGUAGES else None


def main():
    if len(sys.argv) < 2:
        print("usage: naru_cohered.py <model> [threads]", file=sys.stderr)
        sys.exit(2)
    try:
        import numpy as np
        from mlx_audio.stt import load
        model = load(sys.argv[1])
        model.generate(np.zeros(16000, dtype=np.float32), language="ko", transcript_mode="clean")
    except Exception as error:  # noqa: BLE001 - the wrapper falls back to whisper
        reply(1, f"load failed: {error!r}"[:500])
        sys.exit(1)
    reply(0, "ready")
    while True:
        language = read(struct.unpack("<I", read(4))[0]).decode("utf-8", "replace")
        read(struct.unpack("<I", read(4))[0])  # prompt
        samples = struct.unpack("<I", read(4))[0]
        pcm = read(samples * 2)
        started = time.time()
        try:
            audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
            text = model.generate(audio, language=language_code(language), transcript_mode="clean").text if samples else ""
            reply(0, text.strip(), round((time.time() - started) * 1000))
        except Exception as error:  # noqa: BLE001 - one bad clip must not end the process
            reply(1, f"transcribe failed: {error!r}"[:500])


if __name__ == "__main__":
    main()
