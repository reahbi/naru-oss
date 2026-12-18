# Install naru on this Windows PC, start to finish (README "Install with Claude", INSTALL.md).
#
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -CheckOnly        only report what is there / missing
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1                   install naru (needs git and Node 22; brings the AI CLIs it finds up to date)
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -InstallMissing   first install missing git / Node 22 (and Claude Code if no AI CLI is present) with winget
#   ... -SkipAiUpdate                                                                        leave the installed Claude Code / agy versions as they are
#   ... -Language en|ko                                                                      default language (auto-detected from Windows when omitted)
#   ... -SkipAside -SkipDesktop                                                              leave out Aside / the desktop app
#   ... -WithVoice                                                                           also install dictation now (otherwise naru's first-run screen offers it)
#
# Steps: prerequisites -> npm ci -> build the screen -> background task "naru" (scripts\naru-server-windows.ps1)
# -> dictation engine only with -WithVoice (scripts\naru-voice-windows.ps1) -> CLAUDE_CLI_PATH in apps\web\.env -> Aside (optional)
# -> desktop app installer -> naru-doctor -> open naru.
# Safe to run again. It never opens naru to the network (HOST=127.0.0.1) and never pipes a download into iex.
# -SkipVoice is kept so older instructions still run; dictation is opt-in now.
param([switch]$CheckOnly, [switch]$InstallMissing, [switch]$SkipAside, [switch]$SkipDesktop, [switch]$WithVoice, [switch]$SkipVoice, [switch]$SkipAiUpdate, [string]$Language = '')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$DefaultLang = if ($Language) {
  if ($Language -match '^(?i)ko\b') { 'ko' } else { 'en' }
} else {
  try { if ((Get-Culture).Name -match '^(?i)ko\b') { 'ko' } else { 'en' } } catch { 'en' }
}

$Repo = Split-Path -Parent $PSScriptRoot
$Web = Join-Path $Repo 'apps\web'

function Say($text) { Write-Output "== $text" }
function Refresh-Path {
  $parts = @()
  foreach ($segment in @([Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User'), $env:Path)) {
    if (-not $segment) { continue }
    foreach ($entry in ($segment -split ';')) {
      $trimmed = $entry.Trim()
      if ($trimmed -and ($parts -notcontains $trimmed)) { $parts += $trimmed }
    }
  }
  $env:Path = $parts -join ';'
}
function Append-EnvLine($path, $line) {
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  $prefix = if ((Test-Path $path) -and ((Get-Item $path).Length -gt 0)) {
    $raw = [System.IO.File]::ReadAllText($path, $utf8NoBom)
    if ($raw.EndsWith("`n")) { '' } else { [Environment]::NewLine }
  } else { '' }
  [System.IO.File]::AppendAllText($path, "$prefix$line$([Environment]::NewLine)", $utf8NoBom)
}
function Find($name) { Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1 }
# claude.exe first: an npm install also leaves claude.ps1 / claude.cmd wrappers next to it.
function FindClaude {
  # npm's real claude.exe, the official installer, winget, then whatever is on PATH.
  foreach ($p in @("$env:APPDATA\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe", "$env:USERPROFILE\.local\bin\claude.exe", "$env:LOCALAPPDATA\Microsoft\WinGet\Links\claude.exe")) {
    if (Test-Path $p) { return Get-Command $p }
  }
  $c = Find 'claude.exe'; if (-not $c) { $c = Find 'claude' }; return $c
}
function FindNode22 {
  $candidates = @()
  if ($env:NARU_NODE_DIR) { $candidates += (Join-Path $env:NARU_NODE_DIR 'node.exe') }
  $candidates += 'C:\nvm4w\nodejs\node.exe'
  $fromPath = Find 'node.exe'
  if ($fromPath) { $candidates += $fromPath.Source }
  $firstFound = $null
  foreach ($exe in ($candidates | Select-Object -Unique)) {
    if (-not $exe -or -not (Test-Path $exe)) { continue }
    try {
      $maj = [int](((& $exe --version) | Select-Object -First 1).TrimStart('v').Split('.')[0])
      if (-not $firstFound) { $firstFound = @{ Source = $exe; Major = $maj } }
      if ($maj -eq 22) { return @{ Source = $exe; Major = 22 } }
    } catch {}
  }
  return $firstFound
}
function Winget-Install($id) {
  if (-not (Find 'winget.exe')) { throw "winget is not available. Install $id by hand (see README), then run this again." }
  Say "winget install $id"
  & winget install --id $id --exact --silent --accept-source-agreements --accept-package-agreements
  Refresh-Path
}

# 1. prerequisites (with this user's PATH as a new window would have it)
Refresh-Path
Say 'prerequisites'
$git = Find 'git.exe'
$nodeInfo = FindNode22
$major = if ($nodeInfo) { $nodeInfo.Major } else { $null }
$claude = FindClaude
$codex = Find 'codex.exe'; if (-not $codex) { $codex = Find 'codex' }
$gemini = Find 'agy.exe'; if (-not $gemini) { $gemini = Find 'agy' }
$hasAnyAi = [bool]($claude -or $codex -or $gemini)
$winget = Find 'winget.exe'
Write-Output ("  git:         " + $(if ($git) { $git.Source } else { 'MISSING  (winget install --id Git.Git -e)' }))
Write-Output ("  node:        " + $(if ($major -eq 22) { "v22 ($($nodeInfo.Source))" } elseif ($major) { "v$major - naru needs Node 22  (winget install --id OpenJS.NodeJS.22 -e, or set NARU_NODE_DIR)" } else { 'MISSING  (winget install --id OpenJS.NodeJS.22 -e)' }))
Write-Output ("  claude:      " + $(if ($claude) { $claude.Source } else { 'not installed (optional if using Codex or Gemini)' }))
Write-Output ("  codex:       " + $(if ($codex) { $codex.Source } else { 'not installed (optional)' }))
Write-Output ("  gemini agy:  " + $(if ($gemini) { $gemini.Source } else { 'not installed (optional)' }))
if (-not $hasAnyAi) { Write-Output "  AI CLI:      none yet - naru's first screen installs one with a button (or run with -InstallMissing for Claude Code)" }
Write-Output ("  winget:      " + $(if ($winget) { 'yes' } else { 'no' }))
Write-Output ("  tailscale:   " + $(if (Find 'tailscale.exe') { 'yes' } else { 'no (only needed to reach naru from other devices)' }))
$asideCmd = Find 'aside.exe'; if (-not $asideCmd) { $asideCmd = Find 'aside' }
Write-Output ("  aside:       " + $(if ($asideCmd) { $asideCmd.Source } else { 'no (optional: your own browser agent, https://aside.com/download)' }))
$voiceTask = Get-ScheduledTask -TaskName 'naru-voice' -ErrorAction SilentlyContinue
Write-Output ("  dictation:   " + $(if ($voiceTask) { "installed (task naru-voice: $($voiceTask.State))" } else { 'not installed (naru offers it on first run; about 600 MB, CPU only)' }))
$desktopExe = Join-Path $env:LOCALAPPDATA 'Programs\naru\naru.exe'
Write-Output ("  desktop app: " + $(if (Test-Path $desktopExe) { $desktopExe } else { 'not installed' }))
if ($claude) {
  $loggedIn = $false
  try { $loggedIn = ((& $claude.Source auth status --json 2>$null) | ConvertFrom-Json).loggedIn -eq $true } catch {}
  Write-Output ("  claude login: " + $(if ($loggedIn) { 'yes' } else { 'NO - run `claude` once and log in (a browser opens)' }))
}
$busy = Get-NetTCPConnection -LocalPort 3001 -State Listen -ErrorAction SilentlyContinue
if ($busy) { Write-Output "  port 3001:   in use (pid $($busy[0].OwningProcess)) - naru already running, or another program" }
if ($CheckOnly) { exit 0 }

if ($InstallMissing) {
  if (-not $git) { Winget-Install 'Git.Git'; $git = Find 'git.exe' }
  if (-not $major) { Winget-Install 'OpenJS.NodeJS.22'; $nodeInfo = FindNode22; $major = if ($nodeInfo) { $nodeInfo.Major } else { $null } }
  if (-not $hasAnyAi) { Winget-Install 'Anthropic.ClaudeCode'; $claude = FindClaude; $hasAnyAi = [bool]$claude }
}
if (-not $git) { throw 'git is missing (winget install --id Git.Git -e), then open a new PowerShell and run this again.' }
if ($major -ne 22) { throw "naru needs Node 22 (found: $(if ($major) { "v$major" } else { 'none' })). Install it (winget install --id OpenJS.NodeJS.22 -e) or set NARU_NODE_DIR, open a new PowerShell, and run this again." }
# Bring the AI CLIs that are here up to date (ai-cli-install). Never fatal: naru installs either way.
if (-not $SkipAiUpdate) {
  foreach ($cli in @($claude, $gemini)) {
    if (-not $cli) { continue }
    Say "$($cli.Name) update"
    try { & $cli.Source update } catch { Write-Output "  $($cli.Name) update did not finish; it updates itself later" }
  }
}
# No AI CLI is not a stop: naru carries Codex, and its first screen installs Claude Code or agy with a button.
if (-not $hasAnyAi) { Write-Output "  no AI CLI yet - naru's first screen will offer to install one" }
$nodeDir = Split-Path -Parent $nodeInfo.Source
$env:Path = "$nodeDir;" + $env:Path

# 2. packages and screen
Push-Location $Web
try {
  Say 'npm ci (a few minutes)'
  & npm ci --no-audit --no-fund --include=dev
  if ($LASTEXITCODE -ne 0) { throw 'npm ci failed. If it says a native module could not be built, install the C++ build tools (INSTALL.md) and run this again.' }
  Say 'build the screen'
  & npm run build:client
  if ($LASTEXITCODE -ne 0) { throw 'npm run build:client failed.' }
} finally { Pop-Location }

# 3. background task "naru" (writes apps\web\.env when there is none)
Say 'background task "naru"'
$env:NARU_NODE_DIR = $nodeDir
& (Join-Path $PSScriptRoot 'naru-server-windows.ps1') install

$envFile = Join-Path $Web '.env'
$envBefore = if (Test-Path $envFile) { Get-Content -Raw $envFile } else { '' }

# 4. dictation (speak instead of typing): whisper.cpp on the CPU, 127.0.0.1 only. naru works without it.
# Opt-in (2026-12-09): naru's first-run screen asks "speak to type?" and installs it there.
if ($WithVoice -and -not $SkipVoice) {
  Say "dictation engine (about 600 MB, once, language $DefaultLang)"
  try { & (Join-Path $PSScriptRoot 'naru-voice-windows.ps1') install -Language $DefaultLang -NoRestart }
  catch { Write-Output "  dictation was not set up: $($_.Exception.Message) - naru works without it; run scripts\naru-voice-windows.ps1 install later." }
}

# 5. tell the server default language and where claude is (the task's PATH can differ from this window's), then restart once if .env changed
if ((Test-Path $envFile) -and -not (Select-String -Path $envFile -Pattern '^NARU_DEFAULT_LANGUAGE=' -Quiet)) {
  Append-EnvLine $envFile "NARU_DEFAULT_LANGUAGE=$DefaultLang"
  Say "NARU_DEFAULT_LANGUAGE=$DefaultLang"
}
if ($claude -and (Test-Path $envFile) -and -not (Select-String -Path $envFile -Pattern '^CLAUDE_CLI_PATH=' -Quiet)) {
  Append-EnvLine $envFile "CLAUDE_CLI_PATH=$($claude.Source)"
  Say "CLAUDE_CLI_PATH=$($claude.Source)"
}
if ((Test-Path $envFile) -and (Get-Content -Raw $envFile) -ne $envBefore) {
  Say 'apps\web\.env changed -> restart'
  & (Join-Path $PSScriptRoot 'naru-server-windows.ps1') install
}

# 6. Aside (optional): the user's own signed-in browser for web work. naru works without it.
if (-not $SkipAside) {
  if ($asideCmd) {
    Say 'Aside: put its browser skill into the coding agents'
    try { & $asideCmd.Source skills install } catch { Write-Output "  Aside skill install skipped: $($_.Exception.Message)" }
    Write-Output '  If Aside is not signed in yet: sign in in the Aside app, then run "aside login" and confirm the code in Aside > Settings > Account > Devices.'
  } else {
    Say 'Aside is not installed (optional - naru works with its built-in side browser; install from https://aside.com/download if you want it)'
  }
}

# 7. desktop app: the real side-browser pane and desktop notifications live there
$openedApp = $false
if (-not $SkipDesktop) {
  if (Test-Path $desktopExe) {
    Say 'desktop app: already installed'
  } else {
    Say 'desktop app: building its installer (a few minutes)'
    Push-Location $Web
    try { & npm run desktop:naru:dist:win; $built = ($LASTEXITCODE -eq 0) } finally { Pop-Location }
    $setup = Get-ChildItem (Join-Path $Web 'release\naru-desktop') -Filter '*Setup*.exe' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($built -and $setup) {
      Say "opening the installer ($($setup.Name)) - click through it; Windows may warn that the app is not signed (More info > Run anyway)"
      Start-Process $setup.FullName
      $openedApp = $true
    } else {
      Write-Output '  The desktop app could not be built; naru still works in the browser.'
    }
  }
}

# 8. check, then open naru
Say 'naru-doctor'
& node (Join-Path $PSScriptRoot 'naru-doctor.mjs')
Write-Output ''
Write-Output 'naru is running. Open http://localhost:3001 - no password is needed on this computer (optional lock in Settings > Security).'
if (-not $openedApp) { Start-Process 'http://localhost:3001' }
