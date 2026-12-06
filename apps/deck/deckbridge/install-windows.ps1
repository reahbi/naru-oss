# naru deck (M15, docs/DECK_SETUP.md): install the deck on a Windows computer from a kit folder.
#
# Kit layout (made on the Mac from the repo and the old computer; nothing secret goes into git):
#   deckbridge-naru\  tjs.exe, dist\ (patched DeckBridge build), run-naru.cmd, run-naru-hidden.vbs
#   native\           libdeckbridge_native.dll, libhidapi.dll (the stock DeckBridge 0.22.0 native libs)
#   plugin\com.naru.deck.sdPlugin\   (npm run bundle)
#   elgato-dll\       version.dll, HellgatoStartup.plan (ten keys; only when this Elgato build matches)
#   helper\           apps/deck/helper (administrator helper for window switching; optional)
#   private\          deckbridge-settings.json (deck identity), profiles.tgz (Elgato ProfilesV3),
#                     cora_seen.json (Elgato's memory of the network dock at 127.0.0.1:5343) — optional
#
# Run as the user who will use the deck, from an elevated PowerShell (Program Files needs admin):
#   powershell -NoProfile -ExecutionPolicy Bypass -File install-windows.ps1 -Kit <kit folder>
# Existing files are moved aside to *.before-naru-<time>, never deleted. Elgato must be 7.6.0.23012.
param(
  [Parameter(Mandatory = $true)][string]$Kit,
  [string]$NativeName = 'native-c83a5eb44d2bd006'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
function Say($text) { Write-Output "[deck] $text" }
function Aside($path) {
  if (Test-Path $path) { Move-Item $path "$path.before-naru-$stamp" -Force; Say "kept the old $(Split-Path $path -Leaf) aside" }
}

$elgatoDir = 'C:\Program Files\Elgato\StreamDeck'
$exe = Join-Path $elgatoDir 'StreamDeck.exe'
if (-not (Test-Path $exe)) { throw 'Elgato Stream Deck is not installed (need 7.6.0.23012).' }
$version = (Get-Item $exe).VersionInfo.FileVersion
if ($version -ne '7.6.0.23012') { Say "WARNING: Elgato is $version — DeckBridge pairs only with 7.6.0 on the same computer." }

# 1. Elgato must be closed while its plugins and profiles change.
Get-Process StreamDeck -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 2

# 2. DeckBridge native libs and the deck identity.
$dbData = Join-Path $env:LOCALAPPDATA 'deckbridge'
New-Item -ItemType Directory -Force (Join-Path $dbData $NativeName) | Out-Null
Copy-Item (Join-Path $Kit 'native\*') (Join-Path $dbData $NativeName) -Force
$identity = Join-Path $Kit 'private\deckbridge-settings.json'
if (Test-Path $identity) {
  Aside (Join-Path $dbData 'settings.json')
  Copy-Item $identity (Join-Path $dbData 'settings.json')
  Say 'deck identity copied (Elgato will see the same deck)'
}

# 3. The patched DeckBridge.
$dbDir = Join-Path $env:USERPROFILE 'elgato\deckbridge-naru'
Get-Process tjs -ErrorAction SilentlyContinue | Stop-Process -Force
if (Test-Path (Join-Path $dbDir 'dist')) { Aside (Join-Path $dbDir 'dist') }
New-Item -ItemType Directory -Force $dbDir | Out-Null
Copy-Item (Join-Path $Kit 'deckbridge-naru\*') $dbDir -Recurse -Force
Say "patched DeckBridge in $dbDir"

# 4. Ten keys: only when the plan was made for this exact Elgato executable (plan bytes 36..67 = its SHA-256).
$plan = Join-Path $Kit 'elgato-dll\HellgatoStartup.plan'
if (Test-Path $plan) {
  $planHash = -join ([IO.File]::ReadAllBytes($plan)[36..67] | ForEach-Object { $_.ToString('x2') })
  $exeHash = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLower()
  if ($planHash -eq $exeHash) {
    Copy-Item (Join-Path $Kit 'elgato-dll\version.dll') (Join-Path $elgatoDir 'version.dll') -Force
    Copy-Item $plan (Join-Path $elgatoDir 'HellgatoStartup.plan') -Force
    Say 'ten keys: startup DLL installed'
  } else {
    Say "ten keys skipped: the plan is for another Elgato build ($planHash) than this one ($exeHash) — rebuild it here (apps/deck/deckbridge/README.md)"
  }
}

# 5. The naru deck plugin and the Elgato profiles.
$elgatoData = Join-Path $env:APPDATA 'Elgato\StreamDeck'
$plugins = Join-Path $elgatoData 'Plugins'
New-Item -ItemType Directory -Force $plugins | Out-Null
$pluginDir = Join-Path $plugins 'com.naru.deck.sdPlugin'
Aside $pluginDir
Copy-Item (Join-Path $Kit 'plugin\com.naru.deck.sdPlugin') $plugins -Recurse -Force
Say 'naru deck plugin installed'
$profiles = Join-Path $Kit 'private\profiles.tgz'
if (Test-Path $profiles) {
  Aside (Join-Path $elgatoData 'ProfilesV3')
  Push-Location $elgatoData
  tar xzf $profiles
  Pop-Location
  Say 'Elgato profiles copied'
}
# Without mDNS (DeckBridge on Windows has no dns-sd) Elgato finds the dock only from this file.
$seen = Join-Path $Kit 'private\cora_seen.json'
if (Test-Path $seen) {
  Aside (Join-Path $elgatoData 'cora_seen.json')
  Copy-Item $seen (Join-Path $elgatoData 'cora_seen.json')
  Say 'Elgato told where the dock is (127.0.0.1:5343)'
}

# 6. Start the patched DeckBridge hidden at logon (30 s after, once the stock one from Run is up).
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$trigger.Delay = 'PT30S'
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$dbDir\run-naru-hidden.vbs`""
Register-ScheduledTask -TaskName 'naru-deckbridge' -Description 'naru deck: patched DeckBridge, hidden, at logon' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Say 'logon task naru-deckbridge registered'

# 7. The administrator helper (window switching and Win+D past administrator windows, specs/deck.md 9.3).
$helper = Join-Path $Kit 'helper\install-helper.ps1'
if (Test-Path $helper) { & $helper -User $env:USERNAME }
Say 'done — plug the deck in, run the task (or log on again), then adopt-deck-identity.ps1 once'
