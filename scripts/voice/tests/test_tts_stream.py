"""HTTP tests for the streaming TTS and warm endpoints (tts-stream, sec-ws) with a fake Qwen3 model.

  PYTHONDONTWRITEBYTECODE=1 ~/.local/share/naru/venvs/voice/bin/python -m unittest discover -s scripts/voice/tests -v
"""

import http.client
import json
import os
import sys
import threading
import types
import unittest
from http.server import ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

from test_stt_resident import Env  # noqa: E402


class FakeModel:
    sample_rate = 24000


def fake_qwen3():
    mod = types.ModuleType("qwen3_tts")
    mod.loads = 0
    mod.texts = []

    def load():
        mod.loads += 1
        return FakeModel()

    def stream(model, text, voice="sohee", instruct=None):
        mod.texts.append((text, voice))
        # three chunks, one with an odd size to check the client's even-byte handling elsewhere
        yield b"\x01\x00" * 240
        yield b"\x02\x00" * 480
        yield b"\x03\x00" * 120

    mod.load, mod.stream = load, stream
    return mod


class Http(Env):
    def setUp(self):
        super().setUp()
        self.fake = fake_qwen3()
        self.saved_mod = sys.modules.get("qwen3_tts")
        sys.modules["qwen3_tts"] = self.fake
        self.voice._tts_model = None
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self.voice.Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        if self.saved_mod is None:
            sys.modules.pop("qwen3_tts", None)
        else:
            sys.modules["qwen3_tts"] = self.saved_mod
        super().tearDown()

    def post(self, path, body, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
        conn.request("POST", path, body=json.dumps(body).encode(), headers={"Content-Type": "application/json", **(headers or {})})
        res = conn.getresponse()
        data = res.read()
        conn.close()
        return res, data

    def test_stream_sends_pcm_with_rate(self):
        res, data = self.post("/v1/audio/speech/stream", {"input": "안녕하세요.", "voice": "sohee"})
        self.assertEqual(res.status, 200)
        self.assertEqual(res.getheader("X-Sample-Rate"), "24000")
        self.assertIn("audio/L16", res.getheader("Content-Type"))
        self.assertEqual(len(data), (240 + 480 + 120) * 2)
        self.assertEqual(self.fake.texts, [("안녕하세요.", "sohee")])

    def test_stream_unknown_voice_falls_back_and_empty_is_400(self):
        self.post("/v1/audio/speech/stream", {"input": "네.", "voice": "nobody"})
        self.assertEqual(self.fake.texts[-1][1], "sohee")
        res, _ = self.post("/v1/audio/speech/stream", {"input": "  "})
        self.assertEqual(res.status, 400)

    def test_warm_loads_tts_once(self):
        res, data = self.post("/v1/audio/warm", {})
        self.assertEqual(res.status, 200)
        body = json.loads(data)
        self.assertTrue(body["ttsLoaded"])
        self.assertEqual(self.fake.loads, 1)
        self.post("/v1/audio/warm", {})
        self.post("/v1/audio/speech/stream", {"input": "네."})
        self.assertEqual(self.fake.loads, 1)

    def test_proxied_non_owner_is_refused(self):
        res, _ = self.post("/v1/audio/warm", {}, {"Tailscale-User-Login": "someone@example.com"})
        self.assertEqual(res.status, 403)


if __name__ == "__main__":
    unittest.main()
