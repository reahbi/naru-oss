#!/usr/bin/env bash
# Fetch upstream CloudCLI into vendor/cloudcli-upstream (gitignored) and show what changed
# since the base commit apps/web was copied from. Use it to decide which upstream fixes to port.
#   usage: scripts/cloudcli-upstream.sh [ref]     (default: origin/main)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
BASE=80fbeac124f917a9e67787777eb95a463582e62d   # keep in sync with docs/PORT_BASE.md
REF=${1:-origin/main}
DIR="$ROOT/vendor/cloudcli-upstream"
[ -d "$DIR/.git" ] || git clone -q https://github.com/siteboon/claudecodeui "$DIR"
git -C "$DIR" fetch -q origin
git -C "$DIR" checkout -q --detach "$REF"
echo "upstream: $(git -C "$DIR" log -1 --format='%h %cs %s')"
echo "base:     ${BASE:0:7}"
echo "--- upstream changes since base (src server shared electron):"
git -C "$DIR" diff --stat "$BASE" HEAD -- src server shared electron | tail -20
echo "--- see one file: git -C vendor/cloudcli-upstream diff $BASE HEAD -- <path>"
