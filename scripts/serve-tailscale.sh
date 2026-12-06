#!/usr/bin/env bash
# Expose the local naru server (127.0.0.1:3001) to the tailnet with `tailscale serve`
# (HTTPS, tailnet only). Never funnel. See docs/PLAN.md D6 and §8.
#
# Refuses to run until the first login account exists: while CloudCLI has no
# account, anyone who can reach the page can register as its owner.
#
# Usage: scripts/serve-tailscale.sh [port]     (macOS; Windows uses `tailscale serve --bg 3001`, M3)
set -euo pipefail

PORT="${1:-3001}"

if command -v tailscale >/dev/null 2>&1; then
  TS=tailscale
elif [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then
  TS=/Applications/Tailscale.app/Contents/MacOS/Tailscale
else
  echo "tailscale CLI not found" >&2
  exit 1
fi

status="$(curl -fsS "http://127.0.0.1:${PORT}/api/auth/status")" || {
  echo "naru server is not answering on 127.0.0.1:${PORT}" >&2
  exit 1
}
case "$status" in
  *'"needsSetup":false'*) ;;
  *)
    echo "No login account yet. Register it first at http://localhost:${PORT} on this machine." >&2
    exit 1
    ;;
esac

if lsof -nP -iTCP:"${PORT}" -sTCP:LISTEN | awk 'NR > 1 { print $9 }' | grep -qv '^127\.0\.0\.1:'; then
  echo "Port ${PORT} is listening beyond 127.0.0.1. Set HOST=127.0.0.1 first." >&2
  exit 1
fi

"$TS" serve --bg "$PORT"
"$TS" serve status

funnel="$("$TS" funnel status 2>&1 || true)"
echo "$funnel"
if printf '%s\n' "$funnel" | grep -qi 'Funnel on'; then
  echo "Funnel is ON. Turn it off: $TS funnel reset" >&2
  exit 1
fi
echo "OK: tailnet only (funnel off)."
