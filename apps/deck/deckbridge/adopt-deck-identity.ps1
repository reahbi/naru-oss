# naru deck (M15, docs/DECK_SETUP.md): run once after the deck is first plugged into a new computer.
#
# DeckBridge keys its deck identity by the USB serial the computer reads ("usb:<serial>"), and the same
# Mirabox read a different serial on RM than on d3. It then made a new identity (new dock/child serials),
# Elgato saw a new deck, and the copied profiles stayed on the old one. This moves the copied identity
# (the first entry) onto the key this computer reads (the newest entry) and drops the new one, so Elgato
# sees the same deck again. Restarts DeckBridge (and Elgato) through the naru-deckbridge task.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$file = Join-Path $env:LOCALAPPDATA 'deckbridge\settings.json'
$s = Get-Content $file -Raw | ConvertFrom-Json
$devices = @($s.devices)
if ($devices.Count -lt 2) { Write-Output '[deck] one identity only — nothing to adopt'; exit 0 }
Get-Process tjs, deckbridge, deckbridge-tray -ErrorAction SilentlyContinue | Stop-Process -Force
Get-Process StreamDeck -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 3
$s = Get-Content $file -Raw | ConvertFrom-Json
$devices = @($s.devices)
$copied = $devices[0]
$copied.deviceKey = $devices[-1].deviceKey
$s.devices = @($copied)
Copy-Item $file "$file.before-adopt-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
[IO.File]::WriteAllText($file, ($s | ConvertTo-Json -Depth 20), (New-Object Text.UTF8Encoding $false))
Start-ScheduledTask -TaskName 'naru-deckbridge'
Write-Output '[deck] copied identity moved to this computer''s USB key; DeckBridge and Elgato restarting'
