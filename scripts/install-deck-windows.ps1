# Optional naru deck plugin installer for Windows (Elgato Stream Deck / Mirabox / OpenDeck).
#
#   powershell -ExecutionPolicy Bypass -File scripts\install-deck-windows.ps1 -CheckOnly
#   powershell -ExecutionPolicy Bypass -File scripts\install-deck-windows.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\install-deck-windows.ps1 -HostApp elgato|mirabox|opendeck
#
# Safe by design:
# - Self-contained: needs no private kit folder and never patches Elgato binaries or ProfilesV3.
# - Supports Elgato Stream Deck (Tier 2 experimental), Mirabox via DeckBridge (Tier 1/2),
#   and OpenDeck (GPL-3.0, separate user installation only).
param(
  [switch]$CheckOnly,
  [ValidateSet('auto', 'elgato', 'mirabox', 'opendeck')][string]$HostApp = 'auto'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Repo = Split-Path -Parent $PSScriptRoot
$PluginId = 'com.naru.deck.sdPlugin'
$Src = Join-Path $Repo "apps\deck\plugin\$PluginId"

function Say($text) { Write-Output "== $text" }
function First-Path($paths) {
  foreach ($p in $paths) {
    if ($p -and (Test-Path $p)) { return $p }
  }
  return $null
}
function Plugin-Version($dir) {
  $m = Join-Path $dir 'manifest.json'
  if (-not (Test-Path $m)) { return $null }
  try { return (Get-Content $m -Raw | ConvertFrom-Json).Version } catch { return $null }
}

$ElgatoExe = First-Path @(
  'C:\Program Files\Elgato\StreamDeck\StreamDeck.exe',
  (Join-Path $env:LOCALAPPDATA 'Programs\Elgato\StreamDeck\StreamDeck.exe')
)
$OpenDeckExe = First-Path @(
  (Join-Path $env:LOCALAPPDATA 'Programs\OpenDeck\opendeck.exe'),
  'C:\Program Files\OpenDeck\opendeck.exe'
)
$DeckBridgeExe = First-Path @(
  (Join-Path $env:LOCALAPPDATA 'DeckBridge\DeckBridge.exe'),
  (Join-Path $env:APPDATA 'DeckBridge\DeckBridge.exe'),
  (Join-Path $env:USERPROFILE 'DeckBridge\DeckBridge.exe')
)

$ElgatoPlugins = Join-Path $env:APPDATA 'Elgato\StreamDeck\Plugins'
$OpenDeckPlugins = Join-Path $env:APPDATA 'me.amankhanna.opendeck\plugins'

$WsDir = First-Path @(
  (Join-Path $Repo 'apps\web\node_modules\ws'),
  (Join-Path $Repo 'apps\deck\node_modules\ws')
)
if ($WsDir -and -not (Test-Path (Join-Path $WsDir 'package.json'))) { $WsDir = $null }

$SrcVer = Plugin-Version $Src
$ElgatoVer = Plugin-Version (Join-Path $ElgatoPlugins $PluginId)
$OpenDeckVer = Plugin-Version (Join-Path $OpenDeckPlugins $PluginId)

Say 'deck environment (Windows)'
Write-Output ("  Elgato Stream Deck:  " + $(if ($ElgatoExe) { $ElgatoExe } else { 'not installed' }))
Write-Output ("  DeckBridge (Mirabox): " + $(if ($DeckBridgeExe) { $DeckBridgeExe } else { 'not installed' }))
Write-Output ("  OpenDeck (optional): " + $(if ($OpenDeckExe) { $OpenDeckExe } else { 'not installed' }))
Write-Output ("  bundled plugin:      " + $(if ($SrcVer) { $SrcVer } else { "MISSING ($Src)" }))
Write-Output ("  installed (Elgato):  " + $(if ($ElgatoVer) { $ElgatoVer } else { 'not installed' }))
Write-Output ("  installed (OpenDeck): " + $(if ($OpenDeckVer) { $OpenDeckVer } else { 'not installed' }))
Write-Output ("  ws dependency:       " + $(if ($WsDir) { $WsDir } else { 'MISSING (run "cd apps\web && npm ci" first)' }))

if ($CheckOnly) { exit 0 }

if (-not (Test-Path (Join-Path $Src 'manifest.json'))) { throw "Bundled deck plugin not found at $Src" }
if (-not $WsDir) { throw 'ws package not found. Run "cd apps\web && npm ci" first.' }

$TargetHost = $HostApp
if ($TargetHost -eq 'auto') {
  if ($ElgatoExe) { $TargetHost = 'elgato' }
  elseif ($OpenDeckExe) { $TargetHost = 'opendeck' }
  else { $TargetHost = 'elgato' }
}

$PluginsDir = if ($TargetHost -eq 'opendeck') { $OpenDeckPlugins } else { $ElgatoPlugins }
$HostLabel = if ($TargetHost -eq 'opendeck') { 'OpenDeck' } else { 'Elgato Stream Deck' }
$TargetDir = Join-Path $PluginsDir $PluginId

# If updating Elgato's folder while Elgato is running, stop it cleanly first and restart afterwards.
$RestartElgato = $false
if ($TargetHost -ne 'opendeck' -and (Get-Process -Name 'StreamDeck' -ErrorAction SilentlyContinue)) {
  Say 'stopping Elgato Stream Deck briefly to replace plugin files'
  $RestartElgato = $true
  Stop-Process -Name 'StreamDeck' -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
}

$StageDir = "$TargetDir.incoming-$PID"
$BackupDir = "$TargetDir.old-$PID"
Say "installing $PluginId ($SrcVer) for $HostLabel"
New-Item -ItemType Directory -Force -Path $PluginsDir | Out-Null
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $StageDir, $BackupDir
Copy-Item -Recurse -Force $Src $StageDir
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path $StageDir 'logs'), (Join-Path $StageDir 'node_modules')
$WsTarget = Join-Path $StageDir 'node_modules\ws'
New-Item -ItemType Directory -Force -Path $WsTarget | Out-Null
Copy-Item -Recurse -Force (Join-Path $WsDir '*') $WsTarget
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path $WsTarget 'test'), (Join-Path $WsTarget 'bench'), (Join-Path $WsTarget '.github')

if (Test-Path $TargetDir) {
  Move-Item -Force $TargetDir $BackupDir
}
Move-Item -Force $StageDir $TargetDir
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $BackupDir

# For Mirabox users on stock DeckBridge: ensure cora_seen.json exists so first-run setup stays smooth.
if ($TargetHost -eq 'mirabox' -or $DeckBridgeExe) {
  $DbDir = Join-Path $env:LOCALAPPDATA 'deckbridge'
  $CoraSeen = Join-Path $DbDir 'cora_seen.json'
  if (-not (Test-Path $CoraSeen)) {
    New-Item -ItemType Directory -Force -Path $DbDir | Out-Null
    [IO.File]::WriteAllText($CoraSeen, "{}", (New-Object Text.UTF8Encoding $false))
    Say "initialized $CoraSeen"
  }
}

if ($RestartElgato -and $ElgatoExe) {
  Say 'restarting Elgato Stream Deck'
  Start-Process -FilePath $ElgatoExe -ArgumentList '--runinbk' -WorkingDirectory (Split-Path -Parent $ElgatoExe)
}

Write-Output ''
Write-Output "Installed naru deck plugin ($SrcVer) into $TargetDir."
if (-not $ElgatoExe -and -not $OpenDeckExe) {
  Write-Output 'Note: Neither Elgato Stream Deck nor OpenDeck was detected yet.'
  Write-Output '  - Elgato hardware: install Elgato Stream Deck (https://www.elgato.com/downloads).'
  Write-Output '  - Mirabox N4 Pro / N3 / N4: install OpenDeck (GPL-3.0, separate download, e.g. v2.14.3 with SHA-256 check)'
  Write-Output '    or Elgato Stream Deck + DeckBridge (https://github.com/lukasMega/DeckBridge).'
} else {
  Write-Output 'Next step (your existing profiles were not modified):'
  if (-not $RestartElgato) { Write-Output "  1. Restart $HostLabel." }
  Write-Output '  2. Drag "naru -> naru" onto one empty slot on your main screen.'
}
Write-Output 'Optional: open naru Settings > Computer > Deck to pick your device layout & summary mode.'
