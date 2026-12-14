"""Who may call the voice wrapper (security-hardening N3): local calls and owners through `tailscale serve`.

  PYTHONDONTWRITEBYTECODE=1 ~/.local/share/naru/venvs/voice/bin/python -m unittest discover -s scripts/voice/tests -v
"""

import http.client
import json
import os
import sys
import threading
import unittest
from email.message import Message
from http.server import ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

from test_stt_resident import Env  # noqa: E402

OWNER = "owner@example.com"
# What `tailscale serve` adds in front of the wrapper.
SERVE = {"X-Forwarded-For": "100.64.0.7", "X-Forwarded-Host": "mac.tail1.ts.net", "X-Forwarded-Proto": "https"}


def headers(values):
    message = Message()
    for key, value in values.items():
        message[key] = value
    return message


class Rule(Env):
    def allowed(self, values, owners=(OWNER,)):
        return self.voice.request_allowed(headers(values), set(owners))

    def test_local_callers_pass(self):
        # The naru server (Node fetch): loopback Host, no Origin.
        self.assertTrue(self.allowed({"Host": "127.0.0.1:3011"}))
        self.assertTrue(self.allowed({"Host": "localhost:3011"}))
        self.assertTrue(self.allowed({"Host": "[::1]:3011"}))
        self.assertTrue(self.allowed({"Host": "127.0.0.1"}))
        # No owners configured: local calls still work (a Mac on its own).
        self.assertTrue(self.allowed({"Host": "127.0.0.1:3011"}, owners=()))
        # A page of this computer's own naru (browser at localhost, the desktop app).
        self.assertTrue(self.allowed({"Host": "127.0.0.1:3011", "Origin": "http://localhost:3001"}))
        self.assertTrue(self.allowed({"Host": "127.0.0.1:3011", "Origin": "http://127.0.0.1:5173"}))

    def test_owner_through_serve_passes(self):
        self.assertTrue(self.allowed({**SERVE, "Host": "mac.tail1.ts.net", "Tailscale-User-Login": OWNER}))
        self.assertTrue(self.allowed({**SERVE, "Host": "127.0.0.1:3011", "Tailscale-User-Login": "Owner@Example.com"}))
        # A page on another computer, through serve, with its tailnet Origin.
        self.assertTrue(self.allowed({**SERVE, "Host": "mac.tail1.ts.net", "Origin": "https://mac.tail1.ts.net", "Tailscale-User-Login": OWNER}))

    def test_proxied_without_owner_is_refused(self):
        # A tagged device: serve adds no login for it. This used to pass as "local".
        self.assertFalse(self.allowed({**SERVE, "Host": "mac.tail1.ts.net"}))
        self.assertFalse(self.allowed({**SERVE, "Host": "127.0.0.1:3011"}))
        for name in ("X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "Forwarded", "Tailscale-User-Name", "x-forwarded-for"):
            self.assertFalse(self.allowed({"Host": "127.0.0.1:3011", name: "x"}), name)
        self.assertFalse(self.allowed({**SERVE, "Host": "mac.tail1.ts.net", "Tailscale-User-Login": "someone@example.com"}))
        self.assertFalse(self.allowed({**SERVE, "Host": "mac.tail1.ts.net", "Tailscale-User-Login": OWNER, "Tailscale-Funnel-Request": "?1"}))
        # No owners configured: nothing proxied gets in.
        self.assertFalse(self.allowed({**SERVE, "Host": "mac.tail1.ts.net", "Tailscale-User-Login": OWNER}, owners=()))
        self.assertFalse(self.allowed({**SERVE, "Host": "mac.tail1.ts.net", "Tailscale-User-Login": ""}, owners=("",)))

    def test_local_with_foreign_host_or_origin_is_refused(self):
        self.assertFalse(self.allowed({}))
        self.assertFalse(self.allowed({"Host": "evil.example:3011"}))
        self.assertFalse(self.allowed({"Host": "127.0.0.1.evil.example"}))
        self.assertFalse(self.allowed({"Host": "100.64.0.1:3011"}))
        self.assertFalse(self.allowed({"Host": "127.0.0.1:3011", "Origin": "https://evil.example"}))
        self.assertFalse(self.allowed({"Host": "127.0.0.1:3011", "Origin": "http://localhost.evil.example"}))
        self.assertFalse(self.allowed({"Host": "127.0.0.1:3011", "Origin": "null"}))


class OverHttp(Env):
    def setUp(self):
        super().setUp()
        self.voice.OWNERS = {OWNER}
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self.voice.Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        super().tearDown()

    def get(self, extra=None, host=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
        conn.putrequest("GET", "/health", skip_host=host is not None)
        if host is not None:
            conn.putheader("Host", host)
        for key, value in (extra or {}).items():
            conn.putheader(key, value)
        conn.endheaders()
        res = conn.getresponse()
        body = json.loads(res.read() or b"{}")
        conn.close()
        return res.status, body

    def test_health_local_and_owner(self):
        self.assertEqual(self.get()[0], 200)
        self.assertEqual(self.get({**SERVE, "Tailscale-User-Login": OWNER}, host="mac.tail1.ts.net")[0], 200)

    def test_refusals(self):
        self.assertEqual(self.get(SERVE, host="mac.tail1.ts.net"), (403, {"error": "not an owner"}))
        self.assertEqual(self.get({"X-Forwarded-For": "100.64.0.7"})[0], 403)
        self.assertEqual(self.get(host="evil.example")[0], 403)
        self.assertEqual(self.get({"Origin": "https://evil.example"})[0], 403)


if __name__ == "__main__":
    unittest.main()
