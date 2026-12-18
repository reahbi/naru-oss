#!/usr/bin/env bash
# naru voice wrapper on this Mac (M5): Cohere Transcribe 2 STT (whisper.cpp as fallback) + Qwen3-TTS behind
# OpenAI-compatible /v1/audio/* on 127.0.0.1:3011 (scripts/voice/naru_voice_server.py).
#
#   scripts/naru-voice-launchd.sh install            make the venv if missing, write the plist, start it
#   scripts/naru-voice-launchd.sh install-dictation  dictation only, for any Apple-silicon Mac (what the
#                                                    first-run "speak to type" step and Settings > Voice run):
#                                                    Python 3.11 (Homebrew), the venv, Cohere Transcribe 2,
#                                                    no whisper build; writes naru's .env (VOICE_TTS=off)
#   scripts/naru-voice-launchd.sh uninstall          stop it, remove the plist and the .env lines it wrote
#   scripts/naru-voice-launchd.sh status
#
# Then point the naru server at it (apps/web/.env): VOICE_API_BASE_URL=http://127.0.0.1:3011/v1
# Engines: /opt/homebrew/bin/whisper-cli + ffmpeg, ~/models/whisper/ggml-large-v3-turbo.bin,
# Qwen3-TTS from the Hugging Face cache. Label com.claude.naru.voice. macOS only.
# STT stays in memory through naru-whisperd, built here from scripts/voice/naru_whisperd.c
# against Homebrew whisper-cpp + ggml (needs clang). Run install again after `brew upgrade
# whisper-cpp`; if the build fails the wrapper uses whisper-cli per request as before.
# Cohere Transcribe 2 runs from the same venv in its own process, with the model fetched here;
# if it cannot load the wrapper uses whisper. NARU_STT_ENGINE=whisper in the plist turns it off.
set -euo pipefail

# NARU_VOICE_LABEL / NARU_VOICE_PORT / NARU_VOICE_HOME install a second copy beside the real one
# (used to try an install on a Mac whose voice server must keep running).
LABEL="${NARU_VOICE_LABEL:-com.claude.naru.voice}"
PORT="${NARU_VOICE_PORT:-3011}"
SUPPORT="${NARU_VOICE_HOME:-$HOME/Library/Application Support/naru}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
VENV="${NARU_VOICE_VENV:-$HOME/.local/share/naru/venvs/voice}"
PY="${NARU_VOICE_PYTHON:-$(command -v python3.11 2>/dev/null || echo /opt/homebrew/bin/python3.11)}"
ENV_FILE="${NARU_ENV_FILE:-$REPO/apps/web/.env}"
ENV_MARK="# naru-voice-launchd (dictation engine on this Mac)"
ENV_LINES=("VOICE_API_BASE_URL=http://127.0.0.1:$PORT/v1" "VOICE_TTS=off")
DICTATION=0
COHERE_MODEL="${NARU_STT_COHERE_MODEL:-mlx-community/cohere-transcribe-2.0-8bit}"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
RUN="$SUPPORT/run-voice.sh"
# Python re-launches through Python.app, which has no Documents (TCC) grant, so the
# server files are copied out of the repo on install (run install again after changing them).
APP="$SUPPORT/voice"
LOGS="${NARU_VOICE_HOME:+$NARU_VOICE_HOME/logs}"; LOGS="${LOGS:-$HOME/Library/Logs/naru}"
DOMAIN="gui/$(id -u)"
OWNERS="$(grep -E '^NARU_OWNER_LOGINS=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)"

# naru's server reads `== step <name>` lines to show where an install is (voice-setup.ts).
step() { echo "== step $1"; }

ensure_python() {
  [ -x "$PY" ] && return
  local brew
  brew="$(command -v brew || true)"; [ -n "$brew" ] || brew=/opt/homebrew/bin/brew
  if [ ! -x "$brew" ]; then
    echo "error: no-homebrew: Python 3.11 is missing and Homebrew is not installed (https://brew.sh)" >&2; exit 3
  fi
  echo "installing Python 3.11 with Homebrew"
  "$brew" install python@3.11
  [ -x "$PY" ] || PY="$("$brew" --prefix python@3.11)/bin/python3.11"
  [ -x "$PY" ] || { echo "error: python: python@3.11 installed but $PY is missing" >&2; exit 3; }
}

ensure_venv() {
  [ -x "$VENV/bin/python" ] || "$PY" -m venv "$VENV"
  # Also brings an existing venv up to the pins (a no-op when they are already there).
  "$VENV/bin/pip" install -q --disable-pip-version-check -r "$REPO/scripts/voice/requirements.txt"
  [ "$DICTATION" = 1 ] && step download
  if "$VENV/bin/python" -c "import sys; from huggingface_hub import snapshot_download; snapshot_download(sys.argv[1])" "$COHERE_MODEL" >/dev/null 2>&1; then
    echo "cohere transcribe model ready ($COHERE_MODEL)"
  elif [ "$DICTATION" = 1 ]; then
    echo "error: download: could not download $COHERE_MODEL" >&2; exit 4
  else
    echo "cohere transcribe model download failed; stt uses whisper" >&2
  fi
}

# Adds naru's voice lines to .env unless it already names a voice backend (then that one stays).
add_env_lines() {
  [ -f "$ENV_FILE" ] || { echo "error: env: $ENV_FILE is missing: install the naru server first" >&2; exit 5; }
  if grep -qE '^VOICE_API_BASE_URL=' "$ENV_FILE"; then
    echo "  .env already names a voice backend; left as it is"
    return
  fi
  [ -z "$(tail -c1 "$ENV_FILE")" ] || echo >> "$ENV_FILE"
  printf '%s\n' "$ENV_MARK" "${ENV_LINES[@]}" >> "$ENV_FILE"
  echo "  added VOICE_API_BASE_URL to $ENV_FILE"
}

# Removes only the mark and the exact lines add_env_lines wrote.
remove_env_lines() {
  [ -f "$ENV_FILE" ] && grep -qxF "$ENV_MARK" "$ENV_FILE" || return 0
  local tmp="$ENV_FILE.naru-voice.tmp" line keep
  while IFS= read -r line || [ -n "$line" ]; do
    keep=1
    [ "$line" = "$ENV_MARK" ] && keep=0
    for l in "${ENV_LINES[@]}"; do [ "$line" = "$l" ] && keep=0; done
    [ "$keep" = 1 ] && printf '%s\n' "$line"
  done < "$ENV_FILE" > "$tmp"
  cat "$tmp" > "$ENV_FILE" && rm -f "$tmp"
  echo "  removed naru's voice lines from $ENV_FILE"
}

build_whisperd() {
  local brew w g
  brew="$(command -v brew || true)"; [ -n "$brew" ] || brew=/opt/homebrew/bin/brew
  w="$("$brew" --prefix whisper-cpp 2>/dev/null || true)"; g="$("$brew" --prefix ggml 2>/dev/null || true)"
  rm -f "$APP/naru-whisperd"
  if [ -n "$w" ] && [ -n "$g" ] && clang -O2 -Wall -o "$APP/naru-whisperd" "$REPO/scripts/voice/naru_whisperd.c" \
      -I"$w/include" -I"$g/include" -L"$w/lib" -L"$g/lib" -lwhisper -lggml -Wl,-rpath,"$w/lib" -Wl,-rpath,"$g/lib"; then
    echo "built naru-whisperd (stt model stays in memory)"
  else
    echo "naru-whisperd build failed; stt runs whisper-cli per request" >&2
  fi
}

write_run_script() {
  mkdir -p "$(dirname "$RUN")" "$LOGS" "$APP"
  cp "$REPO/scripts/voice/naru_voice_server.py" "$REPO/scripts/voice/qwen3_tts.py" "$REPO/scripts/voice/supertonic_tts.py" \
     "$REPO/scripts/voice/naru_cohered.py" "$APP/"
  # Dictation-only installs have no Homebrew whisper-cpp to build against: Cohere alone.
  if [ "$DICTATION" = 1 ]; then rm -f "$APP/naru-whisperd"; else build_whisperd; fi
  cat > "$RUN" <<RUNSH
#!/bin/bash
# Generated by scripts/naru-voice-launchd.sh.
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
cd "$APP" || exit 1
"$VENV/bin/python" "$APP/naru_voice_server.py" &
child=\$!
trap 'kill -TERM "\$child" 2>/dev/null; wait "\$child"; exit 0' TERM INT
wait "\$child"
RUNSH
  chmod 700 "$RUN"
}

write_plist() {
  mkdir -p "$(dirname "$PLIST")" "$LOGS"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$RUN</string></array>
  <key>WorkingDirectory</key><string>$APP</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>NARU_OWNER_LOGINS</key><string>$OWNERS</string>
    <key>NARU_VOICE_PORT</key><string>$PORT</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOGS/voice.out.log</string>
  <key>StandardErrorPath</key><string>$LOGS/voice.err.log</string>
</dict>
</plist>
PLIST
  plutil -lint "$PLIST" >/dev/null
}

case "${1:-}" in
  install|install-dictation)
    if [ "$1" = install-dictation ]; then
      DICTATION=1
      [ "$(uname -m)" = arm64 ] || [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] ||
        { echo "error: platform: Cohere Transcribe runs on Apple-silicon Macs only" >&2; exit 2; }
      step prepare
      ensure_python
    fi
    ensure_venv
    [ "$DICTATION" = 1 ] && step start
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    for _ in $(seq 1 20); do launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break; sleep 0.5; done
    write_run_script
    write_plist
    launchctl bootstrap "$DOMAIN" "$PLIST"
    for _ in $(seq 1 30); do
      if curl -sf "http://127.0.0.1:$PORT/health" >/dev/null; then
        echo "naru voice answering on 127.0.0.1:$PORT"
        [ "$DICTATION" = 1 ] && add_env_lines
        exit 0
      fi
      sleep 1
    done
    echo "error: start: naru voice did not come up; see $LOGS/voice.err.log" >&2; exit 1 ;;
  uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST" "$RUN"
    remove_env_lines
    echo "removed $LABEL" ;;
  status)
    launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -E 'state =|pid =|runs =' || echo "$LABEL not loaded"
    curl -s "http://127.0.0.1:$PORT/health" || true; echo ;;
  *)
    sed -n '2,16p' "$0"; exit 2 ;;
esac
