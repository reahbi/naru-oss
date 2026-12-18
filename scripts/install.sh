#!/usr/bin/env bash
# Install naru on this Mac or Linux computer from a release (docs/specs/update-release.md).
# Needs only curl and tar: the release brings its own Node, the server, the screen and the desktop app.
#
#   curl -fsSL -o "${TMPDIR:-/tmp}/naru-install.sh" https://github.com/reahbi/naru-oss/releases/latest/download/install.sh && bash "${TMPDIR:-/tmp}/naru-install.sh"
#   bash naru-install.sh --port 3002                any option of `naru-release.mjs install`:
#                                            --port, --no-service, --no-desktop, --desktop-dir, --root
#
# NARU_RELEASE_FEED points at another release folder or URL (tests).
set -euo pipefail

FEED="${NARU_RELEASE_FEED:-https://github.com/reahbi/naru-oss/releases/latest/download/}"
case "$FEED" in */) ;; *) FEED="$FEED/" ;; esac

say() { printf '\n== %s\n' "$*"; }
die() { printf 'naru install: %s\n' "$*" >&2; exit 1; }

case "$(uname -s)" in
  Darwin) OS=darwin ;;
  Linux) OS=linux ;;
  *) die "this installer is for macOS and Linux; on Windows use install.ps1" ;;
esac
case "$(uname -m)" in
  arm64|aarch64) ARCH=arm64 ;;
  x86_64|amd64) ARCH=x64 ;;
  *) die "unsupported processor: $(uname -m)" ;;
esac
KEY="$OS-$ARCH"

get() {
  case "$1" in
    file://*) cp "${1#file://}" "$2" ;;
    /*) cp "$1" "$2" ;;
    *) curl -fL --retry 3 --retry-delay 2 -sS -o "$2" "$1" ;;
  esac
}

TMP="$(mktemp -d "${TMPDIR:-/tmp}/naru-install.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

say "naru for $KEY"
get "${FEED}assets.txt" "$TMP/assets.txt" || die "cannot read the release list at ${FEED}"
LINE="$(awk -v k="$KEY" '$1 == k { print; exit }' "$TMP/assets.txt")"
[ -n "$LINE" ] || die "there is no naru release for $KEY yet"
FILE="$(echo "$LINE" | awk '{print $2}')"
SHA="$(echo "$LINE" | awk '{print $3}')"

say "downloading $FILE"
get "${FEED}${FILE}" "$TMP/$FILE" || die "download failed"
if command -v shasum >/dev/null; then GOT="$(shasum -a 256 "$TMP/$FILE" | awk '{print $1}')"; else GOT="$(sha256sum "$TMP/$FILE" | awk '{print $1}')"; fi
[ "$GOT" = "$SHA" ] || die "the download does not match the release list (expected $SHA, got $GOT)"

say "unpacking"
mkdir -p "$TMP/bundle"
tar -xzf "$TMP/$FILE" -C "$TMP/bundle"

if ! command -v claude >/dev/null && ! command -v codex >/dev/null && ! command -v agy >/dev/null; then
  echo "note: no AI CLI (claude, codex or agy) found. naru works with them: install Claude Code from https://code.claude.com"
fi

say "installing"
# The bundle's own Node checks the signed release list and moves the bundle into place.
"$TMP/bundle/node/bin/node" "$TMP/bundle/scripts/naru-release.mjs" install --feed "$FEED" --bundle-dir "$TMP/bundle" --archive-sha "$SHA" "$@"
