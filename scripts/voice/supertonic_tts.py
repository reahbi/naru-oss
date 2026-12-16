"""Supertonic 3 (ONNX) TTS backend for naru's voice wrapper.

Lightweight (~99M) multilingual Korean TTS running on CPU/ONNX without competing
for Apple Silicon GPU memory with Qwen3-TTS. Provides crisp, low-emotion Korean
male/female voices (st_m1..st_m5, st_f1..st_f5).
"""

import os
import re
import shutil
import subprocess
import sys
import tempfile

import numpy as np

FFMPEG = os.environ.get("NARU_FFMPEG") or shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"
STREAM_SAMPLE_RATE = 24_000
MAX_CHUNK_CHARS = 180
DEFAULT_STEPS = int(os.environ.get("NARU_SUPERTONIC_STEPS", "8"))

VOICE_MAP = {
    "st_m1": "M1",
    "st_m2": "M2",
    "st_m3": "M3",
    "st_m4": "M4",
    "st_m5": "M5",
    "st_f1": "F1",
    "st_f2": "F2",
    "st_f3": "F3",
    "st_f4": "F4",
    "st_f5": "F5",
}


def log(message):
    print(f"[supertonic-tts] {message}", file=sys.stderr, flush=True)


def is_supertonic_voice(voice):
    return str(voice or "").lower() in VOICE_MAP


def split_chunks(text):
    chunks = []
    for paragraph in (p.strip() for p in text.split("\n")):
        if not paragraph:
            continue
        if len(paragraph) <= MAX_CHUNK_CHARS:
            chunks.append(paragraph)
            continue
        sentences = [s.strip() for s in re.split(r"(?<=[.?!])\s+", paragraph) if s.strip()]
        current = ""
        for sentence in sentences:
            if current and len(current) + len(sentence) + 1 > MAX_CHUNK_CHARS:
                chunks.append(current)
                current = sentence
            else:
                current = f"{current} {sentence}".strip()
        if current:
            chunks.append(current)
    return chunks or [text.strip()]


def load():
    from supertonic import TTS
    return TTS(auto_download=True)


def _extract_audio(wav):
    arr = np.asarray(wav, dtype=np.float32).squeeze()
    if arr.ndim > 1:
        arr = arr[0]
    return arr


def _sample_rate(model):
    for attr in ("sample_rate", "sr"):
        val = getattr(model, attr, None)
        if isinstance(val, (int, float)) and val > 0:
            return int(val)
    return 44_100


def _resample_linear(audio, src_sr, dst_sr):
    if src_sr == dst_sr or len(audio) == 0:
        return audio
    n_out = max(1, int(round(len(audio) * dst_sr / src_sr)))
    x_old = np.linspace(0.0, 1.0, num=len(audio), endpoint=False)
    x_new = np.linspace(0.0, 1.0, num=n_out, endpoint=False)
    return np.interp(x_new, x_old, audio).astype(np.float32)


def _to_pcm16(audio):
    return (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()


def _norm_lang(language):
    base = str(language or "ko").strip().replace("_", "-").lower().split("-")[0]
    if base in ("korean", "ko"):
        return "ko"
    if base in ("english", "en"):
        return "en"
    return base or "ko"


def synthesize(model, text, voice="st_m3", speed=1.3, language="ko"):
    text = text.strip()
    if not text:
        raise ValueError("empty TTS text")
    vname = VOICE_MAP.get(str(voice or "").lower(), "M3")
    lang = _norm_lang(language)
    style = model.get_voice_style(voice_name=vname)
    clamped_speed = max(0.7, min(2.0, float(speed or 1.0)))
    chunks = split_chunks(text)
    sr = _sample_rate(model)
    gap = np.zeros(int(0.28 * sr), dtype=np.float32)
    pieces = []
    for chunk in chunks:
        wav, _ = model.synthesize(
            text=chunk,
            voice_style=style,
            total_steps=DEFAULT_STEPS,
            speed=clamped_speed,
            lang=lang,
        )
        pieces.append(_extract_audio(wav))
        pieces.append(gap)
    speech = np.concatenate(pieces[:-1]) if len(pieces) > 1 else pieces[0]
    with tempfile.TemporaryDirectory(prefix="naru-supertonic.") as tmp:
        wav_path = os.path.join(tmp, "speech.wav")
        mp3_path = os.path.join(tmp, "speech.mp3")
        model.save_audio(speech, wav_path)
        subprocess.run(
            [FFMPEG, "-y", "-loglevel", "error", "-i", wav_path, "-ac", "1", "-codec:a", "libmp3lame", "-b:a", "64k", mp3_path],
            check=True,
        )
        with open(mp3_path, "rb") as handle:
            data = handle.read()
    log(f"voice={vname} chunks={len(chunks)} audio={len(speech) / sr:.1f}s")
    return data


def stream(model, text, voice="st_m3", language="ko"):
    """Yield 24 kHz mono 16-bit PCM sentence by sentence."""
    text = text.strip()
    if not text:
        raise ValueError("empty TTS text")
    vname = VOICE_MAP.get(str(voice or "").lower(), "M3")
    lang = _norm_lang(language)
    style = model.get_voice_style(voice_name=vname)
    sr = _sample_rate(model)
    chunks = split_chunks(text)
    gap = _to_pcm16(np.zeros(int(0.25 * STREAM_SAMPLE_RATE), dtype=np.float32))
    for i, chunk in enumerate(chunks):
        if i:
            yield gap
        wav, _ = model.synthesize(
            text=chunk,
            voice_style=style,
            total_steps=DEFAULT_STEPS,
            speed=1.0,
            lang=lang,
        )
        audio = _resample_linear(_extract_audio(wav), sr, STREAM_SAMPLE_RATE)
        # Emit in ~200 ms slices so the client starts playback smoothly.
        step = STREAM_SAMPLE_RATE // 5
        for pos in range(0, len(audio), step):
            yield _to_pcm16(audio[pos:pos + step])
