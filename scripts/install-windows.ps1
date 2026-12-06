# Install naru on this Windows PC, start to finish (README "Install with Claude", INSTALL.md).
#
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -CheckOnly        only report what is there / missing
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1                   install naru (needs git, Node 22, claude)
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -InstallMissing   first install missing git / Node 22 / Claude Code with winget
#   ... -Language en|ko                                                                      default language (auto-detected from Windows when omitted)
#   ... -SkipAside -SkipDesktop -SkipVoice                                                   leave out Aside / the desktop app / dictation
#
# Steps: prerequisites -> npm ci -> build the screen -> background task "naru" (scripts\naru-server-windows.ps1)
# -> dictation engine (scripts\naru-voice-windows.ps1) -> CLAUDE_CLI_PATH in apps\web\.env -> Aside (optional)
# -> desktop app installer -> naru-doctor -> open naru.
# Safe to run again. It never opens naru to the network (HOST=127.0.0.1) and never pipes a download into iex.
param([switch]$CheckOnly, [switch]$InstallMissing, [switch]$SkipAside, [switch]$SkipDesktop, [switch]$SkipVoice, [string]$Language = '')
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
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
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
function NodeMajor {
  $node = Find 'node.exe'
  if (-not $node) { return $null }
  # `node --version` (v22.22.3): Windows PowerShell 5.1 strips quotes inside arguments to native programs.
  try { return [int](((& $node.Source --version) | Select-Object -First 1).TrimStart('v').Split('.')[0]) } catch { return $null }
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
$major = NodeMajor
$claude = FindClaude
$winget = Find 'winget.exe'
Write-Output ("  git:         " + $(if ($git) { $git.Source } else { 'MISSING  (winget install --id Git.Git -e)' }))
Write-Output ("  node:        " + $(if ($major -eq 22) { "v22 ($((Find 'node.exe').Source))" } elseif ($major) { "v$major - naru needs Node 22  (winget install --id OpenJS.NodeJS.22 -e)" } else { 'MISSING  (winget install --id OpenJS.NodeJS.22 -e)' }))
Write-Output ("  claude:      " + $(if ($claude) { $claude.Source } else { 'MISSING  (winget install --id Anthropic.ClaudeCode -e)' }))
Write-Output ("  winget:      " + $(if ($winget) { 'yes' } else { 'no' }))
Write-Output ("  tailscale:   " + $(if (Find 'tailscale.exe') { 'yes' } else { 'no (only needed to reach naru from other devices)' }))
$asideCmd = Find 'aside.exe'; if (-not $asideCmd) { $asideCmd = Find 'aside' }
Write-Output ("  aside:       " + $(if ($asideCmd) { $asideCmd.Source } else { 'no (optional: your own browser agent, https://aside.com/download)' }))
$voiceTask = Get-ScheduledTask -TaskName 'naru-voice' -ErrorAction SilentlyContinue
Write-Output ("  dictation:   " + $(if ($voiceTask) { "installed (task naru-voice: $($voiceTask.State))" } else { 'not installed (about 600 MB download, CPU only)' }))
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
  if (-not $major) { Winget-Install 'OpenJS.NodeJS.22'; $major = NodeMajor }
  if (-not $claude) { Winget-Install 'Anthropic.ClaudeCode'; $claude = FindClaude }
}
if (-not $git) { throw 'git is missing (winget install --id Git.Git -e), then open a new PowerShell and run this again.' }
if ($major -ne 22) { throw "naru needs Node 22 (found: $(if ($major) { "v$major" } else { 'none' })). Install it (winget install --id OpenJS.NodeJS.22 -e), open a new PowerShell, run this again." }
if (-not $claude) { throw 'Claude Code is missing (winget install --id Anthropic.ClaudeCode -e), then open a new PowerShell and run this again.' }
$nodeDir = Split-Path -Parent (Find 'node.exe').Source

# 2. packages and screen
Push-Location $Web
try {
  Say 'npm ci (a few minutes)'
  & npm ci --no-audit --no-fund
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
if (-not $SkipVoice) {
  Say "dictation engine (about 600 MB, once, language $DefaultLang)"
  try { & (Join-Path $PSScriptRoot 'naru-voice-windows.ps1') install -Language $DefaultLang -NoRestart }
  catch { Write-Output "  dictation was not set up: $($_.Exception.Message) - naru works without it; run scripts\naru-voice-windows.ps1 install later." }
}

# 5. tell the server default language and where claude is (the task's PATH can differ from this window's), then restart once if .env changed
if ((Test-Path $envFile) -and -not (Select-String -Path $envFile -Pattern '^NARU_DEFAULT_LANGUAGE=' -Quiet)) {
  Add-Content -Path $envFile -Value "NARU_DEFAULT_LANGUAGE=$DefaultLang" -Encoding ascii
  Say "NARU_DEFAULT_LANGUAGE=$DefaultLang"
}
if ((Test-Path $envFile) -and -not (Select-String -Path $envFile -Pattern '^CLAUDE_CLI_PATH=' -Quiet)) {
  Add-Content -Path $envFile -Value "CLAUDE_CLI_PATH=$($claude.Source)" -Encoding ascii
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
    & $asideCmd.Source skills install
    Write-Output '  If Aside is not signed in yet: sign in in the Aside app, then run "aside login" and confirm the code in Aside > Settings > Account > Devices.'
  } else {
    Say 'Aside is not installed: opening its download page (optional - install it, sign in, then run this script again to connect it)'
    Start-Process 'https://aside.com/download'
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
Write-Output 'naru is running. Create your account on the first screen (http://localhost:3001).'
if (-not $openedApp) { Start-Process 'http://localhost:3001' }
