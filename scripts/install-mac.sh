#!/usr/bin/env bash
# Install naru on this Mac, start to finish (the README's quick start, INSTALL.md).
#
#   scripts/install-mac.sh --check-only        only report what is there / missing
#   scripts/install-mac.sh                     install naru (needs git and Node 22; brings the AI CLIs it finds up to date)
#   scripts/install-mac.sh --install-missing   first install missing Node 22 with Homebrew, and Claude Code with its official installer if no AI CLI is present
#   ... --skip-ai-update                       leave the installed Claude Code / agy versions as they are
#   ... --language en|ko                       default server language (auto-detected from macOS when omitted)
#   ... --skip-aside --skip-desktop            leave out Aside / the desktop app
#
# Steps: prerequisites -> npm ci -> build the screen -> LaunchAgent (scripts/naru-server-launchd.sh)
# -> Aside (optional) -> desktop app -> naru-doctor -> open naru. Safe to run again. Never opens naru to the network.
set -euo pipefail

# Ensure standard Homebrew and user CLI bins are searchable (e.g. right after installing Homebrew on Apple Silicon).
for p in /opt/homebrew/bin /usr/local/bin "$HOME/.local/bin"; do
  case ":$PATH:" in
    *":$p:"*) ;;
    *) [ -d "$p" ] && export PATH="$p:$PATH" ;;
  esac
done

REPO="$(cd "$(dirname "$0")/.." && pwd)"
WEB="$REPO/apps/web"
CHECK_ONLY=0; INSTALL_MISSING=0; SKIP_ASIDE=0; SKIP_DESKTOP=0; SKIP_AI_UPDATE=0; REQ_LANG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check-only) CHECK_ONLY=1 ;;
    --install-missing) INSTALL_MISSING=1 ;;
    --skip-aside) SKIP_ASIDE=1 ;;
    --skip-desktop) SKIP_DESKTOP=1 ;;
    --skip-ai-update) SKIP_AI_UPDATE=1 ;;
    --language) shift; REQ_LANG="${1:-}" ;;
    --language=*) REQ_LANG="${1#*=}" ;;
  esac
  shift
done
detect_lang() {
  if [ -n "$REQ_LANG" ]; then
    case "$REQ_LANG" in ko|ko-*|KO|KO-*) echo "ko" ;; *) echo "en" ;; esac
    return
  fi
  local os_lang
  os_lang="$(defaults read -g AppleLanguages 2>/dev/null | head -n 3 | tr -d ' \n\"(),' || true)"
  case "$os_lang" in ko*|*ko-*) echo "ko" ;; *) echo "en" ;; esac
}
DEFAULT_LANG="$(detect_lang)"
say() { echo "== $*"; }

node22() {
  for n in "${NARU_NODE_BIN:+$NARU_NODE_BIN/node}" /opt/homebrew/opt/node@22/bin/node /usr/local/opt/node@22/bin/node "$(command -v node 2>/dev/null || true)"; do
    [ -n "$n" ] && [ -x "$n" ] && [ "$("$n" -p 'process.versions.node.split(".")[0]' 2>/dev/null)" = 22 ] && { echo "$n"; return; }
  done
}

say prerequisites
NODE="$(node22 || true)"
CLAUDE_BIN="$(command -v claude || true)"
CODEX_BIN="$(command -v codex || true)"
GEMINI_BIN="$(command -v agy || true)"
HAS_ANY_AI=0
[ -n "$CLAUDE_BIN" ] || [ -n "$CODEX_BIN" ] || [ -n "$GEMINI_BIN" ] && HAS_ANY_AI=1
echo "  git:        $(command -v git || echo 'MISSING  (xcode-select --install)')"
echo "  node 22:    ${NODE:-MISSING  (brew install node@22)}"
echo "  claude:     ${CLAUDE_BIN:-not installed  (optional if using Codex or Gemini)}"
echo "  codex:      ${CODEX_BIN:-not installed  (optional)}"
echo "  gemini agy: ${GEMINI_BIN:-not installed  (optional)}"
if [ "$HAS_ANY_AI" = 0 ]; then
  echo "  AI CLI:     none yet — naru's first screen installs one with a button (or run with --install-missing for Claude Code)"
fi
echo "  homebrew:   $(command -v brew || echo no)"
echo "  tailscale:  $(command -v tailscale || { [ -d /Applications/Tailscale.app ] && echo /Applications/Tailscale.app; } || echo 'no (only needed to reach naru from other devices)')"
echo "  aside:      $(command -v aside || echo 'no (optional: your own browser agent, https://aside.com/download)')"
APP_DIR=""; for d in /Applications/naru.app "$HOME/Applications/naru.app"; do [ -d "$d" ] && APP_DIR="$d"; done
echo "  desktop app: ${APP_DIR:-not installed}"
if [ -n "$CLAUDE_BIN" ]; then
  claude auth status --json 2>/dev/null | grep -q '"loggedIn": *true' && echo "  claude login: yes" || echo "  claude login: NO — run \`claude\` once and log in"
fi
case "$REPO" in "$HOME/Documents"*|"$HOME/Desktop"*|"$HOME/Downloads"*)
  echo "  WARNING: $REPO is under Documents/Desktop/Downloads. macOS can stop the server with a hidden privacy prompt; move the clone to ~/naru." ;;
esac
lsof -nP -iTCP:3001 -sTCP:LISTEN 2>/dev/null | tail -n +2 | head -1 | sed 's/^/  port 3001 in use: /' || true
[ "$CHECK_ONLY" = 1 ] && exit 0

if [ "$INSTALL_MISSING" = 1 ]; then
  if [ -z "$NODE" ]; then
    command -v brew >/dev/null || { echo "Homebrew is needed to install Node 22 (https://brew.sh)" >&2; exit 1; }
    say "brew install node@22"; brew install node@22; NODE="$(node22 || true)"
  fi
  if [ "$HAS_ANY_AI" = 0 ]; then
    # The official per-user installer (ai-cli-install): no Homebrew, no password.
    say "install Claude Code (official installer)"
    curl -fsSL https://claude.ai/install.sh | bash || echo "  Claude Code did not install; naru's first screen can try again"
    case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac
    CLAUDE_BIN="$(command -v claude || true)"
    [ -n "$CLAUDE_BIN" ] && HAS_ANY_AI=1
  fi
fi
# Bring the AI CLIs that are here up to date. Never fatal: naru installs either way.
if [ "$SKIP_AI_UPDATE" = 0 ]; then
  if [ -n "$CLAUDE_BIN" ]; then
    case "$CLAUDE_BIN" in
      */homebrew/*|/usr/local/*) say "brew upgrade --cask claude-code"; brew upgrade --cask claude-code 2>/dev/null || true ;;
      *) say "claude update"; "$CLAUDE_BIN" update || echo "  claude update did not finish; it updates itself later" ;;
    esac
  fi
  [ -z "$GEMINI_BIN" ] || { say "agy update"; "$GEMINI_BIN" update || echo "  agy update did not finish; it updates itself later"; }
fi
command -v git >/dev/null || { echo "git is missing: xcode-select --install" >&2; exit 1; }
[ -n "$NODE" ] || { echo "naru needs Node 22: brew install node@22 (or set NARU_NODE_BIN)" >&2; exit 1; }
# No AI CLI is not a stop: naru carries Codex, and its first screen installs Claude Code or agy with a button.
[ "$HAS_ANY_AI" = 1 ] || echo "  no AI CLI yet — naru's first screen will offer to install one"
export PATH="$(dirname "$NODE"):$PATH"
export NARU_NODE_BIN="$(dirname "$NODE")"

say "npm ci (a few minutes)"
(cd "$WEB" && npm ci --no-audit --no-fund --include=dev)
say "build the screen"
(cd "$WEB" && npm run build:client)
# Write default language before starting LaunchAgent so the server only starts once.
if [ -f "$WEB/.env" ] && ! grep -q '^NARU_DEFAULT_LANGUAGE=' "$WEB/.env"; then
  printf '\nNARU_DEFAULT_LANGUAGE=%s\n' "$DEFAULT_LANG" >> "$WEB/.env"
  say "NARU_DEFAULT_LANGUAGE=$DEFAULT_LANG"
elif [ ! -f "$WEB/.env" ]; then
  printf 'NARU_DEFAULT_LANGUAGE=%s\n' "$DEFAULT_LANG" > "$WEB/.env"
  say "NARU_DEFAULT_LANGUAGE=$DEFAULT_LANG"
fi
say "LaunchAgent com.claude.naru"
"$REPO/scripts/naru-server-launchd.sh" install
# Aside (optional): the user's own signed-in browser for web work. naru works without it.
if [ "$SKIP_ASIDE" = 0 ]; then
  if command -v aside >/dev/null; then
    say "Aside: put its browser skill into the coding agents"
    aside skills install || true
    echo "  If Aside is not signed in yet: sign in in the Aside app, then run 'aside login' and confirm the code in Aside > Settings > Account > Devices."
  else
    say "Aside is not installed (optional — naru works with its built-in side browser; install from https://aside.com/download if you want it)"
  fi
fi

# Desktop app: the real side-browser pane and desktop notifications live there. Never replaces one that exists.
if [ "$SKIP_DESKTOP" = 0 ]; then
  if [ -n "$APP_DIR" ]; then
    say "desktop app: already installed ($APP_DIR)"
  else
    say "desktop app: building (a few minutes)"
    if (cd "$WEB" && npm run desktop:naru:dist:mac); then
      BUILT="$(ls -d "$WEB"/release/naru-desktop/mac*/naru.app 2>/dev/null | head -1 || true)"
      if [ -n "$BUILT" ]; then
        mkdir -p "$HOME/Applications" && cp -R "$BUILT" "$HOME/Applications/" && APP_DIR="$HOME/Applications/naru.app"
        say "desktop app: installed in ~/Applications"
      fi
    else
      echo "  The desktop app could not be built; naru still works in the browser."
    fi
  fi
fi

say naru-doctor
node "$REPO/scripts/naru-doctor.mjs" || true
echo
echo "naru is running. Open http://localhost:3001 — no password is needed on this computer (optional lock in Settings > Security)."
if [ -n "$APP_DIR" ] && [ "$SKIP_DESKTOP" = 0 ]; then open "$APP_DIR" || open "http://localhost:3001"; else open "http://localhost:3001"; fi
