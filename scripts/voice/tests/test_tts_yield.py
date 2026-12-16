"""A long /audio/speech steps aside for waiting /audio/speech/stream requests between
chunk groups (voice-yield, 2026-11-27). Real qwen3_tts with a fake model; needs ffmpeg.

  PYTHONDONTWRITEBYTECODE=1 ~/.local/share/naru/venvs/voice/bin/python -m unittest discover -s scripts/voice/tests -v
"""

import http.client
import importlib
import json
import os
import shutil
import sys
import threading
import time
import types
import unittest
from http.server import ThreadingHTTPServer

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

from test_stt_resident import Env  # noqa: E402

FFMPEG = os.environ.get("NARU_FFMPEG") or shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"
LONG = "\n".join(f"{n}번째 문단입니다." for n in range(1, 7))  # six chunks -> groups of YIELD_GROUP


class FakeModel:
    """Logs batch and stream calls; the first batch can be held until the test lets it go."""
    sample_rate = 8000

    def __init__(self):
        self.calls = []
        self.started = threading.Event()
        self.hold = threading.Event()
        self.hold.set()

    def tone(self, chars):
        # 15 s per 100 chars: inside qwen3_tts.plausible(), so nothing is regenerated
        return np.full(int(chars * 0.15 * self.sample_rate), 0.3, dtype=np.float32)

    def batch_generate(self, texts, voices, lang_code, stream, instructs=None):
        self.calls.append(("batch", list(texts)))
        self.started.set()
        self.hold.wait(10)
        for i, text in enumerate(texts):
            yield types.SimpleNamespace(sequence_idx=i, audio=self.tone(len(text)))

    def generate(self, text, **_):
        self.calls.append(("stream", text))
        yield types.SimpleNamespace(audio=self.tone(len(text)))


@unittest.skipUnless(os.path.exists(FFMPEG), "ffmpeg needed for the mp3")
class Yield(Env):
    def setUp(self):
        super().setUp()
        self.saved_mod = sys.modules.pop("qwen3_tts", None)
        import qwen3_tts
        self.qwen3 = importlib.reload(qwen3_tts)
        self.model = FakeModel()
        self.voice._tts_model = self.model
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self.voice.Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.results = {}

    def tearDown(self):
        self.model.hold.set()
        self.server.shutdown()
        self.server.server_close()
        if self.saved_mod is not None:
            sys.modules["qwen3_tts"] = self.saved_mod
        super().tearDown()

    def post(self, name, path, text):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=20)
        conn.request("POST", path, body=json.dumps({"input": text}).encode(), headers={"Content-Type": "application/json"})
        res = conn.getresponse()
        self.results[name] = (res.status, res.read())
        conn.close()

    def start(self, name, path, text):
        thread = threading.Thread(target=self.post, args=(name, path, text), daemon=True)
        thread.start()
        return thread

    def wait_for(self, check):
        deadline = time.time() + 5
        while not check():
            self.assertLess(time.time(), deadline, "timed out")
            time.sleep(0.01)

    def run_long_with_streams(self, text, streams):
        """Hold the long job's first group until `streams` requests are waiting, then let go."""
        self.model.hold.clear()
        threads = [self.start("long", "/v1/audio/speech", text)]
        self.assertTrue(self.model.started.wait(5))
        threads += [self.start(f"s{n}", "/v1/audio/speech/stream", f"짧은 줄 {n}.") for n in range(streams)]
        self.wait_for(lambda: self.voice._tts_waiting == streams)
        self.model.hold.set()
        for thread in threads:
            thread.join(10)
            self.assertFalse(thread.is_alive(), "deadlock")

    def expected_mp3(self, text):
        return self.qwen3.synthesize(FakeModel(), text, voice=self.voice.TTS_VOICE, speed=self.voice.TTS_SPEED)

    def test_waiting_stream_goes_before_the_rest_of_a_long_job(self):
        self.assertEqual(self.qwen3.YIELD_GROUP, 2)
        self.run_long_with_streams(LONG, 1)
        chunks = LONG.split("\n")
        self.assertEqual(self.model.calls, [("batch", chunks[0:2]), ("stream", "짧은 줄 0."),
                                            ("batch", chunks[2:4]), ("batch", chunks[4:6])])
        self.assertEqual(self.results["s0"][0], 200)
        status, mp3 = self.results["long"]
        self.assertEqual(status, 200)
        # every chunk once, same pauses/speed/encoding as one uninterrupted batch
        self.assertEqual(mp3, self.expected_mp3(LONG))

    def test_several_waiting_streams_all_go_first_without_deadlock(self):
        self.run_long_with_streams(LONG, 3)
        kinds = [kind for kind, _ in self.model.calls]
        self.assertEqual(kinds, ["batch", "stream", "stream", "stream", "batch", "batch"])
        for n in range(3):
            self.assertEqual(self.results[f"s{n}"][0], 200)
            self.assertGreater(len(self.results[f"s{n}"][1]), 0)
        self.assertEqual(self.results["long"], (200, self.expected_mp3(LONG)))
        self.assertEqual(self.voice._tts_waiting, 0)

    def test_single_chunk_text_is_one_batch_and_the_stream_waits_as_before(self):
        self.run_long_with_streams("한 문단만 있습니다.", 1)
        self.assertEqual(self.model.calls, [("batch", ["한 문단만 있습니다."]), ("stream", "짧은 줄 0.")])
        self.assertEqual(self.results["long"], (200, self.expected_mp3("한 문단만 있습니다.")))

    def test_without_between_all_chunks_go_in_one_batch(self):
        model = FakeModel()
        self.qwen3.synthesize(model, LONG)
        self.assertEqual(model.calls, [("batch", LONG.split("\n"))])


if __name__ == "__main__":
    unittest.main()
