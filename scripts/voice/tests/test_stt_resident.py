"""Voice wrapper STT: resident Cohere Transcribe 2 and naru-whisperd, ffmpeg skip, fallbacks, prompt-echo filter.

  python3 -m unittest discover -s scripts/voice/tests -v     (stdlib only; no model needed)
"""
import importlib
import json
import os
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
VOICE = os.path.dirname(HERE)
sys.path.insert(0, VOICE)


def wav(rate=16000, channels=1, bits=16, frames=1600, extra_chunk=False):
    """A WAV like the Android app's Recorder writes (44-byte header), or a variant."""
    pcm = b"\x01\x00" * frames * channels
    block = channels * bits // 8
    fmt = b"fmt " + struct.pack("<IHHIIHH", 16, 1, channels, rate, rate * block, block, bits)
    lead = b"LIST" + struct.pack("<I", 5) + b"INFOx\x00" if extra_chunk else b""
    data = b"data" + struct.pack("<I", len(pcm)) + pcm
    body = b"WAVE" + lead + fmt + data
    return b"RIFF" + struct.pack("<I", len(body)) + body


class Env(unittest.TestCase):
    """Loads the wrapper with fake engines that log what they get."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.log = os.path.join(self.tmp.name, "calls.jsonl")
        model = os.path.join(self.tmp.name, "model.bin")
        open(model, "wb").close()
        self.daemon_bin = self.shim("naru-whisperd", "daemon")
        self.cohere_bin = self.shim("cohere-python", "cohere")
        self.env = {
            "NARU_STT_ENGINE": "whisper", "NARU_STT_COHERE_PYTHON": self.cohere_bin,
            "NARU_WHISPERD": self.daemon_bin, "NARU_WHISPER_CLI": self.shim("whisper-cli", "cli"),
            "NARU_STT_MODEL_PATH": model, "NARU_FFMPEG": os.path.join(self.tmp.name, "no-ffmpeg"),
            "NARU_STT_START_TIMEOUT_S": "10",
        }
        self.saved = {key: os.environ.get(key) for key in list(self.env) + ["NARU_STT_RESIDENT"]}
        os.environ.update(self.env)
        os.environ.pop("NARU_STT_RESIDENT", None)
        self.voice = self.load()

    def load(self):
        import naru_voice_server
        return importlib.reload(naru_voice_server)

    def shim(self, name, mode):
        path = os.path.join(self.tmp.name, name)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(f'#!/bin/sh\nexec "{sys.executable}" "{HERE}/fake_whisper.py" {mode} "{self.log}" "$@"\n')
        os.chmod(path, os.stat(path).st_mode | stat.S_IEXEC)
        return path

    def calls(self, mode=None):
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding="utf-8") as handle:
            rows = [json.loads(line) for line in handle]
        return [row for row in rows if mode is None or row["mode"] == mode]

    def tearDown(self):
        for child in ("_resident", "_cohere"):
            if getattr(self.voice, child, None) is not None:
                getattr(self.voice, child).stop()
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.tmp.cleanup()


class WhisperWav(unittest.TestCase):
    def setUp(self):
        import naru_voice_server
        self.voice = naru_voice_server

    def test_android_recorder_wav_is_used_as_is(self):
        self.assertTrue(self.voice.is_whisper_wav(wav()))
        self.assertEqual(len(self.voice.wav_pcm(wav(frames=1600))), 3200)

    def test_extra_chunk_before_fmt_is_walked(self):
        self.assertTrue(self.voice.is_whisper_wav(wav(extra_chunk=True)))
        self.assertEqual(len(self.voice.wav_pcm(wav(extra_chunk=True, frames=10))), 20)

    def test_other_rates_channels_depths_need_ffmpeg(self):
        for other in (wav(rate=44100), wav(rate=8000), wav(channels=2), wav(bits=8)):
            self.assertFalse(self.voice.is_whisper_wav(other))

    def test_not_wav_or_broken(self):
        for broken in (b"", b"\x1aE\xdf\xa3webm...", wav()[:30], wav(frames=0)):
            self.assertFalse(self.voice.is_whisper_wav(broken))


class Resident(Env):
    def test_model_stays_loaded_across_requests(self):
        for _ in range(3):
            self.assertEqual(self.voice.transcribe(wav(), "say.wav", None, None), "첫 줄이고 둘째 줄.")
        self.assertEqual(len(self.calls("daemon-start")), 1)
        self.assertEqual(len(self.calls("request")), 3)
        self.assertEqual(self.calls("cli"), [])

    def test_model_and_threads_on_start(self):
        self.voice.transcribe(wav(), "say.wav", None, None)
        self.assertEqual(self.calls("daemon-start")[0]["argv"], [os.environ["NARU_STT_MODEL_PATH"], "8"])

    def test_prompt_and_language_go_with_each_request(self):
        self.voice.transcribe(wav(), "say.wav", None, None)
        self.voice.transcribe(wav(), "say.wav", "en", "나루, 메인브릿지")
        first, second = self.calls("request")
        self.assertEqual((first["language"], first["prompt"]), ("ko", self.voice.STT_PROMPT_KO))
        self.assertEqual((second["language"], second["prompt"]), ("en", "나루, 메인브릿지"))

    def test_whisper_wav_skips_ffmpeg(self):
        timings = {}
        self.voice.transcribe(wav(frames=4800), "say.wav", None, None, timings)  # NARU_FFMPEG points nowhere
        self.assertFalse(timings["converted"])
        self.assertEqual(timings["engine"], "resident")
        self.assertEqual(self.calls("request")[0]["samples"], 4800)

    def test_other_audio_goes_through_ffmpeg(self):
        with self.assertRaises(FileNotFoundError):  # the missing ffmpeg is reached
            self.voice.transcribe(wav(rate=44100), "say.wav", None, None)

    def test_restarts_a_dead_child(self):
        self.voice.transcribe(wav(), "say.wav", None, None)
        self.voice._resident.proc.kill()
        self.voice._resident.proc.wait()
        self.assertEqual(self.voice.transcribe(wav(), "say.wav", None, None), "첫 줄이고 둘째 줄.")
        self.assertEqual(len(self.calls("daemon-start")), 2)
        self.assertEqual(self.calls("cli"), [])

    def test_child_dying_mid_request_is_retried_once(self):
        timings = {}
        self.assertEqual(self.voice.transcribe(wav(), "say.wav", None, "EXIT", timings), "cli text")
        self.assertEqual(len(self.calls("request")), 2)  # first child, then a fresh one
        self.assertEqual(timings["engine"], "cli")

    def test_engine_error_falls_back_to_cli(self):
        self.assertEqual(self.voice.transcribe(wav(), "say.wav", None, "FAIL"), "cli text")
        self.assertTrue(self.voice._resident.running())  # the child keeps serving

    def test_child_exits_when_wrapper_goes_away(self):
        self.voice.transcribe(wav(), "say.wav", None, None)
        proc = self.voice._resident.proc
        proc.stdin.close()  # what the OS does when the wrapper is killed
        proc.wait(timeout=5)
        self.assertEqual(len(self.calls("daemon-exit")), 1)


class Cohere(Env):
    def setUp(self):
        super().setUp()
        os.environ["NARU_STT_ENGINE"] = "cohere"
        self.voice = self.load()

    def test_cohere_answers_and_whisper_is_not_started(self):
        timings = {}
        for _ in range(2):
            self.assertEqual(self.voice.transcribe(wav(), "say.wav", None, None, timings), "코히어 글.")
        self.assertEqual(timings["engine"], "cohere")
        self.assertEqual(len(self.calls("cohere-start")), 1)
        self.assertEqual(self.calls("cohere-start")[0]["argv"], [self.voice.COHERED, self.voice.COHERE_MODEL])
        self.assertEqual(self.calls("daemon-start"), [])
        self.assertEqual(self.calls("cli"), [])

    def test_language_goes_but_no_prompt(self):
        self.voice.transcribe(wav(), "say.wav", "en", "나루, 메인브릿지")
        request = self.calls("cohere-request")[0]
        self.assertEqual((request["language"], request["prompt"]), ("en", ""))

    def test_text_is_not_run_through_the_echo_filter(self):
        os.environ["NARU_STT_COHERE_PYTHON"] = self.shim("cohere-python2", "cohere")
        self.voice = self.load()
        self.assertEqual(self.voice.transcribe(wav(), "say.wav", None, "코히어 글"), "코히어 글.")

    def test_model_that_does_not_load_falls_back_to_resident_whisper(self):
        os.environ["NARU_STT_COHERE_PYTHON"] = self.shim("cohere-broken", "cohere-broken")
        self.voice = self.load()
        timings = {}
        self.assertEqual(self.voice.transcribe(wav(), "say.wav", None, None, timings), "첫 줄이고 둘째 줄.")
        self.assertEqual(timings["engine"], "resident")
        self.assertEqual(self.calls("request")[0]["prompt"], self.voice.STT_PROMPT_KO)  # whisper keeps its prompt

    def test_failed_start_is_not_retried_on_every_request(self):
        os.environ["NARU_STT_COHERE_PYTHON"] = self.shim("cohere-broken", "cohere-broken")
        self.voice = self.load()
        for _ in range(3):
            self.voice.transcribe(wav(), "say.wav", None, None)
        self.assertEqual(len(self.calls("cohere-start")), 1)
        self.assertEqual(len(self.calls("request")), 3)

    def test_missing_venv_falls_back_without_starting_anything(self):
        os.remove(self.cohere_bin)
        timings = {}
        self.voice.transcribe(wav(), "say.wav", None, None, timings)
        self.assertEqual(timings["engine"], "resident")
        self.assertEqual(self.calls("cohere-start"), [])

    def test_whisper_engine_by_env_skips_cohere(self):
        os.environ["NARU_STT_ENGINE"] = "whisper"
        self.voice = self.load()
        self.assertIsNone(self.voice._cohere)
        self.voice.transcribe(wav(), "say.wav", None, None)
        self.assertEqual(self.calls("cohere-start"), [])


class CoheredLanguage(unittest.TestCase):
    def test_known_languages_pass_and_others_let_the_model_pick(self):
        import naru_cohered
        self.assertEqual(naru_cohered.language_code("ko"), "ko")
        self.assertEqual(naru_cohered.language_code("ko-KR"), "ko")
        self.assertEqual(naru_cohered.language_code("en_US"), "en")
        self.assertIsNone(naru_cohered.language_code("th"))
        self.assertIsNone(naru_cohered.language_code(""))


class Fallback(Env):
    def test_cli_when_resident_cannot_start(self):
        os.remove(self.daemon_bin)
        self.assertEqual(self.voice.transcribe(wav(), "say.wav", None, None), "cli text")
        argv = self.calls("cli")[0]["argv"]
        self.assertIn("--prompt", argv)
        self.assertEqual(argv[argv.index("-l") + 1], "ko")

    def test_resident_off_by_env(self):
        os.environ["NARU_STT_RESIDENT"] = "0"
        self.voice = self.load()
        self.assertIsNone(self.voice._resident)
        timings = {}
        self.assertEqual(self.voice.transcribe(wav(), "say.wav", None, None, timings), "cli text")
        self.assertEqual(timings["engine"], "cli")
        self.assertEqual(self.calls("daemon-start"), [])


@unittest.skipUnless(shutil.which("clang") and shutil.which("brew"), "needs clang and Homebrew whisper-cpp")
class Build(unittest.TestCase):
    def test_naru_whisperd_compiles(self):
        prefix = lambda name: subprocess.run(["brew", "--prefix", name], capture_output=True, text=True).stdout.strip()
        w, g = prefix("whisper-cpp"), prefix("ggml")
        if not os.path.exists(os.path.join(w, "include", "whisper.h")):
            self.skipTest("whisper-cpp headers missing")
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "naru-whisperd")
            subprocess.run(["clang", "-O2", "-Wall", "-Werror", "-o", out, os.path.join(VOICE, "naru_whisperd.c"),
                            f"-I{w}/include", f"-I{g}/include", f"-L{w}/lib", f"-L{g}/lib", "-lwhisper", "-lggml",
                            f"-Wl,-rpath,{w}/lib", f"-Wl,-rpath,{g}/lib"], check=True)
            started = time.time()
            usage = subprocess.run([out], capture_output=True, text=True, timeout=10)
            self.assertEqual(usage.returncode, 2)
            self.assertIn("usage", usage.stderr)
            self.assertLess(time.time() - started, 10)


class PromptEcho(unittest.TestCase):
    def setUp(self):
        import naru_voice_server
        self.drop = naru_voice_server.drop_prompt_echo
        self.prompt = naru_voice_server.STT_PROMPT_KO
        self.hints = "나루, 메인브릿지, 나루 안드로이드, 클로드"

    def test_echo_of_default_prompt_is_dropped(self):
        self.assertEqual(self.drop("개발/코딩 용어와 고유명사를 보존한다.", self.prompt), "")

    def test_echo_of_name_hints_is_dropped(self):
        self.assertEqual(self.drop("클로드, 클로드, 클로드, 클로드.", self.hints), "")

    def test_real_sentence_with_a_name_is_kept(self):
        text = "메인브릿지 서버 테스트 다시 돌려 줘."
        self.assertEqual(self.drop(text, self.hints), text)


if __name__ == "__main__":
    unittest.main()
