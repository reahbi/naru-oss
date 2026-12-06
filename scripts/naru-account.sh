#!/usr/bin/env bash
# naru login account helper (macOS). The password lives only in the Mac Keychain
# (service "naru", account = NARU_ACCOUNT, else NARU_USER in apps/web/.env, else "admin"); it is never printed or put on a command line,
# only piped through stdin.
#
#   scripts/naru-account.sh check [url]                 log in from this Mac (default http://127.0.0.1:3001)
#   scripts/naru-account.sh check-ssh <ssh> <url>       log in from another computer over SSH (Windows PowerShell)
#   scripts/naru-account.sh register-ssh <ssh> [port]   create the same account on that computer's own
#                                                       naru server (127.0.0.1:<port>), only while it has none (M3)
#
# Read the password yourself: security find-generic-password -s naru -a <account> -w
set -euo pipefail

SERVICE=naru
ENV_USER="$(sed -n 's/^NARU_USER=//p' "$(dirname "$0")/../apps/web/.env" 2>/dev/null | tail -1)"
ACCOUNT="${NARU_ACCOUNT:-${ENV_USER:-admin}}"

password() {
  security find-generic-password -s "$SERVICE" -a "$ACCOUNT" -w
}

# Runs a PowerShell script on the remote Windows host; stdin is passed through.
remote_ps() {
  local ssh_target="$1" script="$2" encoded
  encoded="$(printf '%s' "\$ProgressPreference='SilentlyContinue'; $script" | iconv -t UTF-16LE | base64 | tr -d '\n')"
  ssh "$ssh_target" "powershell -NoProfile -NonInteractive -EncodedCommand $encoded"
}

cmd="${1:-}"
case "$cmd" in
  check)
    url="${2:-http://127.0.0.1:3001}"
    password | NARU_URL="$url" NARU_USER="$ACCOUNT" node -e '
      const pw = require("fs").readFileSync(0, "utf8").replace(/\r?\n$/, "");
      fetch(process.env.NARU_URL + "/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: process.env.NARU_USER, password: pw }),
      }).then(async (r) => {
        const j = await r.json().catch(() => ({}));
        console.log(`login ${process.env.NARU_URL}: HTTP ${r.status}, success=${Boolean(j.success)}`);
        process.exit(r.ok && j.success ? 0 : 1);
      }).catch((e) => { console.error(e.message); process.exit(1); });'
    ;;
  check-ssh)
    [ $# -ge 3 ] || { echo "usage: $0 check-ssh <ssh-target> <url>" >&2; exit 2; }
    password | remote_ps "$2" "\$p=[Console]::In.ReadLine(); \$b=@{username='$ACCOUNT';password=\$p}|ConvertTo-Json; try { \$r=Invoke-RestMethod -Method Post -Uri '$3/api/auth/login' -ContentType application/json -Body \$b; \"login $3 from \$(\$env:COMPUTERNAME): success=\$(\$r.success)\"; if (-not \$r.success) { exit 1 } } catch { \"ERR \$(\$_.Exception.Message)\"; exit 1 }"
    ;;
  register-ssh)
    [ $# -ge 2 ] || { echo "usage: $0 register-ssh <ssh-target> [port]" >&2; exit 2; }
    port="${3:-3001}"
    password | remote_ps "$2" "\$p=[Console]::In.ReadLine(); \$base='http://127.0.0.1:$port/api/auth'; try { \$s=Invoke-RestMethod -Uri \"\$base/status\" } catch { \"ERR naru server not answering on 127.0.0.1:$port\"; exit 1 }; if (-not \$s.needsSetup) { 'An account already exists there; nothing to do.'; exit 1 }; \$b=@{username='$ACCOUNT';password=\$p}|ConvertTo-Json; try { \$r=Invoke-RestMethod -Method Post -Uri \"\$base/register\" -ContentType application/json -Body \$b; \"registered '$ACCOUNT' on \$(\$env:COMPUTERNAME): success=\$(\$r.success)\" } catch { \"ERR \$(\$_.Exception.Message)\"; exit 1 }"
    ;;
  *)
    sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
