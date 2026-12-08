"""naru voice wrapper (M5): OpenAI-compatible speech endpoints on this Mac.

  POST /v1/audio/transcriptions  multipart `file` (+ `language`, `prompt`) -> {"text": ...}
                                 whisper.cpp with the model kept in memory (naru-whisperd,
                                 built from naru_whisperd.c); ffmpeg only when the upload is not
                                 already 16 kHz mono 16-bit WAV (the Android app sends that).
                                 Same text as one whisper-cli run. Falls back to whisper-cli
                                 per request if the child cannot run (NARU_STT_RESIDENT=0 too).
  POST /v1/audio/speech          JSON {"input", "voice"?, "speed"?} -> audio/mpeg
                                 Qwen3-TTS (qwen3_tts.py), voice Sohee by default
  POST /v1/audio/speech/stream   JSON {"input", "voice"?} -> audio/L16 (raw mono s16le,
                                 rate in X-Sample-Rate), written as it is generated.
                                 No speed: the player applies it (draft, tts-stream)
  POST /v1/audio/warm            -> {"ttsLoaded", "sttResident", "ms"}: load the TTS model now and
                                 make sure the STT child runs (the secretary calls it on the wake word,
                                 sec-ws) so the first answer does not wait for model loading
  GET  /health

CloudCLI's voice module talks to it through VOICE_API_BASE_URL=http://127.0.0.1:3011/v1.
It listens on 127.0.0.1 only. Requests that came through `tailscale serve` (they carry
Tailscale headers) must be from an owner login (NARU_OWNER_LOGINS), so another naru
computer on the tailnet can use it (multi-machine: engines run on the Mac only).
The TTS model stays loaded and is dropped after NARU_TTS_IDLE_UNLOAD_S of no use.
Run with the Python that has mlx-audio (scripts/naru-voice-launchd.sh).
"""

import atexit
import contextlib
import gc
import json
import os
import re
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
from email.parser import BytesParser
from email.policy import HTTP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

HOST = "127.0.0.1"
PORT = int(os.environ.get("NARU_VOICE_PORT", "3011"))
FFMPEG = os.environ.get("NARU_FFMPEG", "/opt/homebrew/bin/ffmpeg")
WHISPER = os.environ.get("NARU_WHISPER_CLI", "/opt/homebrew/bin/whisper-cli")
STT_MODEL = os.environ.get("NARU_STT_MODEL_PATH", os.path.expanduser("~/models/whisper/ggml-large-v3-turbo.bin"))
WHISPERD = os.environ.get("NARU_WHISPERD", os.path.join(os.path.dirname(os.path.abspath(__file__)), "naru-whisperd"))
STT_RESIDENT = os.environ.get("NARU_STT_RESIDENT", "1") != "0"
STT_THREADS = os.environ.get("NARU_STT_THREADS", "8")
STT_START_TIMEOUT_S = float(os.environ.get("NARU_STT_START_TIMEOUT_S", "60"))
STT_LANGUAGE = os.environ.get("NARU_STT_LANGUAGE", "ko")
STT_PROMPT_KO = "한국어 받아쓰기. 개발/코딩 용어와 고유명사를 그대로 보존한다."
STT_PROMPT_EN = "English dictation. Preserve software development, coding terms, and proper nouns verbatim."
LOCALE_STT_PROMPTS = {"ko": STT_PROMPT_KO, "en": STT_PROMPT_EN}
STT_PROMPT = os.environ.get("NARU_STT_PROMPT")
TTS_VOICE = os.environ.get("NARU_TTS_VOICE", "sohee")
TTS_TONE = os.environ.get("NARU_TTS_TONE", "calm")
LOCALE_TTS_VOICES = {"ko": "sohee", "korean": "sohee", "en": "ryan", "english": "ryan"}
TTS_SPEED = float(os.environ.get("NARU_TTS_SPEED", "1.3"))
TTS_MAX_CHARS = int(os.environ.get("NARU_TTS_MAX_CHARS", "20000"))
IDLE_UNLOAD_S = int(os.environ.get("NARU_TTS_IDLE_UNLOAD_S", "900"))
MAX_UPLOAD = 25 * 1024 * 1024
OWNERS = {s.strip().lower() for s in os.environ.get("NARU_OWNER_LOGINS", "").split(",") if s.strip()}
QWEN3_VOICES = {"sohee", "vivian", "serena", "uncle_fu", "dylan", "eric", "ryan", "aiden", "ono_anna"}
TONE_INSTRUCTS = {
    "calm": "감정 기복 없이 차분하고 담백하게, 조금 낮은 톤으로 안정적이고 또렷하게 말해 주세요.",
    "dry": "감정을 빼고 건조하고 간결하게, 안내 방송처럼 일정한 톤으로 또렷하게 읽어 주세요.",
    "soft": "부드럽고 조용한 비서처럼 편안하고 차분하게 말해 주세요.",
    "crisp": "뉴스 앵커처럼 또렷하고 막힘없이, 문장 중간에서는 쉬지 말고 자연스럽게 이어서 읽어 주세요.",
}

_tts_lock = threading.Lock()
_tts_model = None
_tts_last_used = 0.0
_st_lock = threading.Lock()
_st_model = None
# Stream requests waiting for _tts_lock. A long /audio/speech steps aside for them
# between chunk groups: its mp3 took 80-90 s and short lines missed the phone's
# deadline behind it (voice-yield, 2026-11-27).
_tts_waiting = 0
_tts_waiting_lock = threading.Lock()


def log(message):
    print(f"[naru-voice] {time.strftime('%H:%M:%S')} {message}", file=sys.stderr, flush=True)


def tts_model():
    global _tts_model
    if _tts_model is None:
        import qwen3_tts
        started = time.time()
        _tts_model = qwen3_tts.load()
        log(f"tts model loaded in {time.time() - started:.1f}s")
    return _tts_model


def supertonic_model():
    global _st_model
    if _st_model is None:
        import supertonic_tts
        started = time.time()
        _st_model = supertonic_tts.load()
        log(f"supertonic model loaded in {time.time() - started:.1f}s")
    return _st_model


def _resolve_tts_instruct(request, lang_code):
    if lang_code != "korean":
        return None
    tone = str(request.get("tone") or "").strip().lower()
    if tone in TONE_INSTRUCTS:
        return TONE_INSTRUCTS[tone]
    return TONE_INSTRUCTS.get(TTS_TONE)


def unload_when_idle():
    global _tts_model
    while True:
        time.sleep(60)
        with _tts_lock:
            if _tts_model is not None and time.time() - _tts_last_used > IDLE_UNLOAD_S:
                _tts_model = None
                gc.collect()
                log("tts model unloaded (idle)")


@contextlib.contextmanager
def stream_turn():
    """_tts_lock for a stream request, counted in _tts_waiting until it is ours."""
    global _tts_waiting
    with _tts_waiting_lock:
        _tts_waiting += 1
    try:
        _tts_lock.acquire()
    finally:
        with _tts_waiting_lock:
            _tts_waiting -= 1
    try:
        yield
    finally:
        _tts_lock.release()


def yield_to_streams():
    """Run by a long synthesize() between chunk groups, holding _tts_lock: waiting streams go first."""
    global _tts_last_used
    if not _tts_waiting:
        return
    _tts_last_used = time.time()  # the idle unloader must not drop the model in the gap
    _tts_lock.release()
    try:
        while _tts_waiting:
            time.sleep(0.01)
    finally:
        _tts_lock.acquire()


def warm_tts():
    """A voice message usually gets a spoken answer: load the TTS model while Claude works."""
    def run():
        global _tts_last_used
        with _tts_lock:
            try:
                tts_model()
                _tts_last_used = time.time()
            except Exception as error:  # noqa: BLE001
                log(f"tts warm-up failed: {error!r}")
    threading.Thread(target=run, daemon=True).start()


_PLAIN = re.compile(r"[^0-9A-Za-z\uac00-\ud7a3]+")
ECHO_COVER = float(os.environ.get("NARU_STT_ECHO_COVER", "0.6"))


def _plain(text):
    return _PLAIN.sub("", (text or "").lower())


def _echoes(part, prompt_plain):
    """Is this piece of the transcript just the prompt read back?

    Scored by how much of the piece is covered by runs of 2+ characters that
    occur in the prompt, not by an in-order diff: the echo often repeats one
    prompt word over and over ("서버, 서버, 서버, 서버"), which an alignment
    can only credit once.
    """
    plain = _plain(part)
    if len(plain) < 4:
        return False
    covered = index = 0
    while index < len(plain):
        run = 0
        while index + run < len(plain) and plain[index:index + run + 1] in prompt_plain:
            run += 1
        if run >= 2:
            covered += run
            index += run
        else:
            index += 1
    return covered >= len(plain) * ECHO_COVER


def drop_prompt_echo(text, prompt):
    """Drop the prompt when whisper reads it back instead of transcribing.

    whisper takes `--prompt` as text to continue, so audio holding no speech —
    road and engine noise from the Android app's drive mode — is often decoded
    as the prompt itself, and that lands in naru as if the user had said it
    (reproduced 2026-11-01: brown noise at 0.05/0.2/0.5 gave "개발/코딩 용어와
    고유명사를 보존한다"; the same clips without a prompt gave unrelated
    hallucinations). Only leading and trailing pieces are weighed, so a real
    sentence keeps whatever echo got stuck to its front or back.
    """
    prompt_plain = _plain(prompt)
    if not prompt_plain or not text.strip():
        return text
    parts = [part for part in re.split(r"(?<=[.!?\u2026\u3002])\s+", text.strip()) if part]
    while parts and _echoes(parts[0], prompt_plain):
        parts.pop(0)
    while parts and _echoes(parts[-1], prompt_plain):
        parts.pop()
    return " ".join(parts)


def is_whisper_wav(data):
    """Is this already what whisper reads: PCM 16-bit, mono, 16 kHz WAV?

    Then ffmpeg would copy the samples unchanged, so it is skipped (about 50 ms).
    The chunks are walked rather than assuming a 44-byte header.
    """
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        return False
    offset, fmt_ok = 12, False
    while offset + 8 <= len(data):
        chunk, size = data[offset:offset + 4], struct.unpack_from("<I", data, offset + 4)[0]
        body = offset + 8
        if chunk == b"fmt ":
            if size < 16 or body + 16 > len(data):
                return False
            audio_format, channels, rate, _, _, bits = struct.unpack_from("<HHIIHH", data, body)
            fmt_ok = audio_format == 1 and channels == 1 and rate == 16000 and bits == 16
            if not fmt_ok:
                return False
        elif chunk == b"data":
            return fmt_ok and size > 0
        offset = body + size + (size & 1)
    return False


def to_whisper_wav(audio_bytes, filename, tmp):
    """Path of a 16 kHz mono 16-bit WAV holding this upload (ffmpeg only if needed)."""
    if is_whisper_wav(audio_bytes):
        wav = os.path.join(tmp, "input.wav")
        with open(wav, "wb") as handle:
            handle.write(audio_bytes)
        return wav
    source = os.path.join(tmp, os.path.basename(filename or "audio.webm") or "audio.webm")
    if os.path.basename(source) == "input.wav":
        source = os.path.join(tmp, "upload.wav")
    with open(source, "wb") as handle:
        handle.write(audio_bytes)
    wav = os.path.join(tmp, "input.wav")
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", source, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav], check=True, timeout=120)
    return wav


def join_lines(raw):
    return " ".join(line.strip() for line in raw.splitlines() if line.strip())


def wav_pcm(data):
    """The PCM bytes of a WAV that is_whisper_wav accepted."""
    offset = 12
    while offset + 8 <= len(data):
        chunk, size = data[offset:offset + 4], struct.unpack_from("<I", data, offset + 4)[0]
        if chunk == b"data":
            pcm = data[offset + 8:offset + 8 + size]
            return pcm[:len(pcm) - len(pcm) % 2]
        offset += 8 + size + (size & 1)
    raise ValueError("no data chunk")


class ResidentWhisper:
    """naru-whisperd (naru_whisperd.c) as a child process: the model is read once, not per request.

    It runs whisper.cpp with whisper-cli's decoding and a fresh decoding state per request,
    so the text is the same as one whisper-cli run (whisper-server keeps one state, whose
    sampler carries over between requests and changes hard clips). PCM goes over a pipe;
    when the wrapper dies the pipe closes and the child exits by itself.
    """

    def __init__(self, binary=None, model=None):
        self.binary = binary or WHISPERD
        self.model = model or STT_MODEL
        self.proc = None
        self.ready = False
        self.lock = threading.Lock()

    def running(self):
        return self.ready and self.proc is not None and self.proc.poll() is None

    def _read(self, size):
        data = b""
        while len(data) < size:
            piece = self.proc.stdout.read(size - len(data))
            if not piece:
                raise EOFError("naru-whisperd closed its output")
            data += piece
        return data

    def _reply(self):
        status, size = struct.unpack("<iI", self._read(8))
        text = self._read(size).decode("utf-8", "replace")
        elapsed, = struct.unpack("<I", self._read(4))
        return status, text, elapsed

    def _call(self, message, timeout):
        """Write a request, read the reply; a stuck child is killed after timeout seconds."""
        proc = self.proc
        timer = threading.Timer(timeout, proc.kill)
        timer.start()
        try:
            if message:
                proc.stdin.write(message)
                proc.stdin.flush()
            return self._reply()
        finally:
            timer.cancel()

    def start(self):
        """Start the child if it is not running; caller holds self.lock."""
        if self.running():
            return True
        self.stop()
        if not (os.path.exists(self.binary) and os.path.exists(self.model)):
            return False
        started = time.time()
        self.proc = subprocess.Popen([self.binary, self.model, STT_THREADS], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        try:
            status, text, _ = self._call(b"", STT_START_TIMEOUT_S)
        except (OSError, EOFError, struct.error) as error:
            log(f"naru-whisperd did not start: {error!r}")
            self.stop()
            return False
        if status != 0 or text != "ready":
            self.stop()
            return False
        self.ready = True
        log(f"stt model resident (naru-whisperd pid {self.proc.pid}) in {time.time() - started:.1f}s")
        return True

    def warm(self):
        with self.lock:
            self.start()

    def stop(self):
        self.ready = False
        proc, self.proc = self.proc, None
        if proc is None:
            return
        try:
            proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        proc.stdout.close()

    def transcribe(self, wav_bytes, language, prompt):
        pcm = wav_pcm(wav_bytes)
        lang, hint = (language or "").encode(), (prompt or "").encode()
        message = b"".join([struct.pack("<I", len(lang)), lang, struct.pack("<I", len(hint)), hint,
                            struct.pack("<I", len(pcm) // 2), pcm])
        with self.lock:
            for attempt in (1, 2):
                if not self.start():
                    raise RuntimeError("naru-whisperd unavailable")
                try:
                    status, text, _ = self._call(message, 300)
                except (OSError, EOFError, struct.error) as error:
                    self.stop()
                    if attempt == 2:
                        raise
                    log(f"naru-whisperd failed ({error!r}), restarting")
                    continue
                if status != 0:
                    raise RuntimeError(f"naru-whisperd: {text}")
                return join_lines(text)
        raise RuntimeError("unreachable")


_resident = ResidentWhisper() if STT_RESIDENT else None


def transcribe_cli(wav, tmp, language, prompt):
    base = os.path.join(tmp, "out")
    command = [WHISPER, "-m", STT_MODEL, "-f", wav, "-l", language, "-otxt", "-nt", "-of", base, "-t", STT_THREADS]
    if prompt:
        command += ["--prompt", prompt]
    subprocess.run(command, check=True, timeout=300, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    with open(base + ".txt", encoding="utf-8") as handle:
        return join_lines(handle.read())


def _default_stt_prompt(language):
    if STT_PROMPT is not None:
        return STT_PROMPT
    base = str(language or STT_LANGUAGE).strip().replace("_", "-").lower().split("-")[0]
    return LOCALE_STT_PROMPTS.get(base, STT_PROMPT_EN)


def _resolve_tts_lang_and_voice(request):
    import supertonic_tts
    raw_lang = str(request.get("language") or "").strip()
    base = raw_lang.replace("_", "-").lower().split("-")[0] if raw_lang else ""
    req_voice = str(request.get("voice") or "").strip().lower()
    if req_voice in QWEN3_VOICES or supertonic_tts.is_supertonic_voice(req_voice):
        voice = req_voice
    elif base in LOCALE_TTS_VOICES:
        voice = LOCALE_TTS_VOICES[base]
    else:
        voice = TTS_VOICE
    return raw_lang or None, voice


def transcribe(audio_bytes, filename, language, prompt, timings=None):
    timings = {} if timings is None else timings
    used_language = language or STT_LANGUAGE
    used_prompt = prompt or _default_stt_prompt(used_language)
    with tempfile.TemporaryDirectory(prefix="naru-stt.") as tmp:
        started = time.time()
        timings["converted"] = not is_whisper_wav(audio_bytes)
        wav = to_whisper_wav(audio_bytes, filename, tmp)
        timings["convert_ms"] = round((time.time() - started) * 1000)
        started = time.time()
        text = None
        if _resident is not None:
            try:
                with open(wav, "rb") as handle:
                    text = _resident.transcribe(handle.read(), used_language, used_prompt)
                timings["engine"] = "resident"
            except Exception as error:  # noqa: BLE001 - the per-request CLI still works
                log(f"resident stt failed, using whisper-cli: {error!r}")
        if text is None:
            text = transcribe_cli(wav, tmp, used_language, used_prompt)
            timings["engine"] = "cli"
        timings["whisper_ms"] = round((time.time() - started) * 1000)
    kept = drop_prompt_echo(text, used_prompt)
    if kept != text:
        log(f"prompt echo dropped: {text[:80]!r} -> {kept[:80]!r}")
    return kept


def parse_multipart(content_type, body):
    message = BytesParser(policy=HTTP).parsebytes(b"Content-Type: " + content_type.encode() + b"\r\n\r\n" + body)
    fields, files = {}, {}
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        filename = part.get_filename()
        payload = part.get_payload(decode=True) or b""
        if filename is not None:
            files[name] = (filename, payload)
        elif name:
            fields[name] = payload.decode("utf-8", "replace")
    return fields, files


class Handler(BaseHTTPRequestHandler):
    server_version = "naru-voice/1"

    def log_message(self, fmt, *args):
        log(f"{self.command} {self.path} " + (fmt % args))

    def _json(self, status, value):
        data = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _allowed(self):
        # Direct local calls carry no Tailscale headers; calls proxied by `tailscale serve` do.
        proxied = any(key.lower().startswith("tailscale-") for key in self.headers.keys())
        if not proxied:
            return True
        login = (self.headers.get("Tailscale-User-Login") or "").lower()
        return bool(OWNERS) and login in OWNERS and not self.headers.get("Tailscale-Funnel-Request")

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_UPLOAD:
            raise ValueError("too large")
        return self.rfile.read(length)

    def do_GET(self):
        if not self._allowed():
            return self._json(403, {"error": "not an owner"})
        if self.path.rstrip("/") in ("/health", "/v1/health"):
            return self._json(200, {"ok": True, "stt": os.path.exists(STT_MODEL) and os.path.exists(WHISPER), "sttResident": bool(_resident and _resident.running()), "ttsLoaded": _tts_model is not None})
        self._json(404, {"error": "not found"})

    def do_POST(self):
        global _tts_last_used
        if not self._allowed():
            return self._json(403, {"error": "not an owner"})
        path = self.path.split("?")[0].rstrip("/")
        try:
            if path.endswith("/audio/transcriptions"):
                fields, files = parse_multipart(self.headers.get("Content-Type", ""), self._body())
                if "file" not in files:
                    return self._json(400, {"error": "file is required"})
                filename, audio = files["file"]
                started = time.time()
                timings = {}
                text = transcribe(audio, filename, fields.get("language"), fields.get("prompt"), timings)
                warm_tts()
                log(f"stt {len(audio)} bytes -> {len(text)} chars in {(time.time() - started) * 1000:.0f}ms "
                    f"({timings.get('engine')}, convert {timings.get('convert_ms')}ms{'' if timings.get('converted') else ' skipped'}, "
                    f"whisper {timings.get('whisper_ms')}ms)")
                return self._json(200, {"text": text})
            if path.endswith("/audio/warm"):
                started = time.time()
                if _resident is not None and not _resident.running():
                    threading.Thread(target=_resident.warm, daemon=True).start()
                with _tts_lock:
                    tts_model()
                    _tts_last_used = time.time()
                return self._json(200, {"ok": True, "ttsLoaded": _tts_model is not None,
                                        "sttResident": bool(_resident and _resident.running()),
                                        "ms": round((time.time() - started) * 1000)})
            if path.endswith("/audio/speech/stream"):
                request = json.loads(self._body() or b"{}")
                text = str(request.get("input") or "")[:TTS_MAX_CHARS]
                if not text.strip():
                    return self._json(400, {"error": "input is required"})
                req_lang, voice = _resolve_tts_lang_and_voice(request)
                import supertonic_tts
                if supertonic_tts.is_supertonic_voice(voice):
                    with _st_lock:
                        started = time.time()
                        model = supertonic_model()
                        rate = supertonic_tts.STREAM_SAMPLE_RATE
                        self.send_response(200)
                        self.send_header("Content-Type", f"audio/L16; rate={rate}; channels=1")
                        self.send_header("X-Sample-Rate", str(rate))
                        self.send_header("Cache-Control", "no-store")
                        self.send_header("Connection", "close")
                        self.end_headers()
                        first = None
                        sent = 0
                        try:
                            for pcm in supertonic_tts.stream(model, text, voice=voice, language=req_lang or "ko"):
                                if first is None:
                                    first = time.time() - started
                                self.wfile.write(pcm)
                                self.wfile.flush()
                                sent += len(pcm)
                        except (BrokenPipeError, ConnectionResetError):
                            log(f"supertonic stream: client left after {sent} bytes")
                        self.close_connection = True
                    log(f"supertonic stream {voice} {len(text)} chars -> {sent / 2 / rate:.1f}s audio, first {((first or 0) * 1000):.0f} ms, all {time.time() - started:.1f}s")
                    return None
                import qwen3_tts
                lang_code = qwen3_tts.normalize_lang_code(req_lang, default="korean")
                instruct = _resolve_tts_instruct(request, lang_code)
                with stream_turn():
                    started = time.time()
                    model = tts_model()
                    self.send_response(200)
                    self.send_header("Content-Type", f"audio/L16; rate={model.sample_rate}; channels=1")
                    self.send_header("X-Sample-Rate", str(model.sample_rate))
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    first = None
                    sent = 0
                    try:
                        for pcm in qwen3_tts.stream(model, text, voice=voice, instruct=instruct, language=lang_code):
                            if first is None:
                                first = time.time() - started
                            self.wfile.write(pcm)
                            self.wfile.flush()
                            sent += len(pcm)
                    except (BrokenPipeError, ConnectionResetError):
                        log(f"tts stream: client left after {sent} bytes")
                    _tts_last_used = time.time()
                    self.close_connection = True
                log(f"tts stream {voice} {len(text)} chars -> {sent / 2 / model.sample_rate:.1f}s audio, first {((first or 0) * 1000):.0f} ms, all {time.time() - started:.1f}s")
                return None
            if path.endswith("/audio/speech"):
                request = json.loads(self._body() or b"{}")
                text = str(request.get("input") or "")[:TTS_MAX_CHARS]
                if not text.strip():
                    return self._json(400, {"error": "input is required"})
                req_lang, voice = _resolve_tts_lang_and_voice(request)
                speed = float(request.get("speed") or TTS_SPEED)
                import supertonic_tts
                if supertonic_tts.is_supertonic_voice(voice):
                    with _st_lock:
                        started = time.time()
                        audio = supertonic_tts.synthesize(supertonic_model(), text, voice=voice, speed=speed, language=req_lang or "ko")
                    log(f"supertonic {voice} {len(text)} chars -> {len(audio)} bytes in {time.time() - started:.1f}s")
                    self.send_response(200)
                    self.send_header("Content-Type", "audio/mpeg")
                    self.send_header("Content-Length", str(len(audio)))
                    self.end_headers()
                    self.wfile.write(audio)
                    return None
                import qwen3_tts
                lang_code = qwen3_tts.normalize_lang_code(req_lang, default="korean")
                instruct = _resolve_tts_instruct(request, lang_code)
                with _tts_lock:
                    started = time.time()
                    audio = qwen3_tts.synthesize(tts_model(), text, voice=voice, speed=speed,
                                                 instruct=instruct, between=yield_to_streams, language=lang_code)
                    _tts_last_used = time.time()
                log(f"tts {voice} {len(text)} chars -> {len(audio)} bytes in {time.time() - started:.1f}s")
                self.send_response(200)
                self.send_header("Content-Type", "audio/mpeg")
                self.send_header("Content-Length", str(len(audio)))
                self.end_headers()
                self.wfile.write(audio)
                return None
            return self._json(404, {"error": "not found"})
        except subprocess.CalledProcessError as error:
            detail = (error.stderr or b"").decode("utf-8", "replace")[-300:] if isinstance(error.stderr, bytes) else ""
            log(f"engine failed: {error} {detail}")
            return self._json(502, {"error": "engine failed"})
        except Exception as error:  # noqa: BLE001 - report, keep serving
            log(f"error: {error!r}")
            return self._json(500, {"error": str(error)[:200]})


def _shutdown(*_):
    raise SystemExit(0)


def main():
    threading.Thread(target=unload_when_idle, daemon=True).start()
    if _resident is not None:
        atexit.register(_resident.stop)
        signal.signal(signal.SIGTERM, _shutdown)
        threading.Thread(target=_resident.warm, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    log(f"listening on http://{HOST}:{PORT} (stt model {'ok' if os.path.exists(STT_MODEL) else 'MISSING'})")
    server.serve_forever()


if __name__ == "__main__":
    main()
