"""Qwen3-TTS (mlx-audio) for naru's voice wrapper. Ported from the bridge
(claude-slack:scripts/local-voice-tts-qwen3.py): same chunking, batch generation,
regeneration of implausible chunks, pause caps and mp3 encoding. Changed for
naru: the model is loaded once and kept by the server (naru_voice_server.py)
instead of loading per request, and synthesize() returns mp3 bytes.
Pipeline: split the script into paragraph chunks -> batch_generate all chunks
at once (much faster than one-by-one on Apple Silicon) -> regenerate chunks
whose length looks truncated or rambling -> cap pauses (Qwen3 pauses at many
word gaps) -> optional atempo -> mp3.
Benchmarks: docs/spikes/2026-10-21-qwen3-tts.md
"""

import os
import re
import subprocess
import sys
import tempfile

import numpy as np
import soundfile as sf

DEFAULT_MODEL = "mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit"
# Pinned snapshot so an upstream re-upload cannot change the voice silently.
DEFAULT_REVISION = "41d3337e8b7f2843a75841595fc14e4b9a7a4b96"
DEFAULT_INSTRUCT = "뉴스 앵커처럼 또렷하고 막힘없이, 문장 중간에서는 쉬지 말고 자연스럽게 이어서 읽어 주세요."
DEFAULT_INSTRUCT_EN = "Speak clearly and naturally like a calm news anchor, with steady flow and no awkward mid-sentence pauses."
LOCALE_TTS_PROFILES = {
    "korean": {
        "voice": "sohee",
        "instruct": DEFAULT_INSTRUCT,
        "min_s_per_100": 7.0,
        "max_s_per_100": 32.0,
    },
    "english": {
        "voice": "ryan",
        "instruct": DEFAULT_INSTRUCT_EN,
        "min_s_per_100": 3.0,
        "max_s_per_100": 18.0,
    },
}
LANG_ALIASES = {
    "ko": "korean",
    "kor": "korean",
    "korean": "korean",
    "en": "english",
    "eng": "english",
    "english": "english",
    "ja": "japanese",
    "japanese": "japanese",
    "zh": "chinese",
    "chinese": "chinese",
}


def normalize_lang_code(language, default="korean"):
    if not language:
        return default
    cleaned = str(language).strip().replace("_", "-").lower()
    if cleaned in LANG_ALIASES:
        return LANG_ALIASES[cleaned]
    base = cleaned.split("-")[0]
    return LANG_ALIASES.get(base, default)


def default_voice_for(language, fallback="sohee"):
    lang_code = normalize_lang_code(language, default="")
    profile = LOCALE_TTS_PROFILES.get(lang_code)
    return profile["voice"] if profile else fallback


def default_instruct_for(language):
    env_override = os.environ.get("NARU_TTS_QWEN3_INSTRUCT")
    if env_override is not None:
        return env_override
    lang_code = normalize_lang_code(language)
    profile = LOCALE_TTS_PROFILES.get(lang_code)
    return profile["instruct"] if profile else DEFAULT_INSTRUCT_EN
FFMPEG = "/opt/homebrew/bin/ffmpeg"
MAX_CHUNK_CHARS = 200
MAX_BATCH = 16
# With between= (the server's /audio/speech), chunks are generated this many at a
# time and between() runs in each gap, so short stream lines wait one group, not
# the whole answer (voice-yield, 2026-11-27; group sizes measured there).
YIELD_GROUP = 2
# mlx-audio 0.6.1 batch_generate decodes the vocoder in 15-token windows with
# only 5 tokens of left context, which turns ~1 s stretches into a low growl.
# 25 tokens of context (as in the tokenizer's own streaming_decode) removes it;
# 100-token windows cost ~2 s more per answer, 300 would cost ~9 s.
DECODE_CHUNK, DECODE_CTX = 100, 25
# Pause caps in seconds at 1.0x: sentence ends, commas, other word gaps.
CAP_SENTENCE, CAP_COMMA, CAP_WORD = 0.5, 0.3, 0.15
SILENCE_DB = -40
HOP_S = 0.01
# Normal Qwen3 Korean output is ~13-22 s per 100 chars; outside this band the
# chunk was most likely cut short or started rambling.
MIN_S_PER_100, MAX_S_PER_100 = 7.0, 32.0


def log(message):
    print(f"[qwen3-tts] {message}", file=sys.stderr, flush=True)


def split_sentences(paragraph):
    return [s.strip() for s in re.split(r"(?<=[.?!])\s+", paragraph) if s.strip()]


def make_chunks(text):
    chunks = []
    for paragraph in (p.strip() for p in text.split("\n")):
        if not paragraph:
            continue
        if len(paragraph) <= MAX_CHUNK_CHARS:
            chunks.append(paragraph)
            continue
        sentences = split_sentences(paragraph)
        pieces = max(1, -(-len(paragraph) // MAX_CHUNK_CHARS))
        target = len(paragraph) / pieces
        current = ""
        for sentence in sentences:
            if current and len(current) + len(sentence) > target * 1.15:
                chunks.append(current)
                current = sentence
            else:
                current = f"{current} {sentence}".strip()
        if current:
            chunks.append(current)
    return chunks


def plausible(audio, sr, chunk, lang_code="korean"):
    profile = LOCALE_TTS_PROFILES.get(lang_code)
    lo = profile["min_s_per_100"] if profile else MIN_S_PER_100
    hi = profile["max_s_per_100"] if profile else MAX_S_PER_100
    seconds_per_100 = len(audio) / sr / max(len(chunk), 1) * 100
    return lo <= seconds_per_100 <= hi


def use_reference_decode(model):
    decode = model._decode_generated_codes
    model._decode_generated_codes = lambda codes, **_: decode(
        codes, decode_chunk=DECODE_CHUNK, decode_ctx=DECODE_CTX
    )


def generate(model, chunks, voice, instruct, between=None, lang_code="korean"):
    audios = [None] * len(chunks)
    group = YIELD_GROUP if between else MAX_BATCH
    for start in range(0, len(chunks), group):
        if start and between:
            between()
        batch = chunks[start:start + group]
        kwargs = dict(texts=batch, voices=[voice] * len(batch), lang_code=lang_code, stream=False)
        if instruct:
            kwargs["instructs"] = [instruct] * len(batch)
        for result in model.batch_generate(**kwargs):
            audios[start + result.sequence_idx] = np.array(result.audio, dtype=np.float32)
    return audios


def envelope(audio, hop):
    usable = len(audio) // hop * hop
    return np.abs(audio[:usable]).reshape(-1, hop).max(axis=1)


def cap_pauses(audio, sr, chunk):
    """Trim edge silence and shorten internal pauses by rank."""
    hop = int(sr * HOP_S)
    env = envelope(audio, hop)
    threshold = 10 ** (SILENCE_DB / 20)
    voiced = np.where(env > threshold)[0]
    if len(voiced) == 0:
        return audio
    first, last = voiced[0], voiced[-1] + 1
    runs = []
    i = first
    while i < last:
        if env[i] <= threshold:
            j = i
            while j < last and env[j] <= threshold:
                j += 1
            if (j - i) * HOP_S >= 0.08:
                runs.append((i, j))
            i = j
        else:
            i += 1
    sentence_breaks = len(re.findall(r"[.?!]", chunk.rstrip(".?! ")))
    comma_breaks = chunk.count(",")
    caps = {}
    for rank, run in enumerate(sorted(runs, key=lambda r: r[1] - r[0], reverse=True)):
        if rank < sentence_breaks:
            caps[run] = CAP_SENTENCE
        elif rank < sentence_breaks + comma_breaks:
            caps[run] = CAP_COMMA
        else:
            caps[run] = CAP_WORD
    out = []
    position = first * hop
    for start, end in runs:
        out.append(audio[position:start * hop])
        keep = min((end - start) * HOP_S, caps[(start, end)])
        out.append(np.zeros(int(keep * sr), dtype=np.float32))
        position = end * hop
    out.append(audio[position:last * hop])
    return np.concatenate(out)


def load(model_name=None, revision=None):
    from mlx_audio.tts.utils import load_model

    model_name = model_name or os.environ.get("NARU_TTS_QWEN3_MODEL") or DEFAULT_MODEL
    revision = revision or os.environ.get("NARU_TTS_QWEN3_REVISION") or DEFAULT_REVISION
    model = load_model(model_name, revision=revision if model_name == DEFAULT_MODEL else None)
    use_reference_decode(model)
    return model


def synthesize(model, text, voice=None, speed=1.0, instruct=None, between=None, language="korean"):
    """Synthesize speech for `text` as mp3 bytes (mono, 64 kbps).

    between: called between chunk groups (see YIELD_GROUP), e.g. to let other work run.
    """
    text = text.strip()
    if not text:
        raise ValueError("empty TTS text")
    lang_code = normalize_lang_code(language)
    voice = (voice or default_voice_for(lang_code)).lower()
    instruct = instruct if instruct is not None else default_instruct_for(lang_code)
    sr = model.sample_rate
    chunks = make_chunks(text)
    audios = generate(model, chunks, voice, instruct, between, lang_code=lang_code)
    retry = [i for i, (a, c) in enumerate(zip(audios, chunks)) if not plausible(a, sr, c, lang_code=lang_code)]
    if retry:
        log(f"regenerating {len(retry)} chunk(s) with implausible length: {retry}")
        if between:
            between()
        for i, audio in zip(retry, generate(model, [chunks[i] for i in retry], voice, instruct, between, lang_code=lang_code)):
            if plausible(audio, sr, chunks[i], lang_code=lang_code):
                audios[i] = audio
    gap = np.zeros(int(CAP_SENTENCE * sr), dtype=np.float32)
    pieces = []
    for audio, chunk in zip(audios, chunks):
        pieces += [cap_pauses(audio, sr, chunk), gap]
    speech = np.concatenate(pieces[:-1])
    with tempfile.TemporaryDirectory(prefix="naru-qwen3-tts.") as tmp:
        wav_path = os.path.join(tmp, "speech.wav")
        mp3_path = os.path.join(tmp, "speech.mp3")
        sf.write(wav_path, speech, sr)
        command = [FFMPEG, "-y", "-loglevel", "error", "-i", wav_path]
        if abs(speed - 1.0) > 1e-3:
            command += ["-filter:a", f"atempo={speed}"]
        command += ["-ac", "1", "-codec:a", "libmp3lame", "-b:a", "64k", mp3_path]
        subprocess.run(command, check=True)
        with open(mp3_path, "rb") as handle:
            data = handle.read()
    log(f"chunks={len(chunks)} audio={len(speech) / sr / speed:.1f}s")
    return data


# --- Streaming (tts-stream, 2026-11-21) -------------------------------------
# The phone hears the first sound ~150 ms after the request instead of after the
# whole answer is rendered (P0 tts-fast: 24 sentences, first chunk p50 156 ms /
# p90 212 ms, real-time factor 2.7 on the hub Mac). Trade-offs against
# synthesize(): no batch across paragraphs, no regeneration of implausible
# chunks and no pause caps (they need the whole chunk), and no atempo — the
# player applies the speed (Android AudioTrack PlaybackParams keeps the pitch).
STREAM_INTERVAL_S = float(os.environ.get("NARU_TTS_STREAM_INTERVAL", "0.32"))
STREAM_GAP_S = 0.35


def to_pcm16(audio):
    return (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()


def stream(model, text, voice=None, instruct=None, interval=STREAM_INTERVAL_S, language="korean"):
    """Yield mono 16-bit little-endian PCM at model.sample_rate, chunk by chunk.

    Leading silence of the first chunk is dropped (Qwen3 starts with ~90 ms of it),
    sentences inside a paragraph stay in one generate() call, paragraphs are
    separated by a fixed gap.
    """
    text = text.strip()
    if not text:
        raise ValueError("empty TTS text")
    lang_code = normalize_lang_code(language)
    voice = (voice or default_voice_for(lang_code)).lower()
    instruct = instruct if instruct is not None else default_instruct_for(lang_code)
    sr = model.sample_rate
    threshold = 10 ** (SILENCE_DB / 20)
    started = False
    for n, chunk in enumerate(make_chunks(text)):
        if n:
            yield to_pcm16(np.zeros(int(STREAM_GAP_S * sr), dtype=np.float32))
        for result in model.generate(text=chunk, voice=voice, instruct=instruct or None,
                                     lang_code=lang_code, stream=True, streaming_interval=interval):
            audio = np.array(result.audio, dtype=np.float32)
            if not started:
                voiced = np.where(np.abs(audio) > threshold)[0]
                if len(voiced) == 0:
                    continue
                audio = audio[max(0, voiced[0] - int(0.02 * sr)):]
                started = True
            yield to_pcm16(audio)
