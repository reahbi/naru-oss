#!/usr/bin/env bash
# Optional naru deck plugin installer for macOS (Elgato Stream Deck / OpenDeck).
#
#   scripts/install-deck-mac.sh --check-only            report detected host app & plugin state
#   scripts/install-deck-mac.sh                         install/update com.naru.deck.sdPlugin
#   scripts/install-deck-mac.sh --host elgato|opendeck  choose target host explicitly
#
# Safe by design:
# - Never overwrites your existing Stream Deck or OpenDeck profiles.
# - After install, restart the host app and drag "naru -> naru" onto one empty slot.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
PLUGIN_ID="com.naru.deck.sdPlugin"
SRC="$REPO/apps/deck/plugin/$PLUGIN_ID"
CHECK_ONLY=0
HOST_PREF="auto"

while [ $# -gt 0 ]; do
  case "$1" in
    --check-only) CHECK_ONLY=1 ;;
    --host) shift; HOST_PREF="${1:-auto}" ;;
    --host=*) HOST_PREF="${1#*=}" ;;
    -h|--help)
      sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
  esac
  shift
done

say() { echo "== $*"; }

find_app() {
  for p in "$@"; do
    [ -d "$p" ] && { echo "$p"; return 0; }
  done
  return 1
}

ELGATO_APP="$(find_app "/Applications/Elgato Stream Deck.app" "$HOME/Applications/Elgato Stream Deck.app" || true)"
OPENDECK_APP="$(find_app "/Applications/OpenDeck.app" "$HOME/Applications/OpenDeck.app" || true)"

ELGATO_PLUGINS="$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins"
OPENDECK_PLUGINS="$HOME/Library/Application Support/me.amankhanna.opendeck/plugins"

WS_DIR=""
for candidate in "$REPO/apps/web/node_modules/ws" "$REPO/apps/deck/node_modules/ws"; do
  if [ -f "$candidate/package.json" ]; then
    WS_DIR="$candidate"
    break
  fi
done

plugin_ver() {
  local manifest="$1/manifest.json"
  [ -f "$manifest" ] || return 0
  sed -n 's/.*"Version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$manifest" | head -1
}

SRC_VER="$(plugin_ver "$SRC")"
ELGATO_VER="$(plugin_ver "$ELGATO_PLUGINS/$PLUGIN_ID")"
OPENDECK_VER="$(plugin_ver "$OPENDECK_PLUGINS/$PLUGIN_ID")"

say "deck environment (macOS)"
echo "  Elgato Stream Deck: ${ELGATO_APP:-not installed}"
echo "  OpenDeck (optional): ${OPENDECK_APP:-not installed}"
echo "  bundled plugin:     ${SRC_VER:-MISSING ($SRC)}"
echo "  installed (Elgato): ${ELGATO_VER:-not installed}"
echo "  installed (OpenDeck): ${OPENDECK_VER:-not installed}"
echo "  ws dependency:      ${WS_DIR:-MISSING (run 'cd apps/web && npm ci' first)}"

[ "$CHECK_ONLY" = 1 ] && exit 0

[ -f "$SRC/manifest.json" ] || { echo "Bundled deck plugin not found at $SRC" >&2; exit 1; }
[ -n "$WS_DIR" ] || { echo "ws package not found. Run 'cd apps/web && npm ci' first." >&2; exit 1; }

TARGET_HOST="$HOST_PREF"
if [ "$TARGET_HOST" = "auto" ]; then
  if [ -n "$ELGATO_APP" ]; then
    TARGET_HOST="elgato"
  elif [ -n "$OPENDECK_APP" ]; then
    TARGET_HOST="opendeck"
  else
    TARGET_HOST="elgato"
  fi
fi

case "$TARGET_HOST" in
  elgato)   PLUGINS_DIR="$ELGATO_PLUGINS"; HOST_LABEL="Elgato Stream Deck" ;;
  opendeck) PLUGINS_DIR="$OPENDECK_PLUGINS"; HOST_LABEL="OpenDeck" ;;
  *) echo "Unknown --host '$TARGET_HOST' (use auto, elgato, or opendeck)" >&2; exit 1 ;;
esac

TARGET_DIR="$PLUGINS_DIR/$PLUGIN_ID"
STAGE_DIR="$TARGET_DIR.incoming-$$"
BACKUP_DIR="$TARGET_DIR.old-$$"

say "installing $PLUGIN_ID ($SRC_VER) for $HOST_LABEL"
mkdir -p "$PLUGINS_DIR"
rm -rf "$STAGE_DIR" "$BACKUP_DIR"
cp -R "$SRC" "$STAGE_DIR"
rm -rf "$STAGE_DIR/logs" "$STAGE_DIR/node_modules"
mkdir -p "$STAGE_DIR/node_modules/ws"
cp -R "$WS_DIR/." "$STAGE_DIR/node_modules/ws/"
rm -rf "$STAGE_DIR/node_modules/ws/test" "$STAGE_DIR/node_modules/ws/bench" "$STAGE_DIR/node_modules/ws/.github"

if [ -d "$TARGET_DIR" ]; then
  mv "$TARGET_DIR" "$BACKUP_DIR"
fi
mv "$STAGE_DIR" "$TARGET_DIR"
rm -rf "$BACKUP_DIR"

echo
echo "Installed naru deck plugin ($SRC_VER) into $TARGET_DIR."
if [ -z "$ELGATO_APP" ] && [ -z "$OPENDECK_APP" ]; then
  echo "Note: Neither Elgato Stream Deck nor OpenDeck was detected yet."
  echo "  Install Elgato Stream Deck (https://www.elgato.com/downloads) or OpenDeck (GPL-3.0, separate install),"
  echo "  then open it to see the naru plugin."
else
  echo "Next step (your existing profiles were not modified):"
  echo "  1. Restart $HOST_LABEL."
  echo "  2. Drag 'naru -> naru' onto one empty slot on your main screen."
fi
echo "Optional: open naru Settings > Computer > Deck to choose your device layout & summary mode."
