"""Stand-in for naru-whisperd / whisper-cli in the voice wrapper's tests (no model, no GPU).

  fake_whisper.py daemon <log> <model> <threads>   speaks naru-whisperd's pipe protocol
  fake_whisper.py cli <log> <whisper-cli args...>  writes <-of>.txt
  fake_whisper.py cohere <log> <script> <model>     naru_cohered.py: same protocol, logged as cohere-*
  fake_whisper.py cohere-broken <log> ...           naru_cohered.py whose model does not load

Each start and request appends a JSON line to <log> so a test can see what the wrapper sent.
A prompt of "FAIL" makes the daemon answer with an error status; "EXIT" makes it die.
"""
import json
import struct
import sys

mode, log_path, args = sys.argv[1], sys.argv[2], sys.argv[3:]


def note(entry):
    with open(log_path, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(entry, ensure_ascii=False) + "\n")


if mode == "cli":
    note({"mode": "cli", "argv": args})
    with open(args[args.index("-of") + 1] + ".txt", "w", encoding="utf-8") as handle:
        handle.write(" cli text\n")
    sys.exit(0)

out, inp = sys.stdout.buffer, sys.stdin.buffer


def reply(status, text):
    data = text.encode()
    out.write(struct.pack("<iI", status, len(data)) + data + struct.pack("<I", 1))
    out.flush()


def read(size):
    data = inp.read(size)
    if len(data) < size:
        note({"mode": f"{kind}-exit"})
        sys.exit(0)
    return data


kind = "cohere" if mode.startswith("cohere") else "daemon"
note({"mode": f"{kind}-start", "argv": args})
if mode == "cohere-broken":
    reply(1, "load failed")
    sys.exit(1)
reply(0, "ready")
while True:
    lang = read(struct.unpack("<I", read(4))[0]).decode()
    prompt = read(struct.unpack("<I", read(4))[0]).decode()
    samples = struct.unpack("<I", read(4))[0]
    read(samples * 2)
    note({"mode": "request" if kind == "daemon" else "cohere-request", "language": lang, "prompt": prompt, "samples": samples})
    if prompt == "EXIT":
        sys.exit(1)
    if prompt == "FAIL":
        reply(1, "whisper failed")
        continue
    reply(0, "코히어 글." if kind == "cohere" else " 첫 줄이고\n 둘째 줄.\n")
